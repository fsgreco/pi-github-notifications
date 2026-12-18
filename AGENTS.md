# AGENTS.md
<!-- markdownlint-disable MD033 MD032 MD022 MD012 -->

## Scope
A single Pi extension (TUI workflow, no LLM tools): an unread GitHub notifications indicator and an inbox to open or mark items read, powered by the `gh` CLI. Entry: `src/index.ts` via `package.json` `pi.extensions`. Pi loads TypeScript directly; there is no build step and no runtime dependency.

## Layout
- `src/index.ts`: `createExtension(client, options)` (lifecycle, polling timer, commands `/github-notifications` and `/gh-notifications`); the default export is `createExtension(ghClient)`.
- `src/github.ts`: all GitHub access behind the `GhClient` interface (`list`, `status`, `markRead`), the real `gh` client, and pure helpers (`classifyGhError`, `parseGhResponse`, `apiUrlToWebUrl`). No Pi imports.
- `src/sync.ts`: shared file cache in the OS temp dir (`state.json` + `poller.lock`), filtering, auto mark-read of closed review requests, the throttled sync.
- `src/indicator.ts`: indicator widget/footer status, optional terminal title, and the shared-row guest (see below).
- `src/picker.ts`: grouped notification list. `src/select.ts`: minimal select (keeps the cursor, `j/k/q`). `src/settings.ts`: config file and settings menu.
- `demo/mock-extension.ts`: `createExtension(mockClient)` with fake data, own cache dir and settings file. Not published (`demo/` is not in `files`).
- `tests/github.test.ts`: `node --test`, no deps.

## Rules
- Never poll while gh is unusable. `classifyGhError` splits setup errors (`missing`, `unauthenticated`, `forbidden`) from transient ones. Setup errors delete the cache dir, render `!!` and stop the timer; only the command or `/reload` re-checks. Transient errors keep the cached count with `!` and keep polling. A rate-limited 403 is transient.
- No cache file while gh is unusable: a missing file means "check again"; never persist `setupError`.
- Per-item isolation: a failed status lookup renders as no status; a failed auto mark-read leaves the item visible. Only `list()` failures affect the sync result.
- Guard `session_start` with `ctx.hasUI` (no gh calls in `pi -p`/JSON); the command requires `ctx.mode === "tui"` (custom components).
- The cache is global across Pi windows: never put per-window data (cwd, repo, branch) into `filterKey`. Per-window views filter at render time.
- Bump `FILTER_VERSION` in `src/sync.ts` whenever the filtering logic changes.
- Shared row with pi-git-status: protocol `fsgreco:row:host|discover|segment` over `pi.events`, versioned (`ROW_PROTOCOL_VERSION`). pi-git-status is the host and the source of truth (`src/widget.ts` there); payload changes bump the version in both repos.
- Do not replace Pi's footer (`setFooter`); footer placement uses `setStatus`.
- Code style: lookup maps over if/switch ladders, `as const` arrays as the single source of truth, flat types.

## Verification
- `npm run typecheck` and `npm test`.
- Live: `pi -ne -e .` from a second terminal (never type into an already running Pi session from automation: it submits a prompt). With the package also installed, plain `pi -e .` loads it twice. Check: gh logged in, gh logged out (`!!`, no polling), offline (`!`), `pi -p "say ok"` (no gh spawn), and the shared line with pi-git-status.
- Demo data: `pi -ne -e demo/mock-extension.ts`.

## Commits
Conventional commits, author `fsgreco@fastmail.com`, no `Assisted-by` or other trailers. Keep the repo free of personal paths.
