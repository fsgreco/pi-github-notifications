import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { loadSettings, openSettings, type Settings } from "./settings.ts";
import { selectIndex } from "./select.ts";
import { MOCK, mockMarkRead, mockNotifications, mockStatus } from "./mock.ts";

const execFileAsync = promisify(execFile);

const ALLOWED_REPOS: string[] = []; // e.g. ["my-org/repo-a"]; empty = all repos
const DEFAULT_POLL_SECONDS = 60;
const LOCK_TTL_MS = 30_000;
const FILTER_VERSION = 3; // bump when filter logic changes
// Cache is only valid for the filters it was built with.
const filterKey = () => {
	const { reasons, autoMarkClosedReviews } = loadSettings();
	return JSON.stringify([FILTER_VERSION, reasons, autoMarkClosedReviews, ALLOWED_REPOS]);
};

interface GhNotification {
	id: string;
	unread: boolean;
	reason: string;
	updated_at: string;
	subject?: {
		type?: string;
		title?: string;
		url?: string;
	};
	repository?: {
		full_name?: string;
		html_url?: string;
	};
}

interface FilteredItem {
	id: string;
	title: string;
	repo: string;
	reason: string;
	status: string; // open | closed | merged | "" (non PR/issue)
	updatedAt: string;
	webUrl: string;
}

interface CacheState {
	filterKey?: string;
	updatedAtMs: number;
	pollIntervalMs: number;
	etag?: string;
	count: number;
	items: FilteredItem[];
	lastError?: string;
}

const CACHE_DIR = path.join(os.tmpdir(), MOCK ? "pi-gh-notifications-mock" : "pi-gh-notifications");
if (MOCK) fs.rmSync(CACHE_DIR, { recursive: true, force: true }); // every demo run starts fresh
const STATE_FILE = path.join(CACHE_DIR, "state.json");
const LOCK_FILE = path.join(CACHE_DIR, "poller.lock");

function ensureCacheDir(): void {
	fs.mkdirSync(CACHE_DIR, { recursive: true });
}

function readCache(): CacheState | null {
	try {
		if (!fs.existsSync(STATE_FILE)) return null;
		const state = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as CacheState;
		return state.filterKey === filterKey() ? state : null;
	} catch {
		return null;
	}
}

function writeCacheAtomic(next: CacheState): void {
	ensureCacheDir();
	const tmpFile = path.join(CACHE_DIR, `state.${process.pid}.${Date.now()}.tmp`);
	fs.writeFileSync(tmpFile, JSON.stringify({ ...next, filterKey: filterKey() }, null, 2), "utf8");
	fs.renameSync(tmpFile, STATE_FILE);
}

function apiUrlToWebUrl(apiUrl?: string, repoHtmlUrl?: string): string {
	if (apiUrl) {
		const prMatch = apiUrl.match(/\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/);
		if (prMatch) return `https://github.com/${prMatch[1]}/pull/${prMatch[2]}`;
		const issueMatch = apiUrl.match(/\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/);
		if (issueMatch) return `https://github.com/${issueMatch[1]}/issues/${issueMatch[2]}`;
	}
	return repoHtmlUrl || "https://github.com/notifications";
}

async function fetchStatus(n: GhNotification): Promise<string> {
	if (MOCK) return mockStatus(n.id);
	if (!n.subject?.url || !["PullRequest", "Issue"].includes(n.subject.type ?? "")) return "";
	const { stdout } = await execFileAsync(
		"gh",
		["api", n.subject.url, "--jq", 'if .merged then "merged" else .state end'],
		{ timeout: 10_000 },
	);
	return stdout.trim();
}

