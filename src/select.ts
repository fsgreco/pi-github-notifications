import { truncateToWidth } from "@earendil-works/pi-tui";

// Minimal select: keeps the cursor where you left it (initialIndex), j/k and q supported.
// Resolves to the picked index, or undefined on esc/q.
export function selectIndex(ctx: any, title: string, options: string[], initialIndex = 0): Promise<number | undefined> {
	return ctx.ui.custom((tui: any, theme: any, keybindings: any, done: (v?: number) => void) => {
		let cursor = Math.min(initialIndex, options.length - 1);
		return {
			render(width: number): string[] {
				return [
					theme.fg("accent", title),
					"",
					...options.map((o, i) =>
						truncateToWidth(i === cursor ? `${theme.fg("accent", "›")} ${theme.fg("accent", o)}` : `  ${o}`, width),
					),
					"",
					theme.fg("dim", "↑/↓ j/k move · enter select · esc/q back"),
				];
			},
			handleInput(data: string): void {
				if (data === "k" || keybindings.matches(data, "tui.select.up")) cursor = (cursor - 1 + options.length) % options.length;
				else if (data === "j" || keybindings.matches(data, "tui.select.down")) cursor = (cursor + 1) % options.length;
				else if (keybindings.matches(data, "tui.select.confirm")) return done(cursor);
				else if (data === "q" || keybindings.matches(data, "tui.select.cancel")) return done(undefined);
				else return;
				tui.requestRender();
			},
			invalidate() {},
		};
	});
}
