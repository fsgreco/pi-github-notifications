import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type GhClient, ghClient, type SetupError } from "./github.ts";
import { getLocalGit } from "./git.ts";
import { createIndicator } from "./indicator.ts";
import { pickNotification } from "./picker.ts";
import { selectIndex } from "./select.ts";
import { loadSettings, openSettings, useSettingsFile } from "./settings.ts";
import { createSync } from "./sync.ts";

const execFileAsync = promisify(execFile);
const COMMANDS = ["github-notifications", "gh-notifications"] as const; // full name + short alias, one handler
const TICK_MS = 15_000; // cheap: the sync itself is throttled by the shared cache (60s or GitHub's X-Poll-Interval)

const SETUP_MESSAGES: Record<SetupError, string> = {
	missing: "GitHub CLI not found. Install it from https://cli.github.com, then run /github-notifications again.",
	unauthenticated: "GitHub CLI is not logged in. Run `gh auth login`, then /github-notifications again.",
	forbidden:
		"Your GitHub token cannot read notifications (fine-grained tokens are not supported). Use `gh auth login` or a classic token with the notifications scope.",
};

export interface ExtensionOptions {
	/** Shared cache directory (defaults to the OS temp dir). */
	cacheDir?: string;
	/** Settings file override (defaults to `getAgentDir()/github-notifications-config.json`). */
	settingsFile?: string;
}

async function openUrlInBrowser(url: string): Promise<void> {
	const commands: Record<string, [string, string[]]> = {
		darwin: ["open", [url]],
		win32: ["cmd", ["/c", "start", "", url]],
	};
	const [cmd, args] = commands[process.platform] ?? ["xdg-open", [url]];
	await execFileAsync(cmd, args);
}

/** The extension, parameterized by its GitHub client so demos and tests can inject a fake one. */
export function createExtension(client: GhClient, options: ExtensionOptions = {}) {
	if (options.settingsFile) useSettingsFile(options.settingsFile);
	const { readCache, sync, markRead } = createSync(
		client,
		options.cacheDir ?? path.join(os.tmpdir(), "pi-gh-notifications"),
	);

	return function (pi: ExtensionAPI) {
		const indicator = createIndicator(pi);
		let timer: ReturnType<typeof setInterval> | undefined;

		const stopPolling = () => {
			clearInterval(timer);
			timer = undefined;
		};

		// Polling only runs while gh works: a setup error stops it until the command or /reload re-checks.
		const tick = async (ctx: ExtensionContext, force = false) => {
			const state = await sync(force);
			const localRepo = loadSettings().projectCount ? (await getLocalGit().catch(() => ({ repo: null }))).repo ?? null : null;
			indicator.render(ctx, state, localRepo);
			if (state.setupError) stopPolling();
			else timer ??= setInterval(() => void tick(ctx), TICK_MS);
			return state;
		};

		pi.on("session_start", async (_event, ctx) => {
			if (!ctx.hasUI) return; // print/JSON mode: no indicator, no gh calls
			indicator.discover();
			const cached = readCache();
			const localRepo = loadSettings().projectCount ? (await getLocalGit().catch(() => ({ repo: null }))).repo ?? null : null;
			indicator.render(ctx, cached, localRepo);
			await tick(ctx);
		});

		pi.on("session_shutdown", async () => {
			indicator.reset();
			stopPolling();
		});

		const handler = async (args: string, ctx: ExtensionCommandContext) => {
			if (ctx.mode !== "tui") return ctx.ui.notify("GitHub notifications need the interactive TUI.", "warning");
			if (args.trim() === "settings") {
				await openSettings(ctx, () => void tick(ctx, true));
				return;
			}
			const state = await tick(ctx, true); // also the re-check after a setup error
			if (state.setupError) {
				ctx.ui.notify(SETUP_MESSAGES[state.setupError], "error");
				return;
			}
			if (state.items.length === 0) {
				ctx.ui.notify("No matching unread GitHub notifications.", "info");
				return;
			}

			const local = await getLocalGit().catch(() => ({ repo: null, branch: null }));
			const item = await pickNotification(ctx, state.items, local);
			if (!item) return;

			// 0 = open & mark read, 1 = mark read, 2 / esc / q = cancel
			const action = await selectIndex(ctx, `${item.repo}: ${item.title}`, [
				"Open in browser & mark as read",
				"Mark as read",
				"Cancel",
			]);
			if (action === 0) {
				await openUrlInBrowser(item.webUrl).catch(() =>
					ctx.ui.notify(`Could not open the browser: ${item.webUrl}`, "warning"),
				);
			}
			if (action === 0 || action === 1) {
				try {
					const updated = await markRead(state, item.id);
					const localRepo = loadSettings().projectCount ? (await getLocalGit().catch(() => ({ repo: null }))).repo ?? null : null;
					indicator.render(ctx, updated, localRepo);
					await tick(ctx, true);
					ctx.ui.notify("Marked notification as read.", "info");
				} catch {
					ctx.ui.notify("Could not mark the notification as read; it stays in the list.", "warning");
				}
			}
		};

		for (const name of COMMANDS) {
			pi.registerCommand(name, {
				description: "View and triage GitHub notifications (`settings` to configure)",
				getArgumentCompletions: (prefix) =>
					"settings".startsWith(prefix.trim()) ? [{ value: "settings", label: "settings" }] : null,
				handler,
			});
		}
	};
}

export default createExtension(ghClient);
