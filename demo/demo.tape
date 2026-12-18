# pi-github-notifications demo (fake data, no GitHub calls). Run from the repo root:
#   vhs demo/demo.tape
# Requires PI_CODING_AGENT_DIR (if you use one) to be set in the shell that runs vhs.

Output demo/demo.gif

Require pi

Set Shell "bash"
Set FontSize 18
Set Width 1400
Set Height 820
Set Padding 20
Set TypingSpeed 60ms
Set Theme "Catppuccin Mocha"
Set WaitTimeout 20s

# Setup off camera: `pi` loads only the mock extension (-ne: no installed copy), neutral working dir.
Hide
Type `alias pi="command pi -ne -e $PWD/demo/mock-extension.ts" && mkdir -p /tmp/pi-gh-notifications-demo-cwd && cd /tmp/pi-gh-notifications-demo-cwd && clear`
Enter
Sleep 1s
Show

# 1. The indicator above the editor
Type "pi"
Enter
Wait+Screen /✉ 5/
Sleep 2s

# 2. The grouped list: move down, open the action menu, mark as read
Type "/gh-notifications"
Sleep 500ms
Enter
Wait+Screen /GitHub Notifications \(5\)/
Sleep 1500ms
Type "j"
Sleep 700ms
Type "j"
Sleep 700ms
Type "j"
Sleep 1s
Enter
Wait+Screen /Mark as read/
Sleep 1500ms
Down
Sleep 700ms
Enter
Wait+Screen /✉ 4/
Sleep 2s

# 3. Settings: cycle position top -> bottom -> footer -> top, alignment right -> left -> center -> right
Type "/gh-notifications settings"
Sleep 500ms
Enter
Enter
Wait+Screen /Position: top/
Sleep 1s
Enter
Sleep 1s
Enter
Sleep 1s
Enter
Sleep 1s
Down
Sleep 500ms
Enter
Sleep 1s
Enter
Sleep 1s
Enter
Sleep 1s
Type "q"
Sleep 2s
