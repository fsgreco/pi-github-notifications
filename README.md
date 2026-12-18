# pi-github-notifications
<!-- markdownlint-disable MD033 MD032 MD022 MD012 MD040 -->

Unread GitHub notifications indicator and grouped inbox for [Pi](https://pi.dev), powered by the `gh` CLI.

<p align="center">
  <img src="https://raw.githubusercontent.com/fsgreco/pi-github-notifications/main/demo/demo.gif" alt="pi-github-notifications demo: unread indicator, grouped inbox and settings" />
</p>

## What it shows

- **Indicator**: `✉ N` above the editor, right aligned by default.
- **Grouped list**: notifications grouped under bold repository headers. Each row shows a status icon, a type icon, the title, and a right-aligned `type | status` column.

```
GitHub Notifications (4)

acme/web-app
› ● @ Fix dark mode contrast in sidebar              @ mention | open
  ● ⚑ Add keyboard shortcuts to command palette      ⚑ review  | open

acme/api
  ✔ @ Bump node to v24                               @ mention | merged
  ✕ @ Rate limiter drops valid requests              @ mention | closed
```

Icons used in the list:

| Kind | Icon | Meaning |
|---|---|---|
| Status | `●` | Open |
| Status | `✔` | Merged |
| Status | `✕` | Closed |
| Status | `·` | No status (not a PR or issue, or lookup failed) |
| Type | `@` | Mention |
| Type | `⚑` | Review request |

## Install

```sh
pi install npm:pi-github-notifications
```

Or from the git repository:

```sh
pi install git:github.com/fsgreco/pi-github-notifications
```

Try it once without installing:

```sh
pi -e git:github.com/fsgreco/pi-github-notifications
```

No build step and no runtime dependencies: Pi loads `src/index.ts` directly.

## Requirements

- [GitHub CLI (`gh`)](https://cli.github.com) installed and authenticated with `gh auth login`.
- Fine-grained personal access tokens and GitHub App tokens cannot read notifications. If you use a token instead of `gh auth login` that will need to be a classic token with the `notifications` (or `repo`) scope.

## Commands and keys

| Entry | Action |
|---|---|
| `/github-notifications`, `/gh-notifications` | Open the notification list |
| `/github-notifications settings`, `/gh-notifications settings` | Open the settings menu |

**Notification list**

| Key | Action |
|---|---|
| `j` / `k`, `↑` / `↓` | Move |
| `enter` | Select item |
| `esc`, `q` | Close |

Selecting an item opens an action menu with:

- `Open in browser & mark as read`
- `Mark as read`
- `Cancel`

**Settings menu**

Same navigation keys (`j` / `k`, `↑` / `↓`, `esc`, `q`). Press `enter` to change a value; the cursor stays on the current row.

## Indicator states

| Indicator | Meaning |
|---|---|
| `✉ N` | Unread count matching your configured reasons (`✉ ?` before the first sync finishes). |
| `✉ N !` | The last sync failed (network error, timeout, or rate limit). The cached count stays visible and polling keeps retrying. |
| `✉ !!` | `gh` is missing, not logged in, or the token cannot read notifications. Polling stops until you fix the setup and run `/github-notifications` again (or `/reload`), which also explains what to do. |

## Configure

Works with defaults; no config file needed. Change everything from `/github-notifications settings`.

Settings are saved to `github-notifications-config.json` in Pi's agent directory (`~/.pi/agent/github-notifications-config.json` by default; follows `PI_CODING_AGENT_DIR`).
See [`examples/github-notifications-config.json.example`](./examples/github-notifications-config.json.example).

| Setting | Key | Values | Default | Notes |
|---|---|---|---|---|
| Position | `position` | `top`, `bottom`, `footer` | `top` | Above editor, below editor, or Pi's footer status |
| Alignment | `alignment` | `left`, `center`, `right` | `right` | Applies to `top` and `bottom`; ignored in `footer` |
| Show in terminal title | `showInTitle` | boolean | `false` | Appends `✉ N` to the terminal title |
| Indicator icon | `nerdFont` | boolean | `false` | Use Nerd Font mail icon instead of `✉` in the indicator |
| Reasons | `reasons` | string array | `["mention", "review_requested"]` | Notification reasons to include (see list below) |
| Auto mark closed/merged review requests as read | `autoMarkClosedReviews` | boolean | `true` | Marks `review_requested` items on closed or merged PRs as read on GitHub |

Selectable values for `reasons`: `mention`, `review_requested`, `team_mention`, `assign`, `author`, `comment`, `state_change`, `ci_activity`, `subscribed`, `manual`, `invitation`, `approval_requested`, `security_alert`.

## How it works

- Polls GitHub's `/notifications` API through `gh` at most every 60 seconds (or GitHub's `X-Poll-Interval` header if longer), using ETags (`If-None-Match`) so unchanged polls return `304 Not Modified` and cost nothing.
- Shares a single file cache in the OS temp directory across all Pi windows, with a lock so multiple windows do not poll separately.
- On a full fetch, makes one extra `gh api` call per matching PR or issue to read its state (`open`, `closed`, `merged`). A failed lookup for one item leaves its status blank without failing the sync.
- Silent in `pi -p` and JSON modes (no `gh` calls).

## Privacy and side effects

- No tokens are stored by this extension; `gh` handles authentication.
- Choosing `Mark as read` or `Open in browser & mark as read` marks the thread as read on GitHub.
- Automatic cleanup (`autoMarkClosedReviews`, on by default) marks `review_requested` notifications on closed or merged PRs as read on GitHub. Turn it off in settings if you do not want automatic updates.

## Works with pi-git-status

When both extensions use the same row (`top` or `bottom`), the indicator joins [pi-git-status](https://github.com/fsgreco/pi-git-status)'s line instead of taking its own row, at any alignment (`left`, `center`, or `right`). Requires pi-git-status 0.2.0 or later.

## Limitations

- Only the first page of notifications (up to 50) is fetched.
- Enabling `showInTitle` overwrites the terminal title and can conflict with other extensions that also set it.

## Development

```sh
npm install          # dev types only
npm run typecheck
npm test
pi -ne -e .          # run Pi with only this checkout loaded
```

Try it with mock data (no GitHub calls, separate cache and settings):

```sh
pi -ne -e demo/mock-extension.ts
```

## License

MIT