async function filterNotifications(rawList: GhNotification[]): Promise<FilteredItem[]> {
	const { reasons, autoMarkClosedReviews } = loadSettings();
	const matching = rawList
		.filter((n) => n.unread)
		.filter((n) => reasons.includes(n.reason))
		.filter((n) => {
			const repo = n.repository?.full_name ?? "";
			return ALLOWED_REPOS.length === 0 || ALLOWED_REPOS.includes(repo);
		});
	const statuses = await Promise.all(matching.map(fetchStatus));
	const items = matching.map((n, i) => ({ n, status: statuses[i] }));

	// Review requests only count while the PR is open; mark the rest read so they stop piling up.
	const stale = autoMarkClosedReviews
		? items.filter(({ n, status }) => n.reason === "review_requested" && status && status !== "open")
		: [];
	await Promise.all(stale.map(({ n }) => markThreadRead(n.id)));

	return items
		.filter((x) => !stale.includes(x))
		.map(({ n, status }) => ({
			id: n.id,
			title: n.subject?.title ?? "(untitled)",
			repo: n.repository?.full_name ?? "unknown/repo",
			reason: n.reason,
			status,
			updatedAt: n.updated_at,
			webUrl: apiUrlToWebUrl(n.subject?.url, n.repository?.html_url),
		}));
}

function acquireLock(): boolean {
	ensureCacheDir();
	const now = Date.now();

	if (fs.existsSync(LOCK_FILE)) {
		try {
			const lockData = JSON.parse(fs.readFileSync(LOCK_FILE, "utf8")) as { expiresAt?: number };
			if (!lockData.expiresAt || lockData.expiresAt <= now) {
				fs.unlinkSync(LOCK_FILE);
			}
		} catch {
			try {
				fs.unlinkSync(LOCK_FILE);
			} catch {
				// Ignore race
			}
		}
	}

	try {
		const fd = fs.openSync(LOCK_FILE, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
		fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, expiresAt: now + LOCK_TTL_MS }), "utf8");
		fs.closeSync(fd);
		return true;
	} catch {
		return false;
	}
}

function releaseLock(): void {
	try {
		if (fs.existsSync(LOCK_FILE)) {
			fs.unlinkSync(LOCK_FILE);
		}
	} catch {
		// Ignore cleanup failure
	}
}

async function fetchNotificationsWithHeaders(etag?: string): Promise<{
	status: number;
	etag?: string;
	pollIntervalSec?: number;
	items?: GhNotification[];
}> {
	if (MOCK) return { status: 200, items: mockNotifications() };
	const args = ["api", "/notifications", "-i"];
	if (etag) {
		args.push("-H", `If-None-Match: ${etag}`);
	}

	// gh exits non-zero on 304 Not Modified; recover the headers from the error.
	const { stdout } = await execFileAsync("gh", args, { timeout: 15_000 }).catch((err) => {
		if (/HTTP\/[\d.]+\s+304/.test(err.stdout ?? "")) return err;
		throw err;
	});
	const normalized = stdout.replace(/\r\n/g, "\n");
	const parts = normalized.split("\n\n");
	const bodyText = parts.pop() ?? "";
	const headerText = parts.join("\n\n");

	const statusMatch = headerText.match(/HTTP\/[\d.]+\s+(\d{3})/g);
	const lastStatusLine = statusMatch?.[statusMatch.length - 1] ?? "";
	const status = Number(lastStatusLine.match(/(\d{3})/)?.[1] ?? "200");

	const newEtag = headerText.match(/^etag:\s*(.+)$/im)?.[1]?.trim();
	const pollHeader = headerText.match(/^x-poll-interval:\s*(\d+)$/im)?.[1];
	const pollIntervalSec = pollHeader ? Number(pollHeader) : undefined;

	if (status === 304) {
		return { status: 304, etag: newEtag ?? etag, pollIntervalSec };
	}

	const parsed = bodyText.trim() ? (JSON.parse(bodyText) as GhNotification[]) : [];
	return { status, etag: newEtag ?? etag, pollIntervalSec, items: parsed };
}

