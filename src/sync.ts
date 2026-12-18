import fs from "node:fs";
import path from "node:path";
import { apiUrlToWebUrl, classifyGhError, type GhClient, type GhNotification, type SetupError } from "./github.ts";
import { loadSettings } from "./settings.ts";

const DEFAULT_POLL_SECONDS = 60;
const LOCK_TTL_MS = 30_000;
const FILTER_VERSION = 5; // bump when filter logic changes

export interface FilteredItem {
	id: string;
	title: string;
	repo: string;
	reason: string;
	status: string; // open | closed | merged | "" (non PR/issue)
	updatedAt: string;
	webUrl: string;
	headRef?: string;
	headRepo?: string;
}

export interface CacheState {
	filterKey?: string;
	updatedAtMs: number;
	pollIntervalMs: number;
	etag?: string;
	count: number;
	items: FilteredItem[];
	lastError?: string;
	/** Never persisted: on a setup error the whole cache dir is deleted. */
	setupError?: SetupError;
}

// Cache is only valid for the filters it was built with.
const filterKey = () => {
	const { reasons, autoMarkClosedReviews } = loadSettings();
	return JSON.stringify([FILTER_VERSION, reasons, autoMarkClosedReviews]);
};

/**
 * Shared, file-based cache: every Pi window reads it, and a lock ensures only one of them
 * polls GitHub per interval.
 */
export function createSync(client: GhClient, cacheDir: string) {
	const stateFile = path.join(cacheDir, "state.json");
	const lockFile = path.join(cacheDir, "poller.lock");

	function readCache(): CacheState | null {
		try {
			const state = JSON.parse(fs.readFileSync(stateFile, "utf8")) as CacheState;
			return state.filterKey === filterKey() ? state : null;
		} catch {
			return null;
		}
	}

	function writeCache(next: CacheState): void {
		fs.mkdirSync(cacheDir, { recursive: true });
		const tmpFile = path.join(cacheDir, `state.${process.pid}.${Date.now()}.tmp`);
		fs.writeFileSync(tmpFile, JSON.stringify({ ...next, filterKey: filterKey() }, null, 2), "utf8");
		fs.renameSync(tmpFile, stateFile);
	}

	function acquireLock(): boolean {
		fs.mkdirSync(cacheDir, { recursive: true });
		const now = Date.now();
		try {
			const lock = JSON.parse(fs.readFileSync(lockFile, "utf8")) as { expiresAt?: number };
			if (!lock.expiresAt || lock.expiresAt <= now) fs.rmSync(lockFile, { force: true });
		} catch {
			fs.rmSync(lockFile, { force: true }); // missing or corrupt
		}
		try {
			const fd = fs.openSync(lockFile, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
			fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, expiresAt: now + LOCK_TTL_MS }), "utf8");
			fs.closeSync(fd);
			return true;
		} catch {
			return false;
		}
	}

	const releaseLock = () => fs.rmSync(lockFile, { force: true });

	async function filterNotifications(rawList: GhNotification[]): Promise<FilteredItem[]> {
		const { reasons, autoMarkClosedReviews } = loadSettings();
		const matching = rawList.filter((n) => n.unread && reasons.includes(n.reason));
		// Per-item isolation: a deleted PR or a repo we lost access to must not fail the whole sync.
		const statuses = await Promise.all(
			matching.map((n) =>
				client.status(n).catch(() => ("" as unknown as import("./github.ts").GhStatus)),
			),
		);
		const normalize = (s: unknown): import("./github.ts").GhStatus =>
			typeof s === "string" ? { state: s } : ((s ?? { state: "" }) as import("./github.ts").GhStatus);
		const items = matching.map((n, i) => ({ n, status: normalize(statuses[i]) }));

		// Review requests only count while the PR is open; mark the rest read so they stop piling up.
		const stale = autoMarkClosedReviews
			? items.filter(({ n, status }) => n.reason === "review_requested" && status.state && status.state !== "open")
			: [];
		const marked = await Promise.allSettled(stale.map(({ n }) => client.markRead(n.id)));
		const hidden = stale.filter((_, i) => marked[i].status === "fulfilled"); // failed ones stay visible

		return items
			.filter((x) => !hidden.includes(x))
			.map(({ n, status }) => ({
				id: n.id,
				title: n.subject?.title ?? "(untitled)",
				repo: n.repository?.full_name ?? "unknown/repo",
				reason: n.reason,
				status: status.state,
				updatedAt: n.updated_at,
				webUrl: apiUrlToWebUrl(n.subject?.url, n.repository?.html_url),
				headRef: status.headRef,
				headRepo: status.headRepo,
			}));
	}

	async function sync(force = false): Promise<CacheState> {
		const now = Date.now();
		const existing = readCache();
		const minIntervalMs = Math.max(existing?.pollIntervalMs ?? 0, DEFAULT_POLL_SECONDS * 1000);
		const isFresh = (state: CacheState | null) => !force && state && now - state.updatedAtMs < minIntervalMs;

		if (isFresh(existing)) return existing!;
		if (!acquireLock()) {
			return existing ?? { updatedAtMs: now, pollIntervalMs: DEFAULT_POLL_SECONDS * 1000, count: 0, items: [] };
		}

		try {
			const fresh = readCache();
			if (isFresh(fresh)) return fresh!;

			const res = await client.list(fresh?.etag).catch((err) => {
				const kind = classifyGhError(err);
				if (kind === "transient") throw err;
				// No cache file while gh is unusable: a missing file means "check again", and no stale count survives a logout.
				fs.rmSync(cacheDir, { recursive: true, force: true });
				return kind;
			});
			if (typeof res === "string") {
				return { updatedAtMs: now, pollIntervalMs: DEFAULT_POLL_SECONDS * 1000, count: 0, items: [], setupError: res };
			}
			const pollIntervalMs = Math.max((res.pollIntervalSec ?? DEFAULT_POLL_SECONDS) * 1000, DEFAULT_POLL_SECONDS * 1000);

			if (res.status === 304 && fresh) {
				const updated = { ...fresh, updatedAtMs: now, pollIntervalMs, etag: res.etag ?? fresh.etag, lastError: undefined };
				writeCache(updated);
				return updated;
			}

			const items = await filterNotifications(res.items ?? []);
			const updated = { updatedAtMs: now, pollIntervalMs, etag: res.etag, count: items.length, items };
			writeCache(updated);
			return updated;
		} catch (err) {
			const fallback: CacheState = {
				updatedAtMs: now,
				pollIntervalMs: existing?.pollIntervalMs ?? DEFAULT_POLL_SECONDS * 1000,
				etag: existing?.etag,
				count: existing?.count ?? 0,
				items: existing?.items ?? [],
				lastError: err instanceof Error ? err.message : String(err),
			};
			writeCache(fallback);
			return fallback;
		} finally {
			releaseLock();
		}
	}

	/** Marks one thread read on GitHub and drops it from the cache right away. */
	async function markRead(state: CacheState, id: string): Promise<CacheState> {
		await client.markRead(id);
		const items = state.items.filter((x) => x.id !== id);
		const updated = { ...state, items, count: items.length };
		writeCache(updated);
		return updated;
	}

	return { readCache, sync, markRead };
}
