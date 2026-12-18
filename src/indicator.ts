import path from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import { loadSettings, type Settings } from "./settings.ts";
import type { CacheState } from "./sync.ts";

const WIDGET_KEY = "gh-notif";

// Fonts can't be detected from the terminal; Nerd Font is opt-in via settings.
const indicatorIcon = () => (loadSettings().nerdFont ? "\u{f01f0}" : "✉"); // nf-md-email_outline

const PADDING: Record<Settings["alignment"], (free: number) => number> = {
	left: () => 0,
	center: (free) => Math.floor(free / 2),
	right: (free) => free,
};

// Shared-row protocol, opt-in with pi-git-status (source of truth: pi-git-status src/widget.ts): the host
// announces its widget slot, guests on the same row publish a segment (left/center/right) instead of adding
// their own line. No host, a different row or an unknown protocol version = our own widget, exactly as before.
export const ROW_PROTOCOL_VERSION = 1;
export const ROW_CHANNELS = {
	host: "fsgreco:row:host",
	discover: "fsgreco:row:discover",
	segment: "fsgreco:row:segment",
} as const;
export interface RowHost {
	placement: "aboveEditor" | "belowEditor";
	align: "left" | "right";
}
const ROW_SEGMENT_ID = "github-notifications";

/** Indicator in the configured slot (widget above/below editor, footer status, or a shared row) plus optional title. */
export function createIndicator(pi: any) {
	let rowHost: RowHost | null = null;
	let titleWasSet = false;
	let last: { ctx: any; state: CacheState | null; localRepo: string | null } | undefined;

	// Pi's own title format (see examples/extensions/titlebar-spinner.ts).
	const baseTitle = () => {
		const cwd = path.basename(process.cwd());
		const session = pi.getSessionName();
		return session ? `π - ${session} - ${cwd}` : `π - ${cwd}`;
	};

	function render(ctx: any, state: CacheState | null, localRepo: string | null = null): void {
		last = { ctx, state, localRepo };
		const { position, alignment, showInTitle, projectCount } = loadSettings();
		const iconChar = indicatorIcon();
		const countText = (() => {
			if (!state) return "?";
			if (projectCount && localRepo) {
				const repoCount = state.items.filter((x) => x.repo.toLowerCase() === localRepo).length;
				return `${repoCount}/${state.count}`;
			}
			return String(state.count);
		})();
		// "!!" = setup error (gh missing / logged out / token can't read notifications), polling stopped.
		// "!" = transient error, the cached count stays visible and polling continues.
		const format = (theme: any) => {
			const icon = theme.style(iconChar, { fg: "accent", bold: true });
			if (state?.setupError) return `${icon} ${theme.style("!!", { fg: "error", bold: true })}`;
			const error = state?.lastError ? ` ${theme.style("!", { fg: "warning", bold: true })}` : "";
			return `${icon} ${theme.fg("muted", countText)}${error}`;
		};
		const titleText = state?.setupError ? "!!" : `${countText}${state?.lastError ? " !" : ""}`;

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
			ctx.ui.setWidget(WIDGET_KEY, undefined);
			ctx.ui.setStatus(WIDGET_KEY, format(ctx.ui.theme));
		} else if (shared) {
			ctx.ui.setStatus(WIDGET_KEY, undefined);
			ctx.ui.setWidget(WIDGET_KEY, undefined);
		} else {
			ctx.ui.setStatus(WIDGET_KEY, undefined);
			ctx.ui.setWidget(
				WIDGET_KEY,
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
			ctx.ui.setTitle(`${baseTitle()} · ✉ ${titleText}`);
			titleWasSet = true;
		} else if (titleWasSet) {
			ctx.ui.setTitle(baseTitle());
			titleWasSet = false;
		}
	}

	pi.events.on(ROW_CHANNELS.host, (msg: { v: number; host: RowHost | null }) => {
		rowHost = msg.v === ROW_PROTOCOL_VERSION ? msg.host : null;
		if (last) render(last.ctx, last.state, last.localRepo);
	});

	return {
		render,
		/** Ask a host to (re)announce itself, whatever the load order. */
		discover: () => pi.events.emit(ROW_CHANNELS.discover, { v: ROW_PROTOCOL_VERSION }),
		/** ctx is stale after session shutdown. */
		reset: () => {
			last = undefined;
		},
	};
}