async function syncNotificationsIfNeeded(force = false): Promise<CacheState> {
	const now = Date.now();
	const existing = readCache();
	const minIntervalMs = Math.max(
		existing?.pollIntervalMs ?? DEFAULT_POLL_SECONDS * 1000,
		DEFAULT_POLL_SECONDS * 1000,
	);

	if (!force && existing && now - existing.updatedAtMs < minIntervalMs) {
		return existing;
	}

	if (!acquireLock()) {
		return (
			existing ?? {
				updatedAtMs: now,
				pollIntervalMs: DEFAULT_POLL_SECONDS * 1000,
				count: 0,
				items: [],
			}
		);
	}

	try {
		const fresh = readCache();
		if (!force && fresh && now - fresh.updatedAtMs < minIntervalMs) {
			return fresh;
		}

		const res = await fetchNotificationsWithHeaders(fresh?.etag);
		const nextPollMs = Math.max(
			(res.pollIntervalSec ?? DEFAULT_POLL_SECONDS) * 1000,
			DEFAULT_POLL_SECONDS * 1000,
		);

		if (res.status === 304 && fresh) {
			const updated: CacheState = {
				...fresh,
				updatedAtMs: now,
				pollIntervalMs: nextPollMs,
				etag: res.etag ?? fresh.etag,
				lastError: undefined,
			};
			writeCacheAtomic(updated);
			return updated;
		}

		const filtered = await filterNotifications(res.items ?? []);
		const updated: CacheState = {
			updatedAtMs: now,
			pollIntervalMs: nextPollMs,
			etag: res.etag,
			count: filtered.length,
			items: filtered,
			lastError: undefined,
		};
		writeCacheAtomic(updated);
		return updated;
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		const fallback: CacheState = {
			updatedAtMs: now,
			pollIntervalMs: existing?.pollIntervalMs ?? DEFAULT_POLL_SECONDS * 1000,
			etag: existing?.etag,
			count: existing?.count ?? 0,
			items: existing?.items ?? [],
			lastError: message,
		};
		writeCacheAtomic(fallback);
		return fallback;
	} finally {
		releaseLock();
	}
}

async function markThreadRead(threadId: string): Promise<void> {
	if (MOCK) return mockMarkRead(threadId);
	await execFileAsync("gh", ["api", "--method", "PATCH", `/notifications/threads/${threadId}`], {
		timeout: 10_000,
	});
}

async function openUrlInBrowser(url: string): Promise<void> {
	if (process.platform === "darwin") {
		await execFileAsync("open", [url]);
	} else if (process.platform === "win32") {
		await execFileAsync("cmd", ["/c", "start", "", url]);
	} else {
		await execFileAsync("xdg-open", [url]);
	}
}

const STATUS_ICONS: Record<string, [icon: string, color: string]> = {
	open: ["●", "success"],
	merged: ["✔", "accent"],
	closed: ["✕", "error"],
};
const REASON_ICONS: Record<string, [icon: string, color: string]> = {
	mention: ["@", "warning"],
	review_requested: ["⚑", "accent"],
};
const REASON_LABELS: Record<string, string> = { mention: "mention", review_requested: "review" };
const MAX_VISIBLE_ROWS = 20;
// Fixed-width right column so "|" and statuses line up across rows.
const reasonLabel = (reason: string) => REASON_LABELS[reason] ?? reason;
const STATUS_WIDTH = Math.max(...Object.keys(STATUS_ICONS).map((s) => s.length));

