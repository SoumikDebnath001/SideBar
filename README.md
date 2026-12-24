# Left Sidebar

A GNOME Shell extension with desktop cards that appear when you hover the screen edge:
clock and alarms, tasks, dev quick launch, system meters, media controls and a journal.

**Requires GNOME Shell 50.**

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/SoumikDebnath001/left-sidebar/main/install.sh | sh
```

Then log out and back in. No root is needed. Run the same command again to update.

Or from a clone:

```sh
git clone https://github.com/SoumikDebnath001/left-sidebar.git
cd left-sidebar
./install.sh
```

Alarm sounds are played with `gst-play-1.0` or `pw-play`, whichever is installed.

## Uninstall

```sh
curl -fsSL https://raw.githubusercontent.com/SoumikDebnath001/left-sidebar/main/install.sh | sh -s -- --uninstall
```

Your tasks, alarms and settings stay in `~/.local/share/left-sidebar`.
Delete that folder to remove them too.
