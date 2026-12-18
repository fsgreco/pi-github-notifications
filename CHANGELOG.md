# Changelog

## 0.1.1

- Settings menu title shows a short config path (`~/...`, or just the file name outside the home directory)

## 0.1.0

Initial release.

- Unread GitHub notifications indicator (`top`, `bottom`, or `footer`, configurable alignment, optional Nerd Font icon and terminal title)
- Grouped notification inbox (`/github-notifications`, `/gh-notifications`) with repo headers, status and type icons, open in browser and mark as read actions
- Shared file cache and ETag polling through `gh`, respecting `X-Poll-Interval` and stopping on setup errors (`!!`)
- Configurable notification reasons and automatic mark-read for closed or merged review requests
- Settings menu saving to `github-notifications-config.json`
- Shared-row support with pi-git-status 0.2.0+
