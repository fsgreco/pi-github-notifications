import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { selectIndex } from "./select.ts";

// GitHub notification reasons: https://docs.github.com/en/rest/activity/notifications#about-notification-reasons
export const REASONS = [
	"mention",
	"review_requested",
	"team_mention",
	"assign",
	"author",
	"comment",
	"state_change",
	"ci_activity",
	"subscribed",
	"manual",
	"invitation",
	"approval_requested",
	"security_alert",
] as const;

export const POSITIONS = ["top", "bottom", "footer"] as const;
export const ALIGNMENTS = ["left", "center", "right"] as const;

export interface Settings {
	position: (typeof POSITIONS)[number];
	alignment: (typeof ALIGNMENTS)[number];
	showInTitle: boolean;
	nerdFont: boolean;
	reasons: string[];
	autoMarkClosedReviews: boolean;
	projectCount: boolean;
}

const DEFAULTS: Settings = {
	position: "top",
	alignment: "right",
	showInTitle: false, // overwrites the terminal title, so opt-in
	nerdFont: false,
	reasons: ["mention", "review_requested"],
	autoMarkClosedReviews: true,
	projectCount: false,
};

let settingsFile = path.join(getAgentDir(), "github-notifications-config.json");

/** Override the settings file (demo extension: keeps the user's real config untouched). */
export function useSettingsFile(file: string): void {
	settingsFile = file;
}

export function loadSettings(): Settings {
	try {
		return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsFile, "utf8")) };
	} catch {
		return DEFAULTS;
	}
}

function saveSettings(settings: Settings): void {
	fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
	fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2), "utf8");
}

/** Short path for the menu title: `~/...` under the home dir, otherwise just the file name. */
const displayPath = (file: string) => {
	const relative = path.relative(os.homedir(), file);
	return relative.startsWith("..") || path.isAbsolute(relative) ? path.basename(file) : path.join("~", relative);
};

const check = (on: boolean) => (on ? "[x]" : "[ ]");
const next = <T>(list: readonly T[], current: T) => list[(list.indexOf(current) + 1) % list.length];

async function editReasons(ctx: any, settings: Settings): Promise<void> {
	let cursor = 0;
	while (true) {
		const options = [...REASONS.map((r) => `${check(settings.reasons.includes(r))} ${r}`), "Done"];
		const picked = await selectIndex(ctx, "Notification reasons to show", options, cursor);
		const reason = picked === undefined ? undefined : REASONS[picked];
		if (!reason) return;
		cursor = picked!;
		settings.reasons = settings.reasons.includes(reason)
			? settings.reasons.filter((r) => r !== reason)
			: [...settings.reasons, reason];
		saveSettings(settings);
	}
}

// Select-based settings menu; every change is saved immediately.
export async function openSettings(ctx: any, onChange: () => void): Promise<void> {
	const settings = loadSettings();
	const actions: Record<string, () => Promise<void> | void> = {
		position: () => {
			settings.position = next(POSITIONS, settings.position);
		},
		alignment: () => {
			settings.alignment = next(ALIGNMENTS, settings.alignment);
		},
		title: () => {
			settings.showInTitle = !settings.showInTitle;
		},
		icon: () => {
			settings.nerdFont = !settings.nerdFont;
		},
		reasons: () => editReasons(ctx, settings),
		autoMark: () => {
			settings.autoMarkClosedReviews = !settings.autoMarkClosedReviews;
		},
		projectCount: () => {
			settings.projectCount = !settings.projectCount;
		},
	};

	let cursor = 0;
	while (true) {
		const options: Record<string, string> = {
			position: `Position: ${settings.position}`,
			alignment: `Alignment: ${settings.alignment}${settings.position === "footer" ? " (ignored in footer)" : ""}`,
			title: `Show in terminal title: ${settings.showInTitle ? "yes" : "no"}`,
			icon: `Indicator icon: ${settings.nerdFont ? "Nerd Font (\u{f01f0})" : "text (✉)"}`,
			reasons: `Reasons: ${settings.reasons.join(", ") || "(none)"}`,
			autoMark: `Auto mark closed/merged review requests as read: ${settings.autoMarkClosedReviews ? "yes" : "no"}`,
			projectCount: `Project count (✉ repo/all): ${settings.projectCount ? "on" : "off"}`,
		};
		const picked = await selectIndex(ctx, `Settings (${displayPath(settingsFile)})`, [...Object.values(options), "Done"], cursor);
		const key = picked === undefined ? undefined : Object.keys(options)[picked];
		if (!key) return;
		cursor = picked!;
		await actions[key]();
		saveSettings(settings);
		onChange();
	}
}
