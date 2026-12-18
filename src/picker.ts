import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { FilteredItem } from "./sync.ts";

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

/** Grouped picker: bold repo headers, status and type icons per row, reason and status right-aligned. */
export function pickNotification(
	ctx: any,
	items: FilteredItem[],
	local?: { repo: string | null; branch: string | null },
): Promise<FilteredItem | undefined> {
	const orderOrHighlight = (group: FilteredItem[]) => {
		if (!local?.repo || !local?.branch) return group;
		const localRepo = local.repo;
		const localBranch = local.branch;
		const isCurrent = (x: FilteredItem) =>
			x.headRef === localBranch &&
			(x.repo.toLowerCase() === localRepo || x.headRepo?.toLowerCase() === localRepo);
		return [...group].sort((a, b) => Number(isCurrent(b)) - Number(isCurrent(a)));
	};
	const rows: (string | FilteredItem | null)[] = []; // string = repo header, null = gap
	for (const [repo, group] of Object.entries(Object.groupBy(items, (x) => x.repo))) {
		if (rows.length) rows.push(null);
		rows.push(repo, ...(orderOrHighlight(group ?? []) as FilteredItem[]));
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
			const isCurrent =
				!!local?.repo &&
				!!local?.branch &&
				row.headRef === local.branch &&
				(row.repo.toLowerCase() === local.repo || row.headRepo?.toLowerCase() === local.repo);
			const diamond = isCurrent ? `${theme.fg("accent", "◆")} ` : "";
			const prefix = `${selected ? theme.fg("accent", "›") : " "} ${theme.fg(color, icon)} ${theme.fg(reasonColor, reasonIcon)} ${diamond}`;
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