// Grouped picker: bold repo headers, a status icon per row, reason right-aligned.
function pickNotification(ctx: any, items: FilteredItem[]): Promise<FilteredItem | undefined> {
	const rows: (string | FilteredItem | null)[] = []; // string = repo header, null = gap
	for (const [repo, group] of Object.entries(Object.groupBy(items, (x) => x.repo))) {
		if (rows.length) rows.push(null);
		rows.push(repo, ...(group ?? []));
	}
	const selectable = rows.flatMap((row, i) => (row && typeof row !== "string" ? [i] : []));
	const reasonWidth = Math.max(...items.map((x) => reasonLabel(x.reason).length));

	return ctx.ui.custom((tui: any, theme: any, keybindings: any, done: (v?: FilteredItem) => void) => {
		let cursor = 0;

		const renderRow = (row: string | FilteredItem | null, selected: boolean, width: number) => {
			if (row === null) return "";
			if (typeof row === "string") return truncateToWidth(theme.style(row, { bold: true }), width);
			const [icon, color] = STATUS_ICONS[row.status] ?? ["·", "dim"];
			const [reasonIcon, reasonColor] = REASON_ICONS[row.reason] ?? ["?", "dim"];
			const label = `${reasonIcon} ${reasonLabel(row.reason).padEnd(reasonWidth)}`;
			const reason = theme.fg("muted", `${label} | ${row.status.padEnd(STATUS_WIDTH)}`);
			const prefix = `${selected ? theme.fg("accent", "›") : " "} ${theme.fg(color, icon)} ${theme.fg(reasonColor, reasonIcon)} `;
			const titleWidth = Math.max(0, width - visibleWidth(prefix) - visibleWidth(reason) - 2);
			const title = truncateToWidth(selected ? theme.fg("accent", row.title) : row.title, titleWidth);
			const pad = " ".repeat(Math.max(1, width - visibleWidth(prefix) - visibleWidth(title) - visibleWidth(reason)));
			return truncateToWidth(prefix + title + pad + reason, width);
		};

		return {
			render(width: number): string[] {
				const current = selectable[cursor];
				const start = Math.max(0, Math.min(current - Math.floor(MAX_VISIBLE_ROWS / 2), rows.length - MAX_VISIBLE_ROWS));
				const visible = rows.slice(start, start + MAX_VISIBLE_ROWS);
				return [
					theme.fg("accent", `GitHub Notifications (${items.length})`),
					"",
					...visible.map((row, i) => renderRow(row, start + i === current, width)),
					"",
					theme.fg("dim", "↑/↓ j/k move · enter select · esc/q cancel"),
				];
			},
			handleInput(data: string): void {
				if (data === "k" || keybindings.matches(data, "tui.select.up")) cursor = (cursor - 1 + selectable.length) % selectable.length;
				else if (data === "j" || keybindings.matches(data, "tui.select.down")) cursor = (cursor + 1) % selectable.length;
				else if (keybindings.matches(data, "tui.select.confirm")) return done(rows[selectable[cursor]] as FilteredItem);
				else if (data === "q" || keybindings.matches(data, "tui.select.cancel")) return done(undefined);
				else return;
				tui.requestRender();
			},
			invalidate() {},
		};
	});
}

// Fonts can't be detected from the terminal; Nerd Font is opt-in via settings.
const indicatorIcon = () => (loadSettings().nerdFont ? "\u{f01f0}" : "✉"); // nf-md-email_outline

const PADDING: Record<Settings["alignment"], (free: number) => number> = {
	left: () => 0,
	center: (free) => Math.floor(free / 2),
	right: (free) => free,
};

// Pi's own title format (see examples/extensions/titlebar-spinner.ts).
const baseTitle = (pi: any) => {
	const cwd = path.basename(process.cwd());
	const session = pi.getSessionName();
	return session ? `π - ${session} - ${cwd}` : `π - ${cwd}`;
};
let titleWasSet = false;

// Shared-row protocol, opt-in with pi-git-status (source of truth: pi-git-status src/widget.ts): the host
// announces its widget slot, guests on the same row publish a segment (left/center/right) instead of adding
// their own line. No host, a different row or an unknown protocol version = our own widget, exactly as before.
const ROW_PROTOCOL_VERSION = 1;
const ROW_CHANNELS = {
	host: "fsgreco:row:host",
	discover: "fsgreco:row:discover",
	segment: "fsgreco:row:segment",
} as const;
interface RowHost {
	placement: "aboveEditor" | "belowEditor";
	align: "left" | "right";
}
const ROW_SEGMENT_ID = "github-notifications";
let rowHost: RowHost | null = null;
let lastRender: Parameters<typeof renderStatus> | undefined;

