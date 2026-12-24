#!/bin/sh
# Left Sidebar installer for GNOME Shell. Run as your normal user, no root needed.
#
#   Install or update:  curl -fsSL https://raw.githubusercontent.com/SoumikDebnath001/left-sidebar/main/install.sh | sh
#   Uninstall:          curl -fsSL https://raw.githubusercontent.com/SoumikDebnath001/left-sidebar/main/install.sh | sh -s -- --uninstall
#
# Run from a clone (./install.sh), it installs the local files instead.
# Forks: change REPO below, or set LEFT_SIDEBAR_REPO / LEFT_SIDEBAR_BRANCH.

set -eu

REPO="${LEFT_SIDEBAR_REPO:-SoumikDebnath001/left-sidebar}"
BRANCH="${LEFT_SIDEBAR_BRANCH:-main}"

EXT_UUID='left-sidebar@local'
FILES='metadata.json extension.js stylesheet.css'
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
DEST="$DATA_HOME/gnome-shell/extensions/$EXT_UUID"
SCHEMA='org.gnome.shell'

say() { printf '%s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

fetch() {
    if have curl; then
        curl -fsSL "$1" -o "$2"
    elif have wget; then
        wget -qO "$2" "$1"
    else
        die 'curl or wget is required.'
    fi
}

# list_remove KEY: drop our UUID from a GSettings string list.
list_remove() {
    old=$(gsettings get "$SCHEMA" "$1") || return 1
    case $old in
        *"'$EXT_UUID'"*) ;;
        *) return 0 ;;
    esac
    new=$(printf '%s' "$old" |
        sed -e "s/, '$EXT_UUID'//g" -e "s/'$EXT_UUID', //g" -e "s/'$EXT_UUID'//g")
    [ "$new" != '[]' ] || new='@as []'
    gsettings set "$SCHEMA" "$1" "$new"
}

# list_add KEY: append our UUID to a GSettings string list.
list_add() {
    old=$(gsettings get "$SCHEMA" "$1") || return 1
    case $old in
        *"'$EXT_UUID'"*) return 0 ;;
        '@as []' | '[]') new="['$EXT_UUID']" ;;
        *) new="${old%]}, '$EXT_UUID']" ;;
    esac
    gsettings set "$SCHEMA" "$1" "$new"
}

uninstall() {
    if have gsettings; then
        list_remove enabled-extensions || say 'Could not update the enabled extensions list.'
    fi
    rm -rf "$DEST"
    say 'Left Sidebar was removed.'
    say "Your tasks, alarms and settings were kept in $DATA_HOME/left-sidebar"
}

install() {
    have gnome-shell || die 'GNOME Shell was not found. This extension only works on GNOME.'

    TMP=$(mktemp -d)
    trap 'rm -rf "$TMP"' EXIT
    trap 'exit 1' HUP INT TERM

    # $0 is only this script's path when it was run as a file, not piped to sh.
    src=''
    case $0 in
        install.sh | */install.sh) src=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd) ;;
    esac

    if [ -n "$src" ] && [ -f "$src/extension.js" ] && [ -f "$src/metadata.json" ]; then
        say "Installing from $src"
        for f in $FILES; do
            cp "$src/$f" "$TMP/$f" || die "could not read $f"
        done
    else
        say "Downloading from github.com/$REPO ($BRANCH)"
        for f in $FILES; do
            fetch "https://raw.githubusercontent.com/$REPO/$BRANCH/$f" "$TMP/$f" ||
                die "could not download $f"
        done
    fi

    for f in $FILES; do
        [ -s "$TMP/$f" ] || die "$f is empty"
    done
    grep -q "\"$EXT_UUID\"" "$TMP/metadata.json" || die 'metadata.json is not the expected file.'

    version=$(gnome-shell --version 2>/dev/null | sed 's/[^0-9]*\([0-9]*\).*/\1/')
    supported=$(sed -n 's/.*"shell-version"[^[]*\[\([^]]*\)\].*/\1/p' "$TMP/metadata.json" | tr -d '"')
    case ", $supported," in
        *", $version,"*) ;;
        *) die "you have GNOME Shell ${version:-unknown}, but this extension supports: $supported" ;;
    esac

    mkdir -p "$DEST"
    for f in $FILES; do
        cp "$TMP/$f" "$DEST/$f"
        chmod 644 "$DEST/$f"
    done
    say "Installed to $DEST"

    # The running shell does not know a new extension yet, so
    # `gnome-extensions enable` would fail. Set the list it reads at login.
    if have gsettings && list_remove disabled-extensions && list_add enabled-extensions; then
        if [ "$(gsettings get "$SCHEMA" disable-user-extensions)" = true ]; then
            say 'Note: user extensions are turned off. Turn them on in the Extensions app.'
        fi
        say 'Done. Log out and back in to start Left Sidebar.'
    else
        say "Log out and back in, then run: gnome-extensions enable $EXT_UUID"
    fi
}

# Wrapped in a function so a partial download never runs half a script.
main() {
    [ "$(id -u)" -ne 0 ] || die 'run this as your normal user, not with sudo.'
    case ${1:-} in
        '') install ;;
        --uninstall) uninstall ;;
        *) die "unknown option: $1 (the only option is --uninstall)" ;;
    esac
}

main "$@"
