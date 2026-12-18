import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { type GhClient, ghClient } from "./github.ts";
import { createIndicator } from "./indicator.ts";
import { pickNotification } from "./picker.ts";
import { selectIndex } from "./select.ts";
import { openSettings, useSettingsFile } from "./settings.ts";
import { createSync } from "./sync.ts";

const execFileAsync = promisify(execFile);
const TICK_MS = 15_000; // cheap: the sync itself is throttled by the shared cache (60s or GitHub's X-Poll-Interval)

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

	return function (pi: any) {
		const indicator = createIndicator(pi);
		let timer: ReturnType<typeof setInterval> | undefined;

		const tick = async (ctx: any, force = false) => {
			indicator.render(ctx, await sync(force));
		};

		pi.on("session_start", async (_event: unknown, ctx: any) => {
			indicator.discover();
			indicator.render(ctx, readCache());
			await tick(ctx);
			timer = setInterval(() => void tick(ctx), TICK_MS);
		});

		pi.on("session_shutdown", async () => {
			indicator.reset();
			clearInterval(timer);
			timer = undefined;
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
				const state = await sync(true);
				indicator.render(ctx, state);

				if (state.items.length === 0) {
					ctx.ui.notify("No matching unread GitHub notifications.", "info");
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
				if (action === 0) await openUrlInBrowser(item.webUrl);
				if (action === 0 || action === 1) {
					indicator.render(ctx, await markRead(state, item.id));
					await tick(ctx, true);
					ctx.ui.notify("Marked notification as read.", "info");
				}
			},
		});
	};
}

export default createExtension(ghClient);