// Indicator in the configured slot (widget above/below editor, or footer status) plus optional title.
function renderStatus(pi: any, ctx: any, state: CacheState | null): void {
	if (!ctx?.ui?.setWidget) return;
	lastRender = [pi, ctx, state];
	const { position, alignment, showInTitle } = loadSettings();
	const iconChar = indicatorIcon();
	const countText = state ? String(state.count) : "?";
	// Count stays visible (cached); "!" flags a failed sync instead of a warning popup.
	const format = (theme: any) => {
		const icon = theme.style(iconChar, { fg: "accent", bold: true });
		const error = state?.lastError ? ` ${theme.style("!", { fg: "warning", bold: true })}` : "";
		return `${icon} ${theme.fg("muted", countText)}${error}`;
	};

	const placement = position === "top" ? "aboveEditor" : "belowEditor";
	const shared = position !== "footer" && rowHost?.placement === placement;
	// Always publish (render undefined = withdraw) so the host drops us when we stop sharing.
	pi.events.emit(ROW_CHANNELS.segment, {
		v: ROW_PROTOCOL_VERSION,
		id: ROW_SEGMENT_ID,
		placement,
		align: alignment,
		render: shared ? format : undefined,
	});

	if (position === "footer") {
		ctx.ui.setWidget("gh-notif", undefined);
		ctx.ui.setStatus("gh-notif", format(ctx.ui.theme));
	} else if (shared) {
		ctx.ui.setStatus("gh-notif", undefined);
		ctx.ui.setWidget("gh-notif", undefined);
	} else {
		ctx.ui.setStatus("gh-notif", undefined);
		ctx.ui.setWidget(
			"gh-notif",
			(_tui: any, theme: any) => ({
				render(width: number): string[] {
					const text = format(theme);
					return [" ".repeat(PADDING[alignment](Math.max(0, width - visibleWidth(text)))) + text];
				},
				invalidate() {},
			}),
			{ placement },
		);
	}

	// Only touch the title when enabled, or once to restore it after disabling.
	if (showInTitle) {
		// Title bars use the system UI font, so Nerd Font glyphs would not render there.
		ctx.ui.setTitle(`${baseTitle(pi)} · ✉ ${countText}${state?.lastError ? " !" : ""}`);
		titleWasSet = true;
	} else if (titleWasSet) {
		ctx.ui.setTitle(baseTitle(pi));
		titleWasSet = false;
	}
}

export default function(pi: any) {
	let timer: ReturnType<typeof setInterval> | undefined;

	const tick = async (ctx: any, force = false) => {
		const state = await syncNotificationsIfNeeded(force);
		renderStatus(pi, ctx, state);
	};

	pi.events.on(ROW_CHANNELS.host, (msg: { v: number; host: RowHost | null }) => {
		rowHost = msg.v === ROW_PROTOCOL_VERSION ? msg.host : null;
		if (lastRender) renderStatus(...lastRender);
	});

	pi.on("session_start", async (_event: unknown, ctx: any) => {
		pi.events.emit(ROW_CHANNELS.discover, { v: ROW_PROTOCOL_VERSION }); // host re-announces, whatever the load order
		renderStatus(pi, ctx, readCache());
		await tick(ctx, false);

		timer = setInterval(() => {
			void tick(ctx, false);
		}, 15_000);
	});

	pi.on("session_shutdown", async () => {
		lastRender = undefined; // ctx is stale after shutdown
		if (timer) {
			clearInterval(timer);
			timer = undefined;
		}
	});

	pi.registerCommand("github-messages", {
		description: "View and triage filtered GitHub notifications (`settings` to configure)",
		getArgumentCompletions: (prefix: string) =>
			"settings".startsWith(prefix) ? [{ value: "settings", label: "settings" }] : null,
		handler: async (args: string, ctx: any) => {
			if (args.trim() === "settings") {
				await openSettings(ctx, () => void tick(ctx, true));
				return;
			}
			const state = await syncNotificationsIfNeeded(true);
			renderStatus(pi, ctx, state);

			if (state.items.length === 0) {
				ctx.ui?.notify?.("No matching unread GitHub notifications.", "info");
				return;
			}

			const item = await pickNotification(ctx, state.items);
			if (!item) return;

			// 0 = open & mark read, 1 = mark read, 2 / esc / q = cancel
			const action = await selectIndex(ctx, `${item.repo}: ${item.title}`, [
				"Open in browser & mark as read",
				"Mark as read",
				"Cancel",
			]);

			if (action === 0) {
				await openUrlInBrowser(item.webUrl);
			}
			if (action === 0 || action === 1) {
				await markThreadRead(item.id);
				const remaining = state.items.filter((x) => x.id !== item.id);
				writeCacheAtomic({
					...state,
					items: remaining,
					count: remaining.length,
				});
				await tick(ctx, true);
				ctx.ui?.notify?.("Marked notification as read.", "info");
			}
		},
	});
}
