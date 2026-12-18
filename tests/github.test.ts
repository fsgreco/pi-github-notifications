import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { apiUrlToWebUrl, classifyGhError, type GhClient, type GhNotification, parseGhResponse } from "../src/github.ts";
import { useSettingsFile } from "../src/settings.ts";
import { createSync } from "../src/sync.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-gh-test-"));
useSettingsFile(path.join(tmp, "config.json")); // defaults; never the user's real config

const err = (fields: Record<string, unknown>) => Object.assign(new Error(String(fields.message ?? "Command failed")), fields);

describe("classifyGhError", () => {
	it("detects setup errors", () => {
		assert.equal(classifyGhError(err({ code: "ENOENT", message: "spawn gh ENOENT" })), "missing");
		assert.equal(classifyGhError(err({ code: 4, stderr: "please run: gh auth login" })), "unauthenticated");
		assert.equal(classifyGhError(err({ code: 1, stderr: "gh: Bad credentials (HTTP 401)" })), "unauthenticated");
		assert.equal(classifyGhError(err({ code: 1, stderr: "gh: Resource not accessible (HTTP 403)" })), "forbidden");
	});

	it("treats rate limits, network and server errors as transient", () => {
		assert.equal(classifyGhError(err({ code: 1, stderr: "gh: API rate limit exceeded (HTTP 403)" })), "transient");
		assert.equal(classifyGhError(err({ code: 1, message: "error connecting to api.github.com" })), "transient");
		assert.equal(classifyGhError(err({ code: 1, stderr: "gh: HTTP 502" })), "transient");
		assert.equal(classifyGhError(err({ killed: true, signal: "SIGTERM" })), "transient");
	});
});

describe("parseGhResponse", () => {
	it("reads status, etag, poll interval and body", () => {
		const res = parseGhResponse(
			'HTTP/2.0 200 OK\r\nEtag: W/"abc"\r\nX-Poll-Interval: 120\r\n\r\n[{"id":"1","unread":true,"reason":"mention","updated_at":""}]',
		);
		assert.equal(res.status, 200);
		assert.equal(res.etag, 'W/"abc"');
		assert.equal(res.pollIntervalSec, 120);
		assert.equal(res.items?.[0].id, "1");
	});

	it("uses the last status line and keeps the previous etag on 304", () => {
		const res = parseGhResponse("HTTP/1.1 302 Found\nLocation: x\n\nHTTP/2.0 304 Not Modified\n\n", 'W/"old"');
		assert.equal(res.status, 304);
		assert.equal(res.etag, 'W/"old"');
		assert.equal(res.items, undefined);
	});
});

describe("apiUrlToWebUrl", () => {
	it("maps pulls and issues to web URLs, with fallbacks", () => {
		assert.equal(apiUrlToWebUrl("https://api.github.com/repos/a/b/pulls/7"), "https://github.com/a/b/pull/7");
		assert.equal(apiUrlToWebUrl("https://api.github.com/repos/a/b/issues/9"), "https://github.com/a/b/issues/9");
		assert.equal(apiUrlToWebUrl("https://api.github.com/repos/a/b/releases/1", "https://github.com/a/b"), "https://github.com/a/b");
		assert.equal(apiUrlToWebUrl(), "https://github.com/notifications");
	});
});

const notification = (id: string, reason: string, unread = true): GhNotification => ({
	id,
	unread,
	reason,
	updated_at: "",
	subject: { type: "PullRequest", title: `PR ${id}`, url: `https://api.github.com/repos/a/b/pulls/${id}` },
	repository: { full_name: "a/b" },
});

const fakeClient = (overrides: Partial<GhClient>): GhClient => ({
	list: async () => ({ status: 200, items: [] }),
	status: async () => ({ state: "open" }),
	markRead: async () => {},
	...overrides,
});

describe("sync", () => {
	it("deletes the cache dir and reports setup errors", async () => {
		const cacheDir = path.join(tmp, "setup");
		const { sync } = createSync(
			fakeClient({ list: async () => Promise.reject(err({ code: "ENOENT" })) }),
			cacheDir,
		);
		const state = await sync(true);
		assert.equal(state.setupError, "missing");
		assert.equal(fs.existsSync(cacheDir), false);
	});

	it("keeps the cached items with lastError on transient errors", async () => {
		const cacheDir = path.join(tmp, "transient");
		let fail = false;
		const { sync } = createSync(
			fakeClient({
				list: async () => (fail ? Promise.reject(err({ message: "timeout" })) : { status: 200, items: [notification("1", "mention")] }),
			}),
			cacheDir,
		);
		assert.equal((await sync(true)).count, 1);
		fail = true;
		const state = await sync(true);
		assert.equal(state.count, 1);
		assert.match(state.lastError ?? "", /timeout/);
		assert.equal(state.setupError, undefined);
	});

	it("filters by reason and unread, hides closed review requests once marked read", async () => {
		const marked: string[] = [];
		const { sync } = createSync(
			fakeClient({
				list: async () => ({
					status: 200,
					items: [
						notification("1", "mention"),
						notification("2", "subscribed"), // reason not enabled by default
						notification("3", "mention", false), // already read
						notification("4", "review_requested"), // merged: auto-marked read
						notification("5", "review_requested"), // status lookup fails: kept, no status
					],
				}),
				status: async (n) => {
					if (n.id === "5") throw new Error("HTTP 404");
					return { state: n.id === "4" ? "merged" : "open" };
				},
				markRead: async (id) => void marked.push(id),
			}),
			path.join(tmp, "filter"),
		);
		const state = await sync(true);
		assert.deepEqual(state.items.map((x) => [x.id, x.status]), [["1", "open"], ["5", ""]]);
		assert.deepEqual(marked, ["4"]);
	});
});
