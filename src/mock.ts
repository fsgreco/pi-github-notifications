// Fake GitHub data for demos/recordings: run pi with PI_GH_MOCK=1 (no gh calls, nothing marked read on GitHub).
export const MOCK = Boolean(process.env.PI_GH_MOCK);

const pr = (repo: string, n: number) => `https://api.github.com/repos/${repo}/pulls/${n}`;
const issue = (repo: string, n: number) => `https://api.github.com/repos/${repo}/issues/${n}`;

const entries = [
	{ id: "1", reason: "mention", repo: "acme/web-app", type: "PullRequest", url: pr("acme/web-app", 412), title: "Fix dark mode contrast in sidebar", status: "open" },
	{ id: "2", reason: "review_requested", repo: "acme/web-app", type: "PullRequest", url: pr("acme/web-app", 415), title: "Add keyboard shortcuts to command palette", status: "open" },
	{ id: "3", reason: "mention", repo: "acme/api", type: "PullRequest", url: pr("acme/api", 88), title: "Bump node to v24", status: "merged" },
	{ id: "4", reason: "mention", repo: "acme/api", type: "Issue", url: issue("acme/api", 90), title: "Rate limiter drops valid requests", status: "closed" },
	{ id: "5", reason: "review_requested", repo: "octo-org/cli", type: "PullRequest", url: pr("octo-org/cli", 7), title: "Support --json output for list command", status: "open" },
];

const readIds = new Set<string>();

export const mockNotifications = () =>
	entries
		.filter((e) => !readIds.has(e.id))
		.map((e) => ({
			id: e.id,
			unread: true,
			reason: e.reason,
			updated_at: new Date().toISOString(),
			subject: { type: e.type, title: e.title, url: e.url },
			repository: { full_name: e.repo, html_url: `https://github.com/${e.repo}` },
		}));

export const mockStatus = (id: string) => entries.find((e) => e.id === id)?.status ?? "";

export const mockMarkRead = (id: string) => {
	readIds.add(id);
};
