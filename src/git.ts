import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface LocalGit {
	repo: string | null; // owner/repo lowercased
	branch: string | null;
}

const REMOTE_NAMES = ["upstream", "origin"] as const;

function parseRemoteUrl(url: string): string | null {
	const trimmed = url.trim();
	// https://github.com/owner/repo(.git)  http, https, git://, ssh://
	const m = trimmed.match(/github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?\/?$/i);
	if (!m) return null;
	return m[1].toLowerCase();
}

async function tryRemote(name: string): Promise<string | null> {
	try {
		const { stdout } = await execFileAsync("git", ["remote", "get-url", name], { timeout: 1000 });
		return parseRemoteUrl(stdout) ?? null;
	} catch {
		return null;
	}
}

async function tryBranch(): Promise<string | null> {
	try {
		const { stdout } = await execFileAsync("git", ["branch", "--show-current"], { timeout: 1000 });
		const branch = stdout.trim();
		return branch || null;
	} catch {
		return null;
	}
}

export async function getLocalGit(): Promise<LocalGit> {
	for (const name of REMOTE_NAMES) {
		const repo = await tryRemote(name);
		if (repo) return { repo, branch: await tryBranch() };
	}
	return { repo: null, branch: await tryBranch() };
}

export function parseRemoteForTest(url: string): string | null {
	return parseRemoteUrl(url);
}
