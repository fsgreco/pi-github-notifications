// Demo extension with fake GitHub data (no gh calls, nothing marked read on GitHub).
// Not published to npm. From a clone: pi -ne -e demo/mock-extension.ts
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import type { GhClient } from "../src/github.ts";
import { createExtension } from "../src/index.ts";

const pr = (repo: string, n: number) => `https://api.github.com/repos/${repo}/pulls/${n}`;
const issue = (repo: string, n: number) => `https://api.github.com/repos/${repo}/issues/${n}`;

const entries = [
	{ id: "1", reason: "mention", repo: "acme/web-app", type: "PullRequest", url: pr("acme/web-app", 412), title: "Fix dark mode contrast in sidebar", status: "open", headRef: "fix-sidebar-contrast", headRepo: "acme/web-app" },
	{ id: "2", reason: "review_requested", repo: "acme/web-app", type: "PullRequest", url: pr("acme/web-app", 415), title: "Add keyboard shortcuts to command palette", status: "open", headRef: "feat/shortcuts", headRepo: "acme/web-app" },
	{ id: "3", reason: "mention", repo: "acme/api", type: "PullRequest", url: pr("acme/api", 88), title: "Bump node to v24", status: "merged", headRef: "chore/bump-node", headRepo: "acme/api" },
	{ id: "4", reason: "mention", repo: "acme/api", type: "Issue", url: issue("acme/api", 90), title: "Rate limiter drops valid requests", status: "closed" },
	{ id: "5", reason: "review_requested", repo: "octo-org/cli", type: "PullRequest", url: pr("octo-org/cli", 7), title: "Support --json output for list command", status: "open", headRef: "feat/json-output", headRepo: "octo-org/cli" },
	{ id: "6", reason: "mention", repo: "fsgreco/pi-github-notifications", type: "PullRequest", url: pr("fsgreco/pi-github-notifications", 9), title: "Add project count and branch highlight", status: "open", headRef: "main", headRepo: "fsgreco/pi-github-notifications" },
];

const readIds = new Set<string>();

export const mockClient: GhClient = {
	async list() {
		const items = entries
			.filter((e) => !readIds.has(e.id))
			.map((e) => ({
				id: e.id,
				unread: true,
				reason: e.reason,
				updated_at: new Date().toISOString(),
				subject: { type: e.type, title: e.title, url: e.url },
				repository: { full_name: e.repo, html_url: `https://github.com/${e.repo}` },
			}));
		return { status: 200, items };
	},
	async status(n) {
		const e = entries.find((x) => x.id === n.id);
		return e ? { state: e.status, headRef: (e as any).headRef, headRepo: (e as any).headRepo } : { state: "" };
	},
	async markRead(id) {
		readIds.add(id);
	},
};

// Own cache dir and settings file, both wiped per run: every take starts at the defaults with 5 items.
const demoDir = path.join(os.tmpdir(), "pi-gh-notifications-demo");
fs.rmSync(demoDir, { recursive: true, force: true });

export default createExtension(mockClient, {
	cacheDir: path.join(demoDir, "cache"),
	settingsFile: path.join(demoDir, "config.json"),
});
