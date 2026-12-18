import { execFile } from "node:child_process";
import { promisify } from "node:util";

// All GitHub access goes through a GhClient, so demos and tests can swap in a fake. No Pi imports here.

const execFileAsync = promisify(execFile);

export interface GhNotification {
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

export interface ListResult {
	status: number;
	etag?: string;
	pollIntervalSec?: number;
	items?: GhNotification[];
}

export interface GhStatus {
	state: string; // open | closed | merged | ""
	headRef?: string;
	headRepo?: string; // owner/repo
}

export interface GhClient {
	list(etag?: string): Promise<ListResult>;
	/** State plus, for PRs, the head branch and repo so the picker can highlight the current branch. */
	status(n: GhNotification): Promise<GhStatus>;
	markRead(threadId: string): Promise<void>;
}

export const SETUP_ERRORS = ["missing", "unauthenticated", "forbidden"] as const;
export type SetupError = (typeof SETUP_ERRORS)[number];

/**
 * Setup errors need the user to act (install gh, log in, use another token): callers stop polling.
 * Anything else (network, timeout, 5xx, rate limit) is transient and retried.
 */
export function classifyGhError(err: any): SetupError | "transient" {
	if (err?.code === "ENOENT") return "missing"; // gh not on PATH
	const output = `${err?.stdout ?? ""}\n${err?.stderr ?? ""}\n${err?.message ?? ""}`;
	if (/rate limit/i.test(output)) return "transient"; // GitHub answers rate limits with 403 too
	if (err?.code === 4 || /HTTP 401/.test(output)) return "unauthenticated"; // exit 4: `gh help exit-codes`
	// Fine-grained PATs and GitHub App tokens cannot use the notifications API; classic tokens need `notifications` or `repo`.
	if (/HTTP 403/.test(output)) return "forbidden";
	return "transient";
}

/** Splits `gh api -i` output into headers and body; uses the last status line (redirects print several). */
export function parseGhResponse(stdout: string, previousEtag?: string): ListResult {
	const parts = stdout.replace(/\r\n/g, "\n").split("\n\n");
	const bodyText = parts.pop() ?? "";
	const headerText = parts.join("\n\n");

	const statusLines = headerText.match(/HTTP\/[\d.]+\s+(\d{3})/g);
	const status = Number(statusLines?.at(-1)?.match(/(\d{3})/)?.[1] ?? "200");
	const etag = headerText.match(/^etag:\s*(.+)$/im)?.[1]?.trim() ?? previousEtag;
	const pollHeader = headerText.match(/^x-poll-interval:\s*(\d+)$/im)?.[1];
	const pollIntervalSec = pollHeader ? Number(pollHeader) : undefined;

	if (status === 304) return { status, etag, pollIntervalSec };
	const items = bodyText.trim() ? (JSON.parse(bodyText) as GhNotification[]) : [];
	return { status, etag, pollIntervalSec, items };
}

export function apiUrlToWebUrl(apiUrl?: string, repoHtmlUrl?: string): string {
	if (apiUrl) {
		const prMatch = apiUrl.match(/\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/);
		if (prMatch) return `https://github.com/${prMatch[1]}/pull/${prMatch[2]}`;
		const issueMatch = apiUrl.match(/\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/);
		if (issueMatch) return `https://github.com/${issueMatch[1]}/issues/${issueMatch[2]}`;
	}
	return repoHtmlUrl || "https://github.com/notifications";
}

const STATEFUL_SUBJECTS = ["PullRequest", "Issue"];

export const ghClient: GhClient = {
	async list(etag) {
		const args = ["api", "/notifications", "-i"];
		if (etag) args.push("-H", `If-None-Match: ${etag}`);
		// gh exits non-zero on 304 Not Modified; recover the headers from the error.
		const { stdout } = await execFileAsync("gh", args, { timeout: 15_000 }).catch((err) => {
			if (/HTTP\/[\d.]+\s+304/.test(err.stdout ?? "")) return err;
			throw err;
		});
		return parseGhResponse(stdout, etag);
	},

	async status(n) {
		if (!n.subject?.url || !STATEFUL_SUBJECTS.includes(n.subject.type ?? "")) return { state: "" };
		const { stdout } = await execFileAsync(
			"gh",
			[
				"api",
				n.subject.url,
				"--jq",
				'{state: (if .merged then "merged" else .state end), headRef: .head.ref, headRepo: .head.repo.full_name}',
			],
			{ timeout: 10_000 },
		);
		try {
			return JSON.parse(stdout.trim()) as GhStatus;
		} catch {
			return { state: stdout.trim() };
		}
	},

	async markRead(threadId) {
		await execFileAsync("gh", ["api", "--method", "PATCH", `/notifications/threads/${threadId}`], {
			timeout: 10_000,
		});
	},
};
