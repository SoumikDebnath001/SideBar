// Left Sidebar — hover-reveal desktop cards for GNOME Shell: clock and alarms,
// tasks, dev quick launch, system meters and media controls.
//
// Everything runs as the logged-in user. State is kept in
// ~/.local/share/left-sidebar/state.json; nothing here needs root.

import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import Cairo from 'cairo';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const VERTICAL = Clutter.Orientation.VERTICAL;

const UI = {
    cardWidth: 352,
    trackWidth: 316,
    tileWidth: 72,
    toolColumns: 4,
    hintSize: 3,
    slotWidth: 300,
    journalWidth: 388,
    artHeight: 150,
    artBase: 140,
    frameInset: 8,
    slotGap: 12,
    openDelay: 110,
    closeDelay: 420,
};

// One card per slot along the screen edge: [id, slot height in pixels].
const CARDS = [
    ['clock', 92],
    ['todo', 150],
    ['dev', 176],
    ['system', 146],
    ['music', 116],
    ['journal', 150],
];

const CARD_NAMES = {
    clock: 'Clock',
    todo: 'Tasks',
    dev: 'Dev tools',
    system: 'System',
    music: 'Music',
    journal: 'Journal',
};

// Screen edges a card can live on.
const SIDES = [['left', 'Left'], ['right', 'Right'], ['top', 'Top'], ['bottom', 'Bottom']];
const DEFAULT_SIDE = 'right';

// How see-through the card backgrounds are: [setting, label, opacity].
const GLASS = [['clear', 'Clear', 0.12], ['glass', 'Glass', 0.5], ['solid', 'Solid', 0.93]];
const DEFAULT_GLASS = 'clear';

const NEON = {
    pink: [1, 0.31, 0.85],
    rose: [0.93, 0.55, 1],
    violet: [0.75, 0.52, 0.99],
    blue: [0.38, 0.38, 1],
    white: [1, 1, 1],
};
const INK = [0.035, 0.02, 0.07];

const ACCENT = [0.659, 0.333, 0.969]; // #a855f7

const LIMITS = {
    todos: 200,
    todoText: 200,
    alarms: 40,
    alarmLabel: 60,
    tools: 40,
    journalEntries: 500,
    journalText: 600,
    journalShown: 60,
    path: 1024,
    linkName: 40,
    linkUrl: 500,
    musicFiles: 300,
    musicDepth: 2,
};

const RING_MAX_SECONDS = 180;
const SNOOZE_MINUTES = 5;
const UNDO_SECONDS = 6;
const TIMER_PRESETS = [5, 10, 25, 50];
const TIMER_MIN = 60;
const TIMER_MAX = 12 * 3600;

const AUDIO_EXTENSIONS = ['mp3', 'ogg', 'oga', 'opus', 'flac', 'wav', 'm4a'];
const BUILTIN_SOUND_DIR = '/usr/share/sounds/freedesktop/stereo';
const BUILTIN_SOUNDS = [
    ['Alarm clock', 'alarm-clock-elapsed.oga'],
    ['Bell', 'bell.oga'],
    ['Chime', 'complete.oga'],
    ['Ringtone', 'phone-incoming-call.oga'],
    ['Soft ping', 'message-new-instant.oga'],
];

const DEFAULT_LINKS = [
    ['GitHub', 'https://github.com'],
    ['Stack Overflow', 'https://stackoverflow.com'],
    ['MDN', 'https://developer.mozilla.org'],
    ['localhost:3000', 'http://localhost:3000'],
];

// The first installed entry of each group becomes a default quick-launch tile.
const DEV_APPS = [
    ['com.microsoft.VSCode.desktop', 'code.desktop', 'code_code.desktop', 'codium.desktop'],
    ['org.gnome.Ptyxis.desktop', 'org.gnome.Terminal.desktop', 'org.gnome.Console.desktop'],
    ['docker-desktop.desktop'],
    ['postman.desktop'],
    ['mongodb-compass.desktop'],
    ['google-chrome.desktop', 'firefox_firefox.desktop', 'firefox.desktop'],
];

const AVATAR_COLORS = ['#a855f7', '#4fb8ff', '#3ecf8e', '#ffb454', '#ff7a90', '#c58bff'];

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';

const MprisRootProxy = Gio.DBusProxy.makeProxyWrapper(`
<node>
  <interface name="org.mpris.MediaPlayer2">
    <method name="Raise"/>
    <property name="CanRaise" type="b" access="read"/>
    <property name="Identity" type="s" access="read"/>
    <property name="DesktopEntry" type="s" access="read"/>
  </interface>
</node>`);

const MprisPlayerProxy = Gio.DBusProxy.makeProxyWrapper(`
<node>
  <interface name="org.mpris.MediaPlayer2.Player">
    <method name="Next"/>
    <method name="Previous"/>
    <method name="PlayPause"/>
    <method name="SetPosition">
      <arg type="o" direction="in"/>
      <arg type="x" direction="in"/>
    </method>
    <property name="PlaybackStatus" type="s" access="read"/>
    <property name="Metadata" type="a{sv}" access="read"/>
    <property name="CanGoNext" type="b" access="read"/>
    <property name="CanGoPrevious" type="b" access="read"/>
    <property name="CanPlay" type="b" access="read"/>
    <property name="CanSeek" type="b" access="read"/>
  </interface>
</node>`);

// ---------------------------------------------------------------- helpers

function logWarn(what, error) {
    console.warn(`[left-sidebar] ${what}: ${error?.message ?? error}`);
}

function cleanString(value, max, fallback = '') {
    if (typeof value !== 'string')
        return fallback;
    // Drop control characters so stored text can never break a label.
    // eslint-disable-next-line no-control-regex
    return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

// Like cleanString, but keeps line breaks (for journal entries).
function cleanText(value, max) {
    if (typeof value !== 'string')
        return '';
    // eslint-disable-next-line no-control-regex
    return value.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
        .replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}

function cleanInt(value, min, max, fallback) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return fallback;
    return Math.min(max, Math.max(min, Math.trunc(value)));
}

function newId() {
    return GLib.uuid_string_random();
}

// Returns a normalised http(s) URL, or null when the input is not one.
function normalizeUrl(input) {
    let text = cleanString(input, LIMITS.linkUrl);
    if (!text || /\s/.test(text))
        return null;
    if (!/^https?:\/\//i.test(text)) {
        // Anything that names another scheme (file:, javascript:, ...) is refused.
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text))
            return null;
        const local = /^(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i.test(text);
        // A bare address must look like a real host: "name.tld" or localhost.
        if (!local && !/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?([/?#].*)?$/i.test(text))
            return null;
        text = `${local ? 'http' : 'https'}://${text}`;
    }
    try {
        const uri = GLib.Uri.parse(text, GLib.UriFlags.NONE);
        const scheme = uri.get_scheme();
        // No user@host forms: they are a classic way to disguise a destination.
        if ((scheme === 'http' || scheme === 'https') && uri.get_host() &&
            !uri.get_userinfo())
            return uri.to_string();
    } catch {
        // not a URL
    }
    return null;
}

function urlHost(url) {
    try {
        const uri = GLib.Uri.parse(url, GLib.UriFlags.NONE);
        const port = uri.get_port();
        return port > 0 ? `${uri.get_host()}:${port}` : uri.get_host();
    } catch {
        return '';
    }
}

function pad2(n) {
    return String(n).padStart(2, '0');
}

function formatDuration(totalSeconds) {
    const s = Math.max(0, Math.round(totalSeconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return h > 0 ? `${h}:${pad2(m)}:${pad2(sec)}` : `${pad2(m)}:${pad2(sec)}`;
}

function parseClockTime(text) {
    const match = /^\s*(\d{1,2})\s*[:.h ]?\s*(\d{2})\s*$/.exec(text ?? '');
    if (!match)
        return null;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour > 23 || minute > 59)
        return null;
    return {hour, minute};
}

function fileExists(path) {
    return typeof path === 'string' && path.startsWith('/') &&
        GLib.file_test(path, GLib.FileTest.IS_REGULAR);
}

function isAudioFile(path) {
    return fileExists(path) &&
        AUDIO_EXTENSIONS.includes(path.split('.').pop().toLowerCase());
}

function builtinSounds() {
    return BUILTIN_SOUNDS
        .map(([name, file]) => ({name, path: `${BUILTIN_SOUND_DIR}/${file}`}))
        .filter(sound => fileExists(sound.path));
}

function soundDisplayName(path) {
    const builtin = builtinSounds().find(sound => sound.path === path);
    if (builtin)
        return builtin.name;
    if (!fileExists(path))
        return 'Default tone';
    return GLib.path_get_basename(path).replace(/\.[^.]+$/, '');
}

function makeIcon(iconName, styleClass = 'lsb-icon') {
    return new St.Icon({icon_name: iconName, style_class: styleClass});
}

function makeLabel(text, styleClass, params = {}) {
    return new St.Label({
        text,
        style_class: styleClass,
        y_align: Clutter.ActorAlign.CENTER,
        ...params,
    });
}

function makeWrappingLabel(text, styleClass) {
    const label = makeLabel(text, styleClass, {x_expand: true});
    label.clutter_text.line_wrap = true;
    label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return label;
}

function makeIconButton(iconName, styleClass, name, onClick) {
    const button = new St.Button({
        style_class: styleClass,
        can_focus: true,
        accessible_name: name,
        child: makeIcon(iconName),
        y_align: Clutter.ActorAlign.CENTER,
    });
    button.connect('clicked', () => onClick());
    return button;
}

function makeTextButton(text, styleClass, onClick) {
    const button = new St.Button({
        style_class: styleClass,
        can_focus: true,
        label: text,
        y_align: Clutter.ActorAlign.CENTER,
    });
    button.connect('clicked', () => onClick());
    return button;
}

function setClass(actor, name, on) {
    if (on)
        actor.add_style_class_name(name);
    else
        actor.remove_style_class_name(name);
}

function setDim(actor, on) {
    actor.opacity = on ? 105 : 255;
}

function makeScroll(child) {
    return new St.ScrollView({
        child,
        hscrollbar_policy: St.PolicyType.NEVER,
        vscrollbar_policy: St.PolicyType.AUTOMATIC,
        overlay_scrollbars: true,
        x_expand: true,
        y_expand: true,
    });
}

// ------------------------------------------------------------------ state

function lookupApp(appId) {
    return Shell.AppSystem.get_default().lookup_app(appId);
}

function cleanTool(tool) {
    if (!tool || typeof tool !== 'object')
        return null;
    const id = cleanString(tool.id, 64) || newId();
    if (tool.type === 'app') {
        const appId = cleanString(tool.appId, 200);
        return /^[\w.-]+\.desktop$/.test(appId) ? {id, type: 'app', appId} : null;
    }
    const name = cleanString(tool.name, LIMITS.linkName);
    const url = normalizeUrl(tool.url);
    return name && url ? {id, type: 'link', name, url} : null;
}

function defaultTools(links) {
    const apps = DEV_APPS
        .map(candidates => candidates.find(appId => lookupApp(appId)))
        .filter(appId => appId)
        .map(appId => ({id: newId(), type: 'app', appId}));
    return [...apps, ...links];
}

function sanitizeState(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};

    const todos = (Array.isArray(src.todos) ? src.todos : [])
        .map(t => ({
            id: cleanString(t?.id, 64) || newId(),
            text: cleanString(t?.text, LIMITS.todoText),
        }))
        .filter(t => t.text)
        .slice(0, LIMITS.todos);

    const alarms = (Array.isArray(src.alarms) ? src.alarms : [])
        .filter(a => a && typeof a === 'object')
        .map(a => ({
            id: cleanString(a.id, 64) || newId(),
            hour: cleanInt(a.hour, 0, 23, 7),
            minute: cleanInt(a.minute, 0, 59, 0),
            label: cleanString(a.label, LIMITS.alarmLabel),
            repeat: a.repeat === true,
            enabled: a.enabled !== false,
            lastFired: cleanString(a.lastFired, 32),
        }))
        .slice(0, LIMITS.alarms);

    const duration = cleanInt(src.timer?.duration, TIMER_MIN, TIMER_MAX, 25 * 60);
    const timer = {
        duration,
        remaining: cleanInt(src.timer?.remaining, 1, TIMER_MAX, duration),
        endsAt: cleanInt(src.timer?.endsAt, 0, Number.MAX_SAFE_INTEGER, 0),
    };

    // Quick-launch tiles. Older saves only had "links"; those are carried over.
    let tools;
    if (Array.isArray(src.tools)) {
        tools = src.tools.map(cleanTool).filter(t => t);
    } else {
        const links = Array.isArray(src.links)
            ? src.links.map(l => cleanTool({...l, type: 'link'})).filter(t => t)
            : DEFAULT_LINKS.map(([name, url]) => ({id: newId(), type: 'link', name, url}));
        tools = defaultTools(links);
    }
    tools = tools.slice(0, LIMITS.tools);

    const snooze = src.snooze && typeof src.snooze === 'object'
        ? {
            at: cleanInt(src.snooze.at, 0, Number.MAX_SAFE_INTEGER, 0),
            title: cleanString(src.snooze.title, 80, 'Alarm'),
        }
        : null;

    // Each card remembers which screen edge it opens from.
    const sides = {};
    for (const [id] of CARDS) {
        const side = src.settings?.sides?.[id];
        sides[id] = SIDES.some(([value]) => value === side) ? side : DEFAULT_SIDE;
    }

    return {
        version: 3,
        todos,
        alarms,
        timer,
        tools,
        snooze: snooze?.at ? snooze : null,
        settings: {
            sides,
            glass: GLASS.some(([value]) => value === src.settings?.glass)
                ? src.settings.glass : DEFAULT_GLASS,
            journalDir: cleanString(src.settings?.journalDir, LIMITS.path),
            hints: src.settings?.hints !== false,
            fullscreen: src.settings?.fullscreen !== false,
            sound: cleanString(src.settings?.sound, 4096),
        },
    };
}

class Store {
    constructor() {
        this._dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'left-sidebar']);
        this._file = Gio.File.new_for_path(
            GLib.build_filenamev([this._dir, 'state.json']));
        this._saveId = 0;
        this.data = this._load();
    }

    _load() {
        let raw = null;
        try {
            const [, bytes] = this._file.load_contents(null);
            raw = JSON.parse(new TextDecoder().decode(bytes));
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                logWarn('could not read saved state, starting fresh', e);
        }
        return sanitizeState(raw);
    }

    _encode() {
        return new TextEncoder().encode(JSON.stringify(this.data, null, 2));
    }

    save() {
        if (this._saveId)
            return;
        this._saveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
            this._saveId = 0;
            this._write(false);
            return GLib.SOURCE_REMOVE;
        });
    }

    _write(sync) {
        const flags = Gio.FileCreateFlags.REPLACE_DESTINATION |
            Gio.FileCreateFlags.PRIVATE;
        try {
            GLib.mkdir_with_parents(this._dir, 0o700);
            if (sync) {
                this._file.replace_contents(this._encode(), null, false, flags, null);
                return;
            }
            this._file.replace_contents_bytes_async(
                new GLib.Bytes(this._encode()), null, false, flags, null,
                (file, result) => {
                    try {
                        file.replace_contents_finish(result);
                    } catch (e) {
                        logWarn('could not save state', e);
                    }
                });
        } catch (e) {
            logWarn('could not save state', e);
        }
    }

    destroy() {
        if (this._saveId) {
            GLib.source_remove(this._saveId);
            this._saveId = 0;
            this._write(true);
        }
    }
}

// ---------------------------------------------------------------- journal

function defaultJournalDir() {
    return GLib.build_filenamev([GLib.get_user_data_dir(), 'left-sidebar']);
}

// Turns what the user typed into an absolute folder path, or null.
function resolveJournalDir(input) {
    let text = cleanString(input, LIMITS.path);
    if (!text)
        return defaultJournalDir();
    if (text === '~' || text.startsWith('~/'))
        text = GLib.get_home_dir() + text.slice(1);
    if (!text.startsWith('/'))
        return null;
    return text.length > 1 ? text.replace(/\/+$/, '') : text;
}

// Journal entries live in one readable file, journal.json, inside a folder
// the user chooses. A file that cannot be understood is never overwritten.
class JournalStore {
    constructor(dir) {
        this._saveId = 0;
        this.setFolder(dir);
    }

    get filePath() {
        return this._file.get_path();
    }

    setFolder(dir) {
        this._flush();
        this._dir = dir;
        this._file = Gio.File.new_for_path(GLib.build_filenamev([dir, 'journal.json']));
        this.entries = [];
        this.error = '';
        this.blocked = false;
        this.existed = false;
        try {
            const [, bytes] = this._file.load_contents(null);
            this.existed = true;
            const raw = JSON.parse(new TextDecoder().decode(bytes));
            if (!raw || !Array.isArray(raw.entries))
                throw new Error('unexpected file layout');
            this.entries = raw.entries
                .map(e => ({
                    id: cleanString(e?.id, 64) || newId(),
                    text: cleanText(e?.text, LIMITS.journalText),
                    at: cleanInt(e?.at, 0, Number.MAX_SAFE_INTEGER, 0),
                }))
                .filter(e => e.text && e.at)
                .sort((a, b) => b.at - a.at)
                .slice(0, LIMITS.journalEntries);
        } catch (e) {
            if (this.existed) {
                this.blocked = true;
                this.error = 'journal.json in this folder could not be read, so ' +
                    'nothing will be written over it. Fix or move that file.';
                logWarn('could not read journal', e);
            } else if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                logWarn('could not open journal', e);
            }
        }
    }

    save() {
        if (this.blocked || this._saveId)
            return;
        this._saveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
            this._saveId = 0;
            this._write(false);
            return GLib.SOURCE_REMOVE;
        });
    }

    _write(sync) {
        if (this.blocked)
            return;
        const flags = Gio.FileCreateFlags.REPLACE_DESTINATION |
            Gio.FileCreateFlags.PRIVATE;
        const data = new TextEncoder().encode(
            JSON.stringify({version: 1, entries: this.entries}, null, 2));
        try {
            GLib.mkdir_with_parents(this._dir, 0o700);
            if (sync) {
                this._file.replace_contents(data, null, false, flags, null);
                return;
            }
            this._file.replace_contents_bytes_async(
                new GLib.Bytes(data), null, false, flags, null,
                (file, result) => {
                    try {
                        file.replace_contents_finish(result);
                    } catch (e) {
                        this.error = 'Could not save the journal to this folder.';
                        logWarn('could not save journal', e);
                    }
                });
        } catch (e) {
            this.error = 'Could not save the journal to this folder.';
            logWarn('could not save journal', e);
        }
    }

    _flush() {
        if (this._saveId) {
            GLib.source_remove(this._saveId);
            this._saveId = 0;
            this._write(true);
        }
    }

    destroy() {
        this._flush();
    }
}

// ------------------------------------------------------------------ sound

// Plays one audio file, optionally looping, in a child process. Arguments are
// passed as an argv array; nothing is ever handed to a shell.
class SoundPlayer {
    constructor() {
        this._generation = 0;
        this._process = null;
        this._fallbackId = 0;
        this._cancellable = null;
    }

    static _argv(path) {
        if (GLib.find_program_in_path('gst-play-1.0'))
            return ['gst-play-1.0', '--no-interactive', '--quiet', path];
        if (GLib.find_program_in_path('pw-play'))
            return ['pw-play', path];
        return null;
    }

    play(path, loop) {
        this.stop();
        const generation = this._generation;
        const argv = isAudioFile(path) ? SoundPlayer._argv(path) : null;
        if (!argv) {
            this._playFallback(loop);
            return;
        }
        this._spawn(argv, loop, generation, 0);
    }

    _spawn(argv, loop, generation, failures) {
        const started = GLib.get_monotonic_time();
        let process;
        try {
            process = Gio.Subprocess.new(argv,
                Gio.SubprocessFlags.STDOUT_SILENCE |
                Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            logWarn('could not start audio player', e);
            this._playFallback(loop);
            return;
        }
        this._process = process;
        process.wait_async(null, (proc, result) => {
            let ok = false;
            try {
                proc.wait_finish(result);
                ok = proc.get_successful();
            } catch {
                // treated as a failure below
            }
            if (generation !== this._generation)
                return;
            this._process = null;
            const quick = GLib.get_monotonic_time() - started < 400000;
            const failed = !ok || quick ? failures + 1 : 0;
            if (loop && failed < 3)
                this._spawn(argv, loop, generation, failed);
            else if (loop || !ok)
                this._playFallback(loop); // the file will not play
        });
    }

    _themeTone() {
        try {
            global.display.get_sound_player().play_from_theme(
                'alarm-clock-elapsed', 'Alarm', this._cancellable);
        } catch (e) {
            logWarn('could not play theme tone', e);
        }
    }

    _playFallback(loop) {
        this._cancellable = new Gio.Cancellable();
        this._themeTone();
        if (!loop)
            return;
        this._fallbackId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            this._themeTone();
            return GLib.SOURCE_CONTINUE;
        });
    }

    stop() {
        this._generation++;
        if (this._fallbackId) {
            GLib.source_remove(this._fallbackId);
            this._fallbackId = 0;
        }
        this._cancellable?.cancel();
        this._cancellable = null;
        if (this._process) {
            this._process.force_exit();
            this._process = null;
        }
    }

    destroy() {
        this.stop();
    }
}

// Lists audio files under ~/Music without blocking the shell.
function scanAudioFiles(root, cancellable, done) {
    const found = [];
    let pending = 0;
    const finish = () => {
        if (--pending === 0)
            done(found);
    };
    const walk = (dir, depth) => {
        pending++;
        dir.enumerate_children_async(
            'standard::name,standard::display-name,standard::type,standard::is-hidden',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_LOW, cancellable,
            (source, result) => {
                let enumerator;
                try {
                    enumerator = source.enumerate_children_finish(result);
                } catch {
                    finish();
                    return;
                }
                const next = () => {
                    enumerator.next_files_async(64, GLib.PRIORITY_LOW, cancellable,
                        (en, res) => {
                            let infos = [];
                            try {
                                infos = en.next_files_finish(res);
                            } catch {
                                // cancelled or unreadable: stop this folder
                            }
                            if (infos.length === 0) {
                                finish();
                                return;
                            }
                            for (const info of infos) {
                                if (info.get_is_hidden())
                                    continue;
                                const type = info.get_file_type();
                                const child = en.get_child(info);
                                if (type === Gio.FileType.DIRECTORY) {
                                    if (depth < LIMITS.musicDepth)
                                        walk(child, depth + 1);
                                } else if (type === Gio.FileType.REGULAR &&
                                    found.length < LIMITS.musicFiles) {
                                    const name = info.get_display_name();
                                    const ext = name.split('.').pop().toLowerCase();
                                    if (AUDIO_EXTENSIONS.includes(ext)) {
                                        found.push({
                                            name: name.replace(/\.[^.]+$/, ''),
                                            path: child.get_path(),
                                        });
                                    }
                                }
                            }
                            next();
                        });
                };
                next();
            });
    };
    walk(root, 0);
}

// ------------------------------------------------------------------ MPRIS

// Tracks every MPRIS media player on the session bus (Spotify, and browsers
// playing YouTube Music or anything else) and exposes one "active" player.
class MprisManager {
    constructor(onChange) {
        this._onChange = onChange;
        this._players = new Map();
        this._cancellable = new Gio.Cancellable();
        this._preferred = null;
        this._serial = 0;
        this._bus = Gio.DBus.session;

        this._subscription = this._bus.signal_subscribe(
            'org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged',
            '/org/freedesktop/DBus', 'org.mpris.MediaPlayer2',
            Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE,
            (_c, _s, _p, _i, _n, params) => {
                const [name, , newOwner] = params.deepUnpack();
                if (!name.startsWith(MPRIS_PREFIX))
                    return;
                this._removePlayer(name);
                if (newOwner)
                    this._addPlayer(name);
            });

        this._bus.call(
            'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'ListNames', null, new GLib.VariantType('(as)'),
            Gio.DBusCallFlags.NONE, -1, this._cancellable,
            (bus, result) => {
                try {
                    const [names] = bus.call_finish(result).deepUnpack();
                    names.filter(n => n.startsWith(MPRIS_PREFIX))
                        .forEach(n => this._addPlayer(n));
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        logWarn('could not list media players', e);
                }
            });
    }

    _addPlayer(busName) {
        if (this._players.has(busName) || !this._cancellable)
            return;
        const player = {busName, root: null, proxy: null, signalId: 0, info: null, seen: 0};
        this._players.set(busName, player);
        const alive = () => this._players.get(busName) === player;

        new MprisRootProxy(this._bus, busName, MPRIS_PATH, (proxy, error) => {
            if (error || !alive())
                return;
            player.root = proxy;
            this._refresh(player);
        }, this._cancellable);

        new MprisPlayerProxy(this._bus, busName, MPRIS_PATH, (proxy, error) => {
            if (error || !alive())
                return;
            player.proxy = proxy;
            player.signalId = proxy.connect('g-properties-changed',
                () => this._refresh(player));
            this._refresh(player);
        }, this._cancellable);
    }

    _removePlayer(busName) {
        const player = this._players.get(busName);
        if (!player)
            return;
        this._players.delete(busName);
        if (player.signalId)
            player.proxy.disconnect(player.signalId);
        if (this._preferred === busName)
            this._preferred = null;
        this._onChange();
    }

    _refresh(player) {
        const proxy = player.proxy;
        if (!proxy)
            return;

        const metadata = {};
        try {
            const raw = proxy.Metadata ?? {};
            for (const key in raw)
                metadata[key] = raw[key].recursiveUnpack();
        } catch {
            // buggy metadata from the player: show what we have
        }

        const artists = Array.isArray(metadata['xesam:artist'])
            ? metadata['xesam:artist'].filter(a => typeof a === 'string')
            : [];
        const length = Number(metadata['mpris:length']);
        const trackId = metadata['mpris:trackid'];
        const url = typeof metadata['xesam:url'] === 'string' ? metadata['xesam:url'] : '';
        const status = proxy.PlaybackStatus ?? 'Stopped';
        const previous = player.info;

        player.info = {
            busName: player.busName,
            status,
            playing: status === 'Playing',
            title: cleanString(metadata['xesam:title'], 300),
            artist: cleanString(artists.join(', '), 300),
            artUrl: typeof metadata['mpris:artUrl'] === 'string' ? metadata['mpris:artUrl'] : '',
            length: Number.isFinite(length) && length > 0 ? length : 0,
            trackId: typeof trackId === 'string' ? trackId : '',
            source: this._sourceName(player, url),
            canNext: !!proxy.CanGoNext,
            canPrevious: !!proxy.CanGoPrevious,
            canPlay: !!proxy.CanPlay,
            canSeek: !!proxy.CanSeek,
        };
        if (!previous || previous.status !== status || previous.title !== player.info.title)
            player.seen = ++this._serial;
        this._onChange();
    }

    _sourceName(player, url) {
        const host = urlHost(url);
        if (host.endsWith('music.youtube.com'))
            return 'YouTube Music';
        if (host.endsWith('spotify.com') || player.busName.toLowerCase().includes('spotify'))
            return 'Spotify';
        if (host.endsWith('youtube.com'))
            return 'YouTube';
        const identity = cleanString(player.root?.Identity, 40);
        if (identity)
            return identity;
        return cleanString(player.busName.slice(MPRIS_PREFIX.length).split('.')[0], 40) ||
            'Media player';
    }

    // Players that have something to show, most relevant first.
    get players() {
        return [...this._players.values()]
            .filter(p => p.info && (p.info.title || p.info.canPlay))
            .sort((a, b) => (b.info.playing - a.info.playing) || (b.seen - a.seen))
            .map(p => p.info);
    }

    get active() {
        const list = this.players;
        return list.find(p => p.busName === this._preferred) ?? list[0] ?? null;
    }

    prefer(busName) {
        this._preferred = busName;
        this._onChange();
    }

    _call(busName, method, ...args) {
        const proxy = this._players.get(busName)?.proxy;
        if (!proxy)
            return;
        proxy[`${method}Async`](...args).catch(e => logWarn(`media ${method} failed`, e));
    }

    playPause(busName) {
        this._call(busName, 'PlayPause');
    }

    next(busName) {
        this._call(busName, 'Next');
    }

    previous(busName) {
        this._call(busName, 'Previous');
    }

    seek(info, positionUs) {
        if (!info.canSeek || !info.trackId.startsWith('/'))
            return;
        this._call(info.busName, 'SetPosition', info.trackId, Math.round(positionUs));
    }

    raise(busName) {
        const root = this._players.get(busName)?.root;
        if (!root)
            return;
        const entry = cleanString(root.DesktopEntry, 200);
        const app = entry
            ? Shell.AppSystem.get_default().lookup_app(`${entry}.desktop`)
            : null;
        if (app)
            app.activate();
        else if (root.CanRaise)
            root.RaiseAsync().catch(e => logWarn('media raise failed', e));
    }

    // Position is not signalled by MPRIS, so it has to be asked for.
    queryPosition(busName, callback) {
        if (!this._cancellable)
            return;
        this._bus.call(
            busName, MPRIS_PATH, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [MPRIS_PLAYER_IFACE, 'Position']),
            new GLib.VariantType('(v)'), Gio.DBusCallFlags.NONE, 1500,
            this._cancellable,
            (bus, result) => {
                try {
                    const [value] = bus.call_finish(result).deepUnpack();
                    const position = Number(value.unpack());
                    if (Number.isFinite(position))
                        callback(position);
                } catch {
                    // player went away or does not report a position
                }
            });
    }

    destroy() {
        this._cancellable.cancel();
        this._cancellable = null;
        this._bus.signal_unsubscribe(this._subscription);
        for (const player of this._players.values()) {
            if (player.signalId)
                player.proxy.disconnect(player.signalId);
        }
        this._players.clear();
        this._onChange = () => {};
    }
}

// ----------------------------------------------------------------- reveal

// Shows `actor` when the pointer rests on `trigger`, hides it again shortly
// after the pointer has left both, unless `canAutoClose()` says to keep it open.
class Reveal {
    constructor({actor, trigger, offset, canOpen, canAutoClose, onOpened, onClosed}) {
        this.actor = actor;
        this.trigger = trigger;
        this.isOpen = false;
        this._offset = offset;
        this._canOpen = canOpen ?? (() => true);
        this._canAutoClose = canAutoClose ?? (() => true);
        this._onOpened = onOpened ?? (() => {});
        this._onClosed = onClosed ?? (() => {});
        this._openId = 0;
        this._closeId = 0;

        trigger.connect('enter-event', (_a, event) => {
            const buttons = Clutter.ModifierType.BUTTON1_MASK |
                Clutter.ModifierType.BUTTON2_MASK | Clutter.ModifierType.BUTTON3_MASK;
            if (event.get_state() & buttons)
                return Clutter.EVENT_PROPAGATE;
            this._cancelOpen();
            this._openId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, UI.openDelay, () => {
                this._openId = 0;
                if (this._canOpen())
                    this.open();
                return GLib.SOURCE_REMOVE;
            });
            return Clutter.EVENT_PROPAGATE;
        });
        trigger.connect('leave-event', () => {
            this._cancelOpen();
            return Clutter.EVENT_PROPAGATE;
        });
        actor.connect('notify::hover', () => this.poke());
        trigger.connect('notify::hover', () => this.poke());
    }

    get _hovered() {
        return this.actor.hover || this.trigger.hover;
    }

    _cancelOpen() {
        if (this._openId) {
            GLib.source_remove(this._openId);
            this._openId = 0;
        }
    }

    _cancelClose() {
        if (this._closeId) {
            GLib.source_remove(this._closeId);
            this._closeId = 0;
        }
    }

    // Re-evaluates whether the actor should start closing.
    poke() {
        this._cancelClose();
        if (!this.isOpen || this._hovered)
            return;
        this._closeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, UI.closeDelay, () => {
            this._closeId = 0;
            if (!this._hovered && this._canAutoClose())
                this.close();
            return GLib.SOURCE_REMOVE;
        });
    }

    open() {
        this._cancelOpen();
        if (this.isOpen)
            return;
        this.isOpen = true;
        const [dx, dy] = this._offset();
        this.actor.remove_all_transitions();
        this.actor.set({opacity: 0, translation_x: dx, translation_y: dy});
        this.actor.show();
        this._onOpened();
        this.actor.ease({
            opacity: 255,
            translation_x: 0,
            translation_y: 0,
            duration: 180,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onStopped: () => {
                if (!this.isOpen)
                    return;
                this.actor.sync_hover();
                this.trigger.sync_hover();
                this.poke();
            },
        });
    }

    close(immediate = false) {
        this._cancelOpen();
        this._cancelClose();
        if (!this.isOpen)
            return;
        this.isOpen = false;
        const finish = () => {
            if (this.isOpen)
                return;
            this.actor.hide();
            this._onClosed();
        };
        this.actor.remove_all_transitions();
        if (immediate) {
            finish();
            return;
        }
        const [dx, dy] = this._offset();
        this.actor.ease({
            opacity: 0,
            translation_x: dx,
            translation_y: dy,
            duration: 150,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onStopped: finish,
        });
    }

    destroy() {
        this._cancelOpen();
        this._cancelClose();
        this.isOpen = false;
        this._onClosed = () => {};
        this._onOpened = () => {};
    }
}

// ------------------------------------------------------------------ cards

function formatGib(bytes) {
    const gib = bytes / 1024 ** 3;
    return gib < 10 ? `${gib.toFixed(1)}G` : `${Math.round(gib)}G`;
}

function drawRing(area, fraction) {
    const cr = area.get_context();
    const [width, height] = area.get_surface_size();
    const lineWidth = 5;
    const radius = Math.min(width, height) / 2 - lineWidth;
    cr.setLineWidth(lineWidth);
    cr.setSourceRGBA(1, 1, 1, 0.13);
    cr.arc(width / 2, height / 2, radius, 0, 2 * Math.PI);
    cr.stroke();
    const value = Math.min(1, Math.max(0, fraction));
    if (value > 0.005) {
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setSourceRGBA(...ACCENT, 1);
        cr.arc(width / 2, height / 2, radius,
            -Math.PI / 2, -Math.PI / 2 + value * 2 * Math.PI);
        cr.stroke();
    }
    cr.$dispose();
}

// Draws a row of bars; `levels` are 0..1 heights, `lit` how many are bright.
function drawBars(area, levels, lit) {
    const cr = area.get_context();
    const [width, height] = area.get_surface_size();
    const count = levels.length;
    const step = width / count;
    const barWidth = Math.max(2, Math.floor(step * 0.55));
    levels.forEach((level, i) => {
        const barHeight = Math.max(2, Math.round(height * Math.min(1, level)));
        cr.setSourceRGBA(...ACCENT, i < lit ? 1 : 0.22);
        cr.rectangle(Math.round(i * step), height - barHeight, barWidth, barHeight);
        cr.fill();
    });
    cr.$dispose();
}

// Strokes the current path as a glowing neon line.
function neonStroke(cr, color, width = 1.5) {
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setSourceRGBA(...color, 0.14);
    cr.setLineWidth(width + 6);
    cr.strokePreserve();
    cr.setSourceRGBA(...color, 0.32);
    cr.setLineWidth(width + 2.5);
    cr.strokePreserve();
    cr.setSourceRGBA(...color, 1);
    cr.setLineWidth(width);
    cr.stroke();
}

function inkFill(cr) {
    cr.setSourceRGBA(...INK, 0.97);
    cr.fillPreserve();
}

// The journal card outline: a rounded frame with a notch that cradles the
// "+" button, and the glowing top edge of the inner panel.
function drawJournalFrame(area, fillAlpha) {
    const cr = area.get_context();
    const [w, h] = area.get_surface_size();
    const m = UI.frameInset;
    const r = 30;
    const bump = 22;
    const bottom = h - m - bump;
    const cx = w / 2;

    cr.newPath();
    cr.arc(m + r, m + r, r, Math.PI, 1.5 * Math.PI);
    cr.arc(w - m - r, m + r, r, 1.5 * Math.PI, 2 * Math.PI);
    cr.arc(w - m - r, bottom - r, r, 0, 0.5 * Math.PI);
    cr.lineTo(cx + 58, bottom);
    cr.curveTo(cx + 36, bottom, cx + 36, bottom + bump, cx, bottom + bump);
    cr.curveTo(cx - 36, bottom + bump, cx - 36, bottom, cx - 58, bottom);
    cr.arc(m + r, bottom - r, r, 0.5 * Math.PI, Math.PI);
    cr.closePath();
    cr.setSourceRGBA(...INK, fillAlpha);
    cr.fillPreserve();
    neonStroke(cr, NEON.rose, 1.6);

    const top = m + UI.artBase;
    cr.newPath();
    cr.moveTo(m, top + r + 8);
    cr.arc(m + r, top + r, r, Math.PI, 1.5 * Math.PI);
    cr.lineTo(w - m - r, top);
    cr.arc(w - m - r, top + r, r, 1.5 * Math.PI, 2 * Math.PI);
    cr.lineTo(w - m, top + r + 8);
    neonStroke(cr, NEON.pink, 1.4);
    cr.$dispose();
}

// The journal header: a neon skyline, a coffee cup and a cat in headphones
// dozing on the edge of the panel.
function drawJournalArt(area) {
    const cr = area.get_context();
    const [w] = area.get_surface_size();
    const base = UI.artBase;
    const PI = Math.PI;

    const codeMark = (x, y, size) => {
        cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
        cr.setFontSize(size);
        cr.setSourceRGBA(...NEON.white, 1);
        cr.moveTo(x, y);
        cr.showText('</>');
    };
    const tower = (x, top, width, rows) => {
        cr.newPath();
        cr.moveTo(x, base);
        cr.lineTo(x, top);
        cr.lineTo(x + width, top);
        cr.lineTo(x + width, base);
        neonStroke(cr, NEON.blue, 1.2);
        cr.setSourceRGBA(...NEON.pink, 0.95);
        for (let row = 0; row < rows; row++) {
            for (let col = 0; col < 2; col++) {
                cr.rectangle(x + 4 + col * (width - 6) / 2, top + 7 + row * 9,
                    (width - 12) / 2, 5);
            }
        }
        cr.fill();
    };
    const bar = (x, top, color) => {
        cr.newPath();
        cr.moveTo(x, top);
        cr.lineTo(x, base);
        neonStroke(cr, color, 1.3);
    };

    // Moon
    cr.setSourceRGBA(...NEON.pink, 0.16);
    cr.arc(w - 46, 34, 29, 0, 2 * PI);
    cr.fill();
    cr.setSourceRGBA(1, 0.24, 0.7, 1);
    cr.arc(w - 46, 34, 19, 0, 2 * PI);
    cr.fill();

    // Skyline
    bar(58, 16, NEON.pink);
    bar(70, 34, NEON.pink);
    bar(46, 24, NEON.blue);
    bar(84, 14, NEON.blue);
    tower(22, 64, 26, 4);
    tower(92, 72, 20, 3);
    cr.newPath();
    cr.moveTo(112, 96);
    cr.lineTo(120, 96);
    cr.lineTo(120, 108);
    cr.lineTo(128, 108);
    cr.lineTo(128, base);
    neonStroke(cr, NEON.blue, 1.1);
    tower(w - 34, 70, 18, 4);

    // Sparkle
    cr.newPath();
    cr.moveTo(w * 0.34 - 5, 26);
    cr.lineTo(w * 0.34 + 5, 26);
    cr.moveTo(w * 0.34, 21);
    cr.lineTo(w * 0.34, 31);
    neonStroke(cr, NEON.white, 0.9);

    // Coffee cup
    const cup = w * 0.4;
    cr.newPath();
    cr.arc(cup + 23, base - 20, 8, -0.5 * PI, 0.5 * PI);
    neonStroke(cr, NEON.rose, 1.4);
    cr.newPath();
    cr.moveTo(cup - 21, base - 34);
    cr.curveTo(cup - 21, base - 8, cup - 13, base - 2, cup, base - 2);
    cr.curveTo(cup + 13, base - 2, cup + 21, base - 8, cup + 21, base - 34);
    cr.closePath();
    inkFill(cr);
    neonStroke(cr, NEON.rose, 1.5);
    codeMark(cup - 11, base - 13, 10);
    cr.newPath();
    cr.moveTo(cup - 6, base - 42);
    cr.curveTo(cup - 15, base - 52, cup + 3, base - 60, cup - 6, base - 72);
    cr.moveTo(cup + 7, base - 42);
    cr.curveTo(cup - 1, base - 50, cup + 14, base - 56, cup + 7, base - 64);
    neonStroke(cr, NEON.rose, 1.2);

    // Cat: body hump behind the head
    const x = w - 212;
    cr.newPath();
    cr.moveTo(x + 104, base - 80);
    cr.curveTo(x + 160, base - 78, x + 190, base - 38, x + 192, base);
    cr.lineTo(x + 104, base);
    cr.closePath();
    inkFill(cr);
    cr.newPath();
    cr.moveTo(x + 120, base - 80);
    cr.curveTo(x + 164, base - 76, x + 190, base - 38, x + 192, base);
    neonStroke(cr, NEON.rose, 1.5);

    // Head with ears
    cr.newPath();
    cr.moveTo(x + 20, base - 24);
    cr.curveTo(x + 8, base - 50, x + 16, base - 68, x + 28, base - 76);
    cr.lineTo(x + 12, base - 114);
    cr.lineTo(x + 58, base - 94);
    cr.curveTo(x + 72, base - 100, x + 84, base - 100, x + 94, base - 96);
    cr.lineTo(x + 114, base - 132);
    cr.lineTo(x + 130, base - 84);
    cr.curveTo(x + 148, base - 66, x + 148, base - 36, x + 136, base - 20);
    cr.curveTo(x + 110, base - 2, x + 46, base - 2, x + 20, base - 24);
    cr.closePath();
    inkFill(cr);
    neonStroke(cr, NEON.rose, 1.6);

    // Inner ears
    cr.setSourceRGBA(1, 0.24, 0.7, 1);
    cr.newPath();
    cr.moveTo(x + 20, base - 103);
    cr.lineTo(x + 29, base - 82);
    cr.lineTo(x + 47, base - 92);
    cr.closePath();
    cr.moveTo(x + 111, base - 120);
    cr.lineTo(x + 104, base - 97);
    cr.lineTo(x + 123, base - 90);
    cr.closePath();
    cr.fill();

    // Sleepy eyes and mouth
    cr.newPath();
    cr.arc(x + 56, base - 44, 9, 1.15 * PI, 1.85 * PI);
    cr.newSubPath();
    cr.arc(x + 96, base - 48, 9, 1.15 * PI, 1.85 * PI);
    cr.newSubPath();
    cr.arc(x + 72, base - 36, 4, 0.1 * PI, 0.9 * PI);
    cr.newSubPath();
    cr.arc(x + 80, base - 36, 4, 0.1 * PI, 0.9 * PI);
    neonStroke(cr, NEON.rose, 1.4);

    // Whiskers
    cr.newPath();
    cr.moveTo(x + 34, base - 38);
    cr.lineTo(x + 18, base - 42);
    cr.moveTo(x + 34, base - 32);
    cr.lineTo(x + 18, base - 30);
    cr.moveTo(x + 122, base - 40);
    cr.lineTo(x + 138, base - 44);
    cr.moveTo(x + 122, base - 34);
    cr.lineTo(x + 138, base - 32);
    neonStroke(cr, NEON.pink, 0.9);

    // Headphone
    cr.newPath();
    cr.arc(x + 142, base - 66, 16, 0, 2 * PI);
    inkFill(cr);
    neonStroke(cr, NEON.blue, 1.8);
    codeMark(x + 133, base - 63, 9);

    // Paws resting over the panel edge
    for (const paw of [x + 46, x + 110]) {
        cr.newPath();
        cr.moveTo(paw - 17, base + 1);
        cr.curveTo(paw - 19, base - 15, paw + 19, base - 15, paw + 17, base + 1);
        cr.curveTo(paw + 12, base + 8, paw - 12, base + 8, paw - 17, base + 1);
        cr.closePath();
        inkFill(cr);
        neonStroke(cr, NEON.rose, 1.4);
        cr.newPath();
        cr.moveTo(paw - 5, base - 1);
        cr.lineTo(paw - 5, base + 5);
        cr.moveTo(paw + 5, base - 1);
        cr.lineTo(paw + 5, base + 5);
        neonStroke(cr, NEON.rose, 1);
    }
    cr.$dispose();
}

class Sidebar {
    constructor() {
        this._destroyed = false;
        this._store = new Store();
        this._state = this._store.data;
        this._journal = new JournalStore(
            resolveJournalDir(this._state.settings.journalDir) ?? defaultJournalDir());
        this._journalEditId = null;
        this._journalMenuId = null;
        this._journalConfirmId = null;
        this._sound = new SoundPlayer();
        this._scanCancellable = null;
        this._diskCancellable = new Gio.Cancellable();

        this._grab = null;
        this._grabCard = null;
        this._releasing = false;
        this._compositing = false;
        this._ringing = null;
        this._undo = null;
        this._editTools = false;
        this._pickerOpen = false;
        this._musicFiles = [];
        this._position = {busName: '', value: 0, at: 0};
        this._lastArt = null;
        this._lastClock = '';
        this._seconds = 0;
        this._slots = new Map();
        this._cpuSample = null;
        this._system = {cpu: 0, ram: 0, disk: 0};
        this._diskAge = 0;
        this._vizId = 0;
        this._vizLevels = new Array(26).fill(0.08);

        const builders = {
            clock: card => this._buildClockCard(card),
            todo: card => this._buildTodoCard(card),
            dev: card => this._buildDevCard(card),
            system: card => this._buildSystemCard(card),
            music: card => this._buildMusicCard(card),
            journal: card => this._buildJournalCard(card),
        };

        // The edge strips go in after the cards so they stay on top: pushing
        // another strip always works, even where a tall open card overlaps it.
        this._cards = new Map();
        for (const [id] of CARDS) {
            const trigger = new St.Widget({
                reactive: true,
                track_hover: true,
                style_class: 'lsb-hint',
            });
            this._cards.set(id, {id, trigger});
            this._createCard(id, builders[id]);
        }
        // Their visibility in fullscreen is handled here (see _syncSession)
        // rather than by the shell, which would hide them mid-use.
        for (const {trigger} of this._cards.values())
            Main.layoutManager.addChrome(trigger);

        this._mpris = new MprisManager(() => this._syncMedia());

        Main.layoutManager.connectObject(
            'monitors-changed', () => this._relayout(), this);
        Main.overview.connectObject('showing', () => this._closeAll(true), this);
        Main.sessionMode.connectObject('updated', () => this._syncSession(), this);
        global.display.connectObject(
            'in-fullscreen-changed', () => this._syncSession(), this);

        this._relayout();
        this._syncTodos();
        this._syncTimer();
        this._syncAlarms();
        this._syncSound();
        this._syncTools();
        this._syncSettings();
        this._syncGlass();
        this._syncJournal();
        this._syncMedia();
        this._syncSession();

        this._tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            try {
                this._tick();
            } catch (e) {
                logWarn('tick failed', e);
            }
            return GLib.SOURCE_CONTINUE;
        });
        this._tick();
    }

    _save() {
        this._store.save();
    }

    _isOpen(id) {
        return this._cards.get(id).reveal.isOpen;
    }

    _side(id) {
        return this._state.settings.sides[id] ?? DEFAULT_SIDE;
    }

    // Where a card slides in from: just off its own edge.
    _slideOffset(id) {
        return {left: [-16, 0], right: [16, 0], top: [0, -16], bottom: [0, 16]}[this._side(id)];
    }

    // ------------------------------------------------------- card plumbing

    _createCard(id, build) {
        const entry = this._cards.get(id);
        const root = new St.BoxLayout({
            style_class: 'lsb-root',
            reactive: true,
            track_hover: true,
            visible: false,
        });
        // The journal draws its own frame; every other card is a plain panel.
        const card = new St.BoxLayout({
            style_class: id === 'journal' ? 'lsb-journal' : `lsb-card lsb-card-${id}`,
            orientation: VERTICAL,
            width: id === 'journal' ? UI.journalWidth : UI.cardWidth,
        });
        root.add_child(card);
        entry.root = root;
        entry.card = card;
        build(card);

        // While an entry is being typed in, the shell holds a grab on the
        // card: Escape or a click anywhere outside ends it.
        root.connect('key-press-event', (_a, event) => {
            if (event.get_key_symbol() === Clutter.KEY_Escape) {
                this._closeCard(id);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        root.connect('button-press-event', (_a, event) => {
            if (this._grabCard !== id)
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            const [rx, ry] = root.get_transformed_position();
            const [rw, rh] = root.get_transformed_size();
            if (x < rx || y < ry || x > rx + rw || y > ry + rh) {
                this._closeCard(id);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        root.connect('notify::height', () => this._positionCard(id, true));

        Main.layoutManager.addChrome(root);

        entry.reveal = new Reveal({
            actor: root,
            trigger: entry.trigger,
            offset: () => this._slideOffset(id),
            // A ringing alarm keeps the stage to itself until it is stopped.
            canOpen: () => id === 'clock' || !this._ringing,
            canAutoClose: () => this._grabCard !== id &&
                !(id === 'clock' && this._ringing),
            onOpened: () => this._onCardOpened(id),
            onClosed: () => this._onCardClosed(id),
        });
    }

    _makeHeader(card, iconName, title) {
        const header = new St.BoxLayout({style_class: 'lsb-header'});
        if (iconName)
            header.add_child(makeIcon(iconName, 'lsb-icon lsb-header-icon'));
        header.add_child(makeLabel(title, 'lsb-title', {x_expand: true}));
        card.add_child(header);
        return header;
    }

    // Entries only receive key presses while the shell holds a modal grab.
    _makeEntry(cardId, hint, maxLength, onActivate) {
        const entry = new St.Entry({
            style_class: 'lsb-entry',
            hint_text: hint,
            can_focus: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        entry.clutter_text.set_max_length(maxLength);
        entry.clutter_text.connect('key-focus-in', () => this._beginTyping(cardId, entry));
        entry.clutter_text.connect('text-changed',
            () => entry.remove_style_class_name('lsb-entry-error'));
        if (onActivate)
            entry.clutter_text.connect('activate', () => onActivate());
        return entry;
    }

    _beginTyping(cardId, entry) {
        if (this._grab || this._releasing || this._destroyed || !this._isOpen(cardId))
            return;
        try {
            this._grab = Main.pushModal(this._cards.get(cardId).root,
                {actionMode: Shell.ActionMode.POPUP});
            this._grabCard = cardId;
        } catch (e) {
            this._grab = null;
            this._grabCard = null;
            logWarn('could not take keyboard focus', e);
            return;
        }
        entry.grab_key_focus();
    }

    _endTyping() {
        if (!this._grab)
            return;
        const grab = this._grab;
        this._grab = null;
        this._grabCard = null;
        // Releasing hands focus back to the entry for a moment; that must not
        // be mistaken for the user starting to type again.
        this._releasing = true;
        try {
            Main.popModal(grab);
            global.stage.set_key_focus(null);
        } catch (e) {
            logWarn('could not release keyboard focus', e);
        }
        this._releasing = false;
    }

    // Cards sharing an edge get consecutive slots along it, centred.
    _relayout() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || this._destroyed)
            return;
        const hint = UI.hintSize;
        const gap = UI.slotGap;

        for (const [side] of SIDES) {
            const cards = CARDS.filter(([id]) => this._side(id) === side);
            if (cards.length === 0)
                continue;
            const vertical = side === 'left' || side === 'right';
            const lengths = cards.map(([, height]) => vertical ? height : UI.slotWidth);
            const natural = lengths.reduce((sum, length) => sum + length + gap, -gap);
            const span = vertical ? monitor.height : monitor.width;
            const scale = Math.min(1, (span - 40) / natural);
            let start = (vertical ? monitor.y : monitor.x) +
                Math.floor((span - natural * scale) / 2);

            cards.forEach(([id], i) => {
                const {trigger, root} = this._cards.get(id);
                const length = Math.max(8, Math.floor(lengths[i] * scale));
                this._slots.set(id, {start, length});
                if (vertical) {
                    trigger.set_size(hint, length);
                    trigger.set_position(
                        side === 'right' ? monitor.x + monitor.width - hint : monitor.x,
                        start);
                } else {
                    trigger.set_size(length, hint);
                    trigger.set_position(start,
                        side === 'bottom' ? monitor.y + monitor.height - hint : monitor.y);
                }
                setClass(trigger, 'shown', this._state.settings.hints);
                setClass(root, 'lsb-root-side', vertical);
                setClass(root, 'lsb-root-flat', !vertical);
                start += length + Math.floor(gap * scale);
                this._positionCard(id);
            });
        }
    }

    // A card opens level with its slot, nudged back if it would run off screen.
    _positionCard(id, measured = false) {
        const monitor = Main.layoutManager.primaryMonitor;
        const root = this._cards?.get(id)?.root;
        const slot = this._slots.get(id);
        if (!monitor || !root || !slot || this._destroyed)
            return;
        const [, width] = root.get_preferred_width(-1);
        // Once the card has been laid out its real height is known exactly.
        const height = measured ? root.height : root.get_preferred_height(width)[1];
        const side = this._side(id);
        const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
        let x, y;
        if (side === 'left' || side === 'right') {
            x = side === 'right' ? monitor.x + monitor.width - width : monitor.x;
            y = clamp(slot.start, monitor.y + 8, monitor.y + monitor.height - 8 - height);
        } else {
            x = clamp(slot.start + Math.floor((slot.length - width) / 2),
                monitor.x + 8, monitor.x + monitor.width - 8 - width);
            y = side === 'bottom' ? monitor.y + monitor.height - height : monitor.y;
        }
        root.set_position(x, y);
    }

    // A fullscreen window is normally drawn straight to the screen, skipping
    // the layer these cards live on, which makes a card flicker or vanish.
    // While any card is showing, ask the compositor to draw normally.
    _syncCompositing() {
        const needed = !this._destroyed &&
            [...this._cards.values()].some(card => card.root?.visible);
        if (needed === this._compositing)
            return;
        this._compositing = needed;
        if (needed)
            global.compositor.disable_unredirect();
        else
            global.compositor.enable_unredirect();
    }

    _onCardOpened(id) {
        this._syncCompositing();
        // Only the card that was pushed stays open.
        for (const [otherId] of CARDS) {
            if (otherId !== id)
                this._closeCard(otherId);
        }
        this._positionCard(id);
        if (id === 'clock') {
            this._secondsArea.queue_repaint();
        } else if (id === 'system') {
            this._sampleSystem();
        } else if (id === 'music') {
            this._pollPosition();
            this._syncViz();
        }
    }

    _onCardClosed(id) {
        if (this._grabCard === id)
            this._endTyping();
        this._syncCompositing();
        this._syncSession();
        if (id === 'clock') {
            this._closeSoundPicker();
            this._settingsScroll.hide();
        } else if (id === 'todo') {
            this._todoAddRow.hide();
        } else if (id === 'dev') {
            this._toolAdd.hide();
            this._toolSearch.set_text('');
            if (this._editTools) {
                this._editTools = false;
                this._syncTools();
            }
        } else if (id === 'music') {
            this._syncViz();
        } else if (id === 'journal') {
            this._journalComposer.hide();
            this._journalEditId = null;
            if (this._journalMenuId || this._journalConfirmId) {
                this._journalMenuId = null;
                this._journalConfirmId = null;
                this._syncJournal();
            }
        }
    }

    _closeCard(id, immediate = false) {
        if (this._grabCard === id)
            this._endTyping();
        this._cards.get(id).reveal.close(immediate);
    }

    _closeAll(immediate = false) {
        for (const [id] of CARDS)
            this._closeCard(id, immediate);
    }

    // Hide everything on the lock screen; alarms keep running underneath.
    _syncSession() {
        const locked = Main.sessionMode.isLocked;
        if (locked)
            this._closeAll(true);
        // Optionally stay out of the way while an app is fullscreen.
        const fullscreen = !this._state.settings.fullscreen &&
            !!Main.layoutManager.primaryMonitor?.inFullscreen;
        for (const {trigger, reveal} of this._cards.values()) {
            trigger.reactive = !locked;
            // An open card keeps its strip, so it never vanishes under the pointer.
            trigger.visible = !fullscreen || reveal.isOpen;
        }
        if (!locked && this._ringing)
            this._syncRinging();
    }

    // ---------------------------------------------------------- clock card

    _buildClockCard(card) {
        const head = new St.BoxLayout({style_class: 'lsb-row'});
        const time = new St.BoxLayout({orientation: VERTICAL, x_expand: true});
        this._clockTime = makeLabel('', 'lsb-clock-time');
        this._clockDate = makeLabel('', 'lsb-clock-date');
        time.add_child(this._clockTime);
        time.add_child(this._clockDate);
        head.add_child(time);

        // One bar per three seconds of the current minute.
        this._secondsArea = new St.DrawingArea({
            width: 132,
            height: 46,
            y_align: Clutter.ActorAlign.END,
        });
        this._secondsArea.connect('repaint', area => {
            const levels = Array.from({length: 20}, (_v, i) => 0.08 + 0.92 * ((i + 1) / 20) ** 1.6);
            drawBars(area, levels, Math.floor(this._seconds / 3) + 1);
        });
        head.add_child(this._secondsArea);
        card.add_child(head);

        // Ringing banner
        this._ringBanner = new St.BoxLayout({
            style_class: 'lsb-ring',
            orientation: VERTICAL,
            visible: false,
        });
        this._ringTitle = makeLabel('', 'lsb-ring-title');
        this._ringBanner.add_child(this._ringTitle);
        const ringActions = new St.BoxLayout({style_class: 'lsb-row'});
        ringActions.add_child(makeTextButton(`Snooze ${SNOOZE_MINUTES} min`, 'lsb-btn',
            () => this._snooze()));
        ringActions.add_child(makeTextButton('Stop', 'lsb-btn lsb-btn-danger',
            () => this._stopRinging()));
        this._ringBanner.add_child(ringActions);
        card.add_child(this._ringBanner);

        // Timer and alarms
        this._clockBody = new St.BoxLayout({style_class: 'lsb-stack', orientation: VERTICAL});

        this._clockBody.add_child(makeLabel('TIMER', 'lsb-section'));
        const timerRow = new St.BoxLayout({style_class: 'lsb-row'});
        this._timerLabel = makeLabel('', 'lsb-timer-readout', {x_expand: true});
        timerRow.add_child(this._timerLabel);
        this._timerToggle = makeTextButton('Start', 'lsb-btn lsb-btn-primary',
            () => this._toggleTimer());
        timerRow.add_child(this._timerToggle);
        timerRow.add_child(makeTextButton('Reset', 'lsb-btn', () => this._resetTimer()));
        this._clockBody.add_child(timerRow);

        const presets = new St.BoxLayout({style_class: 'lsb-row'});
        this._presetButtons = TIMER_PRESETS.map(minutes => {
            const chip = makeTextButton(`${minutes}m`, 'lsb-chip',
                () => this._setTimerDuration(minutes * 60));
            presets.add_child(chip);
            return [minutes * 60, chip];
        });
        presets.add_child(new St.Widget({x_expand: true}));
        presets.add_child(makeTextButton('−1m', 'lsb-chip', () => this._adjustTimer(-60)));
        presets.add_child(makeTextButton('+1m', 'lsb-chip', () => this._adjustTimer(60)));
        this._clockBody.add_child(presets);

        this._clockBody.add_child(makeLabel('ALARMS', 'lsb-section'));
        const addRow = new St.BoxLayout({style_class: 'lsb-row'});
        this._alarmTimeEntry = this._makeEntry('clock', '07:30', 5, () => this._addAlarm());
        this._alarmTimeEntry.set({x_expand: false, width: 76});
        this._alarmLabelEntry = this._makeEntry('clock', 'Label (optional)',
            LIMITS.alarmLabel, () => this._addAlarm());
        addRow.add_child(this._alarmTimeEntry);
        addRow.add_child(this._alarmLabelEntry);
        addRow.add_child(makeIconButton('list-add-symbolic', 'lsb-icon-btn lsb-accent',
            'Add alarm', () => this._addAlarm()));
        this._clockBody.add_child(addRow);

        this._alarmList = new St.BoxLayout({style_class: 'lsb-list', orientation: VERTICAL});
        const alarmScroll = makeScroll(this._alarmList);
        alarmScroll.set_style('max-height: 170px;');
        this._clockBody.add_child(alarmScroll);

        const footer = new St.BoxLayout({style_class: 'lsb-row'});
        footer.add_child(makeIcon('audio-speakers-symbolic', 'lsb-icon lsb-dimmed'));
        this._soundName = makeLabel('', 'lsb-muted', {x_expand: true});
        footer.add_child(this._soundName);
        footer.add_child(makeTextButton('Sound', 'lsb-link', () => this._openSoundPicker()));
        footer.add_child(makeIconButton('emblem-system-symbolic', 'lsb-icon-btn',
            'Settings', () => {
                this._settingsScroll.visible = !this._settingsScroll.visible;
            }));
        this._clockBody.add_child(footer);

        // Settings: which screen edge each card opens from.
        this._settingsBox = new St.BoxLayout({
            style_class: 'lsb-list lsb-scroll-body',
            orientation: VERTICAL,
        });
        const makeChoice = (title, options, onPick) => {
            const row = new St.BoxLayout({style_class: 'lsb-row'});
            row.add_child(makeLabel(title, 'lsb-text', {x_expand: true}));
            const buttons = options.map(([value, text]) => {
                const chip = makeTextButton(text, 'lsb-chip', () => onPick(value));
                row.add_child(chip);
                return [value, chip];
            });
            this._settingsBox.add_child(row);
            return buttons;
        };
        const moveCards = (ids, side) => {
            for (const id of ids)
                this._state.settings.sides[id] = side;
            this._save();
            this._syncSettings();
            // Cards that just changed edge are closed so they reopen in place.
            for (const id of ids)
                this._closeCard(id, true);
            this._relayout();
        };

        this._settingsBox.add_child(makeLabel('CARD POSITIONS', 'lsb-section'));
        this._sideChoices = new Map();
        this._sideChoices.set('all', makeChoice('All cards', SIDES,
            side => moveCards(CARDS.map(([id]) => id), side)));
        for (const [id] of CARDS) {
            this._sideChoices.set(id, makeChoice(CARD_NAMES[id], SIDES,
                side => moveCards([id], side)));
        }
        this._settingsBox.add_child(makeLabel('CARD BACKGROUND', 'lsb-section'));
        this._glassChoices = makeChoice('See-through level',
            GLASS.map(([value, text]) => [value, text]), value => {
                this._state.settings.glass = value;
                this._save();
                this._syncSettings();
                this._syncGlass();
            });

        this._settingsBox.add_child(makeLabel('JOURNAL FOLDER', 'lsb-section'));
        const folderRow = new St.BoxLayout({style_class: 'lsb-row'});
        this._journalDirEntry = this._makeEntry('clock', '~/Documents/Journal',
            LIMITS.path, () => this._setJournalFolder());
        folderRow.add_child(this._journalDirEntry);
        folderRow.add_child(makeTextButton('Set', 'lsb-btn lsb-btn-primary',
            () => this._setJournalFolder()));
        this._settingsBox.add_child(folderRow);
        this._journalDirStatus = makeWrappingLabel('', 'lsb-muted');
        this._settingsBox.add_child(this._journalDirStatus);

        this._settingsBox.add_child(makeLabel('EDGE MARKERS', 'lsb-section'));
        this._hintChoices = makeChoice('Show the violet strips',
            [[true, 'On'], [false, 'Off']], value => {
                this._state.settings.hints = value;
                this._save();
                this._syncSettings();
                this._relayout();
            });
        this._settingsBox.add_child(makeLabel('FULLSCREEN APPS', 'lsb-section'));
        this._fullscreenChoices = makeChoice('Open over fullscreen apps',
            [[true, 'On'], [false, 'Off']], value => {
                this._state.settings.fullscreen = value;
                this._save();
                this._syncSettings();
                this._syncSession();
            });
        this._settingsScroll = makeScroll(this._settingsBox);
        this._settingsScroll.set_style('max-height: 320px;');
        this._settingsScroll.hide();
        this._clockBody.add_child(this._settingsScroll);
        card.add_child(this._clockBody);

        // Sound picker (replaces the body while open)
        this._picker = new St.BoxLayout({
            style_class: 'lsb-stack',
            orientation: VERTICAL,
            visible: false,
        });
        const pickerHead = new St.BoxLayout({style_class: 'lsb-row'});
        pickerHead.add_child(makeIconButton('go-previous-symbolic', 'lsb-icon-btn',
            'Back', () => this._closeSoundPicker()));
        pickerHead.add_child(makeLabel('Choose an alarm sound', 'lsb-text', {x_expand: true}));
        this._picker.add_child(pickerHead);
        this._pickerList = new St.BoxLayout({
            style_class: 'lsb-list lsb-scroll-body',
            orientation: VERTICAL,
        });
        const pickerScroll = makeScroll(this._pickerList);
        pickerScroll.set_style('max-height: 360px;');
        this._picker.add_child(pickerScroll);
        card.add_child(this._picker);
    }

    _syncSettings() {
        const sides = this._state.settings.sides;
        const shared = CARDS.every(([id]) => sides[id] === sides[CARDS[0][0]])
            ? sides[CARDS[0][0]] : null;
        for (const [key, chips] of this._sideChoices) {
            const current = key === 'all' ? shared : sides[key];
            for (const [value, chip] of chips)
                setClass(chip, 'active', value === current);
        }
        for (const [value, chip] of this._hintChoices)
            setClass(chip, 'active', this._state.settings.hints === value);
        for (const [value, chip] of this._fullscreenChoices)
            setClass(chip, 'active', this._state.settings.fullscreen === value);
        for (const [value, chip] of this._glassChoices)
            setClass(chip, 'active', this._state.settings.glass === value);
        this._journalDirStatus.text = `Entries are saved in ${this._journal.filePath}`;
    }

    _glassAlpha() {
        return GLASS.find(([value]) => value === this._state.settings.glass)?.[2] ?? 0.12;
    }

    _syncGlass() {
        for (const {id, card} of this._cards.values()) {
            if (id === 'journal')
                continue;
            for (const [value] of GLASS)
                setClass(card, `lsb-bg-${value}`, value === this._state.settings.glass);
        }
        this._journalFrame.queue_repaint();
    }

    // --------------------------------------------------------------- timer

    _timerRemaining() {
        const timer = this._state.timer;
        if (timer.endsAt)
            return Math.max(0, Math.ceil((timer.endsAt - Date.now()) / 1000));
        return timer.remaining;
    }

    _setTimerDuration(seconds) {
        const timer = this._state.timer;
        timer.duration = Math.min(TIMER_MAX, Math.max(TIMER_MIN, seconds));
        timer.remaining = timer.duration;
        timer.endsAt = 0;
        this._save();
        this._syncTimer();
    }

    _adjustTimer(delta) {
        const timer = this._state.timer;
        if (timer.endsAt) {
            const remaining = Math.min(TIMER_MAX, Math.max(1, this._timerRemaining() + delta));
            timer.endsAt = Date.now() + remaining * 1000;
        } else {
            const target = Math.min(TIMER_MAX, Math.max(TIMER_MIN, timer.remaining + delta));
            timer.remaining = target;
            timer.duration = target;
        }
        this._save();
        this._syncTimer();
    }

    _toggleTimer() {
        const timer = this._state.timer;
        if (timer.endsAt) {
            timer.remaining = Math.max(1, this._timerRemaining());
            timer.endsAt = 0;
        } else {
            timer.endsAt = Date.now() + timer.remaining * 1000;
        }
        this._save();
        this._syncTimer();
    }

    _resetTimer() {
        const timer = this._state.timer;
        timer.endsAt = 0;
        timer.remaining = timer.duration;
        this._save();
        this._syncTimer();
    }

    _syncTimer() {
        const timer = this._state.timer;
        const running = timer.endsAt > 0;
        this._timerLabel.text = formatDuration(this._timerRemaining());
        setClass(this._timerLabel, 'running', running);
        this._timerToggle.label = running ? 'Pause'
            : timer.remaining < timer.duration ? 'Resume' : 'Start';
        for (const [seconds, chip] of this._presetButtons)
            setClass(chip, 'active', !running && timer.duration === seconds);
    }

    // -------------------------------------------------------------- alarms

    _addAlarm() {
        const time = parseClockTime(this._alarmTimeEntry.get_text());
        if (!time || this._state.alarms.length >= LIMITS.alarms) {
            this._alarmTimeEntry.add_style_class_name('lsb-entry-error');
            return;
        }
        this._state.alarms.push({
            id: newId(),
            hour: time.hour,
            minute: time.minute,
            label: cleanString(this._alarmLabelEntry.get_text(), LIMITS.alarmLabel),
            repeat: false,
            enabled: true,
            lastFired: '',
        });
        this._state.alarms.sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute));
        this._alarmTimeEntry.set_text('');
        this._alarmLabelEntry.set_text('');
        this._save();
        this._syncAlarms();
    }

    _syncAlarms() {
        this._alarmList.destroy_all_children();
        if (this._state.alarms.length === 0) {
            this._alarmList.add_child(makeLabel(
                'No alarms. Type a time like 07:30 and press Enter.', 'lsb-muted'));
        }
        for (const alarm of this._state.alarms) {
            const row = new St.BoxLayout({style_class: 'lsb-inset lsb-row'});
            setDim(row, !alarm.enabled);

            const text = new St.BoxLayout({orientation: VERTICAL, x_expand: true});
            text.add_child(makeLabel(`${pad2(alarm.hour)}:${pad2(alarm.minute)}`,
                'lsb-alarm-time'));
            text.add_child(makeLabel(alarm.label || 'Alarm', 'lsb-muted'));
            row.add_child(text);

            const repeat = makeTextButton(alarm.repeat ? 'Daily' : 'Once', 'lsb-chip', () => {
                alarm.repeat = !alarm.repeat;
                this._save();
                this._syncAlarms();
            });
            setClass(repeat, 'active', alarm.repeat);
            row.add_child(repeat);

            const toggle = makeTextButton(alarm.enabled ? 'On' : 'Off', 'lsb-chip', () => {
                alarm.enabled = !alarm.enabled;
                alarm.lastFired = '';
                this._save();
                this._syncAlarms();
            });
            setClass(toggle, 'active', alarm.enabled);
            row.add_child(toggle);

            row.add_child(makeIconButton('user-trash-symbolic', 'lsb-icon-btn',
                'Delete alarm', () => {
                    this._state.alarms = this._state.alarms.filter(a => a.id !== alarm.id);
                    this._save();
                    this._syncAlarms();
                }));
            this._alarmList.add_child(row);
        }
    }

    _checkAlarms() {
        const now = GLib.DateTime.new_now_local();
        const stamp = now.format('%Y-%m-%d %H:%M');
        let changed = false;
        for (const alarm of this._state.alarms) {
            if (!alarm.enabled || alarm.hour !== now.get_hour() ||
                alarm.minute !== now.get_minute() || alarm.lastFired === stamp)
                continue;
            alarm.lastFired = stamp;
            if (!alarm.repeat)
                alarm.enabled = false;
            changed = true;
            this._ring(alarm.label || 'Alarm',
                `It is ${pad2(alarm.hour)}:${pad2(alarm.minute)}.`);
        }

        const snooze = this._state.snooze;
        if (snooze && Date.now() >= snooze.at) {
            this._state.snooze = null;
            changed = true;
            // A snooze that came due while logged out is dropped, not rung late.
            if (Date.now() - snooze.at < 10 * 60 * 1000)
                this._ring(snooze.title, 'Snoozed alarm.');
        }

        const timer = this._state.timer;
        if (timer.endsAt && Date.now() >= timer.endsAt) {
            const late = Date.now() - timer.endsAt;
            timer.endsAt = 0;
            timer.remaining = timer.duration;
            changed = true;
            if (late < 10 * 60 * 1000)
                this._ring('Timer finished', `${formatDuration(timer.duration)} is up.`);
            else
                Main.notify('Timer finished', 'It ended while you were away.');
        }

        if (changed) {
            this._save();
            this._syncAlarms();
            this._syncTimer();
        }
    }

    _alarmSoundPath() {
        const chosen = this._state.settings.sound;
        if (isAudioFile(chosen))
            return chosen;
        return builtinSounds()[0]?.path ?? '';
    }

    _ring(title, body) {
        this._ringing = {title: cleanString(title, 80, 'Alarm'), since: Date.now()};
        this._sound.play(this._alarmSoundPath(), true);
        try {
            Main.notify(this._ringing.title, body);
        } catch (e) {
            logWarn('could not show notification', e);
        }
        this._syncRinging();
    }

    _stopRinging() {
        if (!this._ringing)
            return;
        this._ringing = null;
        this._sound.stop();
        this._syncRinging();
        this._cards.get('clock').reveal.poke();
    }

    _snooze() {
        if (!this._ringing)
            return;
        this._state.snooze = {
            at: Date.now() + SNOOZE_MINUTES * 60 * 1000,
            title: this._ringing.title,
        };
        this._save();
        this._stopRinging();
    }

    _syncRinging() {
        const ringing = !!this._ringing;
        this._ringBanner.visible = ringing;
        if (ringing) {
            this._ringTitle.text = this._ringing.title;
            if (!Main.sessionMode.isLocked)
                this._cards.get('clock').reveal.open();
        }
    }

    // -------------------------------------------------------- sound picker

    _syncSound() {
        this._soundName.text = soundDisplayName(this._alarmSoundPath());
    }

    _openSoundPicker() {
        this._pickerOpen = true;
        this._clockBody.hide();
        this._picker.show();
        this._renderSoundPicker();

        this._scanCancellable?.cancel();
        const cancellable = new Gio.Cancellable();
        this._scanCancellable = cancellable;
        const musicDir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_MUSIC);
        if (!musicDir)
            return;
        scanAudioFiles(Gio.File.new_for_path(musicDir), cancellable, files => {
            if (this._destroyed || cancellable.is_cancelled())
                return;
            this._musicFiles = files.sort((a, b) => a.name.localeCompare(b.name));
            if (this._pickerOpen)
                this._renderSoundPicker();
        });
    }

    _closeSoundPicker() {
        if (!this._pickerOpen)
            return;
        this._pickerOpen = false;
        this._scanCancellable?.cancel();
        this._scanCancellable = null;
        if (!this._ringing)
            this._sound.stop();
        this._picker.hide();
        this._clockBody.show();
    }

    _renderSoundPicker() {
        const current = this._alarmSoundPath();
        this._pickerList.destroy_all_children();

        const addGroup = (title, sounds, emptyText) => {
            this._pickerList.add_child(makeLabel(title, 'lsb-section'));
            if (sounds.length === 0)
                this._pickerList.add_child(makeWrappingLabel(emptyText, 'lsb-muted'));
            for (const sound of sounds) {
                const row = new St.BoxLayout({style_class: 'lsb-inset lsb-row'});
                setClass(row, 'selected', sound.path === current);
                row.add_child(makeIconButton('media-playback-start-symbolic',
                    'lsb-icon-btn', `Preview ${sound.name}`, () => {
                        if (!this._ringing)
                            this._sound.play(sound.path, false);
                    }));
                row.add_child(makeLabel(sound.name, 'lsb-text', {x_expand: true}));
                row.add_child(makeTextButton(
                    sound.path === current ? 'Selected' : 'Use', 'lsb-link', () => {
                        this._state.settings.sound = sound.path;
                        this._save();
                        this._syncSound();
                        this._renderSoundPicker();
                    }));
                this._pickerList.add_child(row);
            }
        };

        addGroup('BUILT-IN TONES', builtinSounds(), 'No system tones were found.');
        addGroup('FROM YOUR MUSIC FOLDER', this._musicFiles,
            'Put audio files (mp3, ogg, flac, wav) in your Music folder to use them as an alarm.');
    }

    // ----------------------------------------------------------- todo card

    _buildTodoCard(card) {
        const header = this._makeHeader(card, 'checkbox-checked-symbolic', 'Today');
        this._undoButton = makeTextButton('Undo', 'lsb-link', () => this._undoTodo());
        this._undoButton.hide();
        header.add_child(this._undoButton);
        this._todoCount = makeLabel('', 'lsb-count');
        header.add_child(this._todoCount);
        header.add_child(makeIconButton('list-add-symbolic', 'lsb-icon-btn lsb-plus',
            'Add task', () => {
                this._todoAddRow.show();
                this._todoEntry.grab_key_focus();
            }));

        this._todoAddRow = new St.BoxLayout({style_class: 'lsb-row', visible: false});
        this._todoEntry = this._makeEntry('todo', 'New task, then Enter',
            LIMITS.todoText, () => this._addTodo());
        this._todoAddRow.add_child(this._todoEntry);
        card.add_child(this._todoAddRow);

        this._todoList = new St.BoxLayout({
            style_class: 'lsb-todo-list lsb-scroll-body',
            orientation: VERTICAL,
        });
        const scroll = makeScroll(this._todoList);
        scroll.set_style('max-height: 300px;');
        card.add_child(scroll);
    }

    _addTodo() {
        const text = cleanString(this._todoEntry.get_text(), LIMITS.todoText);
        if (!text || this._state.todos.length >= LIMITS.todos) {
            this._todoEntry.add_style_class_name('lsb-entry-error');
            return;
        }
        this._state.todos.push({id: newId(), text});
        this._todoEntry.set_text('');
        this._save();
        this._syncTodos();
    }

    _completeTodo(id) {
        const index = this._state.todos.findIndex(t => t.id === id);
        if (index < 0)
            return;
        const [task] = this._state.todos.splice(index, 1);
        this._undo = {task, index, expires: Date.now() + UNDO_SECONDS * 1000};
        this._save();
        this._syncTodos();
    }

    _undoTodo() {
        if (!this._undo)
            return;
        const {task, index} = this._undo;
        this._undo = null;
        if (this._state.todos.length < LIMITS.todos)
            this._state.todos.splice(Math.min(index, this._state.todos.length), 0, task);
        this._save();
        this._syncTodos();
    }

    _syncTodos() {
        const todos = this._state.todos;
        this._todoList.destroy_all_children();

        if (todos.length === 0) {
            this._todoList.add_child(makeLabel(
                'All clear. Press + to add a task.', 'lsb-muted'));
        }

        for (const task of todos) {
            const row = new St.BoxLayout({style_class: 'lsb-todo'});
            const check = new St.Button({
                style_class: 'lsb-check',
                can_focus: true,
                accessible_name: `Complete: ${task.text}`,
                y_align: Clutter.ActorAlign.START,
                child: makeIcon('object-select-symbolic', 'lsb-check-icon'),
            });
            check.connect('clicked', () => {
                check.add_style_class_name('done');
                check.reactive = false;
                row.ease({
                    opacity: 0,
                    duration: 220,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onStopped: () => {
                        if (!this._destroyed)
                            this._completeTodo(task.id);
                    },
                });
            });
            row.add_child(check);
            row.add_child(makeWrappingLabel(task.text, 'lsb-todo-text'));
            this._todoList.add_child(row);
        }

        this._todoCount.text = todos.length ? String(todos.length) : '';
        this._undoButton.visible = !!this._undo;
    }

    // ------------------------------------------------------------ dev card

    _buildDevCard(card) {
        const header = new St.BoxLayout({style_class: 'lsb-header'});
        header.add_child(makeLabel('</>', 'lsb-code-mark'));
        header.add_child(makeLabel('Dev Quick Launch', 'lsb-title', {x_expand: true}));
        this._editToolsButton = makeIconButton('document-edit-symbolic', 'lsb-icon-btn',
            'Remove tools', () => {
                this._editTools = !this._editTools;
                this._syncTools();
            });
        header.add_child(this._editToolsButton);
        header.add_child(makeIconButton('list-add-symbolic', 'lsb-icon-btn lsb-plus',
            'Add a tool', () => {
                this._toolAdd.visible = !this._toolAdd.visible;
                if (this._toolAdd.visible) {
                    this._renderAppResults();
                    this._toolSearch.grab_key_focus();
                }
            }));
        card.add_child(header);

        this._toolGrid = new St.BoxLayout({
            style_class: 'lsb-tool-grid',
            orientation: VERTICAL,
        });
        const scroll = makeScroll(this._toolGrid);
        scroll.set_style('max-height: 250px;');
        card.add_child(scroll);

        this._toolHint = makeLabel('Click a tile to remove it.', 'lsb-muted', {visible: false});
        card.add_child(this._toolHint);

        // Add panel: pick an installed app, or add a web link.
        this._toolAdd = new St.BoxLayout({
            style_class: 'lsb-stack',
            orientation: VERTICAL,
            visible: false,
        });
        this._toolAdd.add_child(makeLabel('ADD AN INSTALLED APP', 'lsb-section'));
        this._toolSearch = this._makeEntry('dev', 'Search apps, e.g. code', 60, () => {
            const first = this._appResults.get_first_child();
            if (first instanceof St.Button)
                first.emit('clicked', 0);
        });
        this._toolSearch.clutter_text.connect('text-changed', () => this._renderAppResults());
        this._toolAdd.add_child(this._toolSearch);
        this._appResults = new St.BoxLayout({style_class: 'lsb-list', orientation: VERTICAL});
        this._toolAdd.add_child(this._appResults);

        this._toolAdd.add_child(makeLabel('OR ADD A LINK', 'lsb-section'));
        this._linkNameEntry = this._makeEntry('dev', 'Name', LIMITS.linkName,
            () => this._addLink());
        this._linkUrlEntry = this._makeEntry('dev', 'https://example.com', LIMITS.linkUrl,
            () => this._addLink());
        this._toolAdd.add_child(this._linkNameEntry);
        const linkRow = new St.BoxLayout({style_class: 'lsb-row'});
        linkRow.add_child(this._linkUrlEntry);
        linkRow.add_child(makeTextButton('Add', 'lsb-btn lsb-btn-primary',
            () => this._addLink()));
        this._toolAdd.add_child(linkRow);
        card.add_child(this._toolAdd);
    }

    _renderAppResults() {
        this._appResults.destroy_all_children();
        const query = cleanString(this._toolSearch.get_text(), 60).toLowerCase();
        if (!query) {
            this._appResults.add_child(makeLabel(
                'Type to search the apps installed on this computer.', 'lsb-muted'));
            return;
        }
        const taken = new Set(this._state.tools.map(t => t.appId));
        const matches = Shell.AppSystem.get_default().get_installed()
            .filter(info => info.should_show() && !taken.has(info.get_id()) &&
                /^[\w.-]+\.desktop$/.test(info.get_id() ?? '') &&
                (info.get_name() ?? '').toLowerCase().includes(query))
            .sort((a, b) => a.get_name().localeCompare(b.get_name()))
            .slice(0, 5);
        if (matches.length === 0) {
            this._appResults.add_child(makeLabel('No matching app.', 'lsb-muted'));
            return;
        }
        for (const info of matches) {
            const content = new St.BoxLayout({style_class: 'lsb-row', x_expand: true});
            const gicon = info.get_icon();
            content.add_child(gicon
                ? new St.Icon({gicon, style_class: 'lsb-result-icon'})
                : makeIcon('application-x-executable-symbolic', 'lsb-result-icon'));
            content.add_child(makeLabel(info.get_name(), 'lsb-text', {x_expand: true}));
            content.add_child(makeIcon('list-add-symbolic', 'lsb-icon lsb-dimmed'));
            const button = new St.Button({
                style_class: 'lsb-result',
                can_focus: true,
                x_expand: true,
                accessible_name: `Add ${info.get_name()}`,
                child: content,
            });
            button.connect('clicked', () => this._addApp(info.get_id()));
            this._appResults.add_child(button);
        }
    }

    _addApp(appId) {
        if (this._state.tools.length >= LIMITS.tools || !lookupApp(appId))
            return;
        this._state.tools.push({id: newId(), type: 'app', appId});
        this._toolSearch.set_text('');
        this._save();
        this._syncTools();
    }

    _addLink() {
        const url = normalizeUrl(this._linkUrlEntry.get_text());
        const name = cleanString(this._linkNameEntry.get_text(), LIMITS.linkName) ||
            (url ? urlHost(url) : '');
        if (!url || this._state.tools.length >= LIMITS.tools) {
            this._linkUrlEntry.add_style_class_name('lsb-entry-error');
            return;
        }
        this._state.tools.push({
            id: newId(),
            type: 'link',
            name: name.slice(0, LIMITS.linkName),
            url,
        });
        this._linkNameEntry.set_text('');
        this._linkUrlEntry.set_text('');
        this._save();
        this._syncTools();
    }

    _removeTool(id) {
        this._state.tools = this._state.tools.filter(t => t.id !== id);
        this._save();
        this._syncTools();
    }

    _openUrl(url) {
        const safe = normalizeUrl(url);
        if (!safe)
            return;
        try {
            Gio.AppInfo.launch_default_for_uri(safe,
                global.create_app_launch_context(0, -1));
        } catch (e) {
            logWarn('could not open link', e);
            Main.notify('Could not open link', safe);
        }
        this._closeAll();
    }

    _launchTool(tool) {
        if (tool.type === 'link') {
            this._openUrl(tool.url);
            return;
        }
        const app = lookupApp(tool.appId);
        if (!app) {
            Main.notify('App not found', 'It may have been uninstalled. Remove the tile to tidy up.');
            return;
        }
        try {
            app.activate();
        } catch (e) {
            logWarn('could not launch app', e);
        }
        this._closeAll();
    }

    _syncTools() {
        const tools = this._state.tools;
        this._toolGrid.destroy_all_children();
        setClass(this._editToolsButton, 'active', this._editTools);
        this._toolHint.visible = this._editTools && tools.length > 0;

        if (tools.length === 0) {
            this._toolGrid.add_child(makeLabel(
                'No tools yet. Press + to add apps or links.', 'lsb-muted'));
        }
        for (let i = 0; i < tools.length; i += UI.toolColumns) {
            const row = new St.BoxLayout({style_class: 'lsb-tool-row'});
            tools.slice(i, i + UI.toolColumns).forEach((tool, offset) =>
                row.add_child(this._makeToolTile(tool, i + offset)));
            this._toolGrid.add_child(row);
        }
    }

    _makeToolTile(tool, index) {
        const app = tool.type === 'app' ? lookupApp(tool.appId) : null;
        const name = tool.type === 'link' ? tool.name
            : app?.get_name() ?? tool.appId.replace(/\.desktop$/, '');

        const content = new St.BoxLayout({style_class: 'lsb-tile-box', orientation: VERTICAL});
        let picture;
        if (this._editTools) {
            picture = makeIcon('user-trash-symbolic', 'lsb-tile-icon lsb-danger');
        } else if (app) {
            picture = new St.Icon({gicon: app.get_icon(), style_class: 'lsb-tile-icon'});
        } else if (tool.type === 'link') {
            picture = makeLabel(name.charAt(0).toUpperCase(), 'lsb-avatar');
            picture.set_style(
                `background-color: ${AVATAR_COLORS[index % AVATAR_COLORS.length]};`);
        } else {
            picture = makeIcon('application-x-executable-symbolic', 'lsb-tile-icon lsb-dimmed');
        }
        picture.x_align = Clutter.ActorAlign.CENTER;
        content.add_child(picture);
        content.add_child(makeLabel(name, 'lsb-tile-name', {x_align: Clutter.ActorAlign.CENTER}));

        const tile = new St.Button({
            style_class: 'lsb-tile',
            can_focus: true,
            width: UI.tileWidth,
            accessible_name: this._editTools ? `Remove ${name}` : name,
            child: content,
        });
        setClass(tile, 'removing', this._editTools);
        tile.connect('clicked', () => {
            if (this._editTools)
                this._removeTool(tool.id);
            else
                this._launchTool(tool);
        });
        return tile;
    }

    // --------------------------------------------------------- system card

    _buildSystemCard(card) {
        this._makeHeader(card, 'computer-symbolic', 'System');
        const row = new St.BoxLayout({style_class: 'lsb-meters'});
        this._meters = {};
        for (const [key, caption] of [['cpu', 'CPU'], ['ram', 'RAM'], ['disk', 'Disk']]) {
            const column = new St.BoxLayout({
                style_class: 'lsb-meter',
                orientation: VERTICAL,
                x_expand: true,
            });
            const dial = new St.Widget({
                layout_manager: new Clutter.BinLayout(),
                x_align: Clutter.ActorAlign.CENTER,
            });
            const ring = new St.DrawingArea({width: 70, height: 70});
            ring.connect('repaint', area => drawRing(area, this._system[key]));
            dial.add_child(ring);
            const value = makeLabel('0%', 'lsb-meter-value', {
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            dial.add_child(value);
            column.add_child(dial);
            const detail = makeLabel(caption, 'lsb-meter-detail',
                {x_align: Clutter.ActorAlign.CENTER});
            column.add_child(detail);
            row.add_child(column);
            this._meters[key] = {ring, value, detail};
        }
        card.add_child(row);
    }

    _setMeter(key, fraction, detail) {
        const meter = this._meters[key];
        this._system[key] = Math.min(1, Math.max(0, fraction));
        meter.value.text = `${Math.round(this._system[key] * 100)}%`;
        if (detail)
            meter.detail.text = detail;
        meter.ring.queue_repaint();
    }

    // /proc is an in-memory filesystem, so these reads never touch the disk.
    _readProc(path) {
        try {
            const [, bytes] = GLib.file_get_contents(path);
            return new TextDecoder().decode(bytes);
        } catch {
            return '';
        }
    }

    _sampleSystem() {
        const cpuLine = this._readProc('/proc/stat').split('\n')[0] ?? '';
        const fields = cpuLine.trim().split(/\s+/).slice(1).map(Number);
        if (fields.length >= 5 && fields.every(Number.isFinite)) {
            const total = fields.slice(0, 8).reduce((a, b) => a + b, 0);
            const idle = fields[3] + fields[4];
            const previous = this._cpuSample;
            this._cpuSample = {total, idle};
            if (previous && total > previous.total) {
                const busy = 1 - (idle - previous.idle) / (total - previous.total);
                this._setMeter('cpu', busy, 'CPU');
            }
        }

        const meminfo = this._readProc('/proc/meminfo');
        const kib = name => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(meminfo)?.[1]);
        const memTotal = kib('MemTotal');
        const memAvailable = kib('MemAvailable');
        if (memTotal > 0 && Number.isFinite(memAvailable)) {
            const used = memTotal - memAvailable;
            this._setMeter('ram', used / memTotal,
                `${formatGib(used * 1024)} / ${formatGib(memTotal * 1024)}`);
        }

        // Disk usage changes slowly: refresh it every ten samples.
        if (this._diskAge-- > 0)
            return;
        this._diskAge = 10;
        Gio.File.new_for_path(GLib.get_home_dir()).query_filesystem_info_async(
            'filesystem::size,filesystem::free', GLib.PRIORITY_LOW, this._diskCancellable,
            (file, result) => {
                try {
                    const info = file.query_filesystem_info_finish(result);
                    const size = info.get_attribute_uint64('filesystem::size');
                    const free = info.get_attribute_uint64('filesystem::free');
                    if (this._destroyed || !(size > 0))
                        return;
                    this._setMeter('disk', (size - free) / size,
                        `${formatGib(size - free)} / ${formatGib(size)}`);
                } catch {
                    // unreadable filesystem: leave the last value
                }
            });
    }

    // ---------------------------------------------------------- music card

    _buildMusicCard(card) {
        const header = this._makeHeader(card, 'audio-x-generic-symbolic', 'Now Playing');
        this._trackSource = makeLabel('', 'lsb-source');
        header.add_child(this._trackSource);

        this._playerChips = new St.BoxLayout({style_class: 'lsb-row', visible: false});
        card.add_child(this._playerChips);

        this._nowPlaying = new St.BoxLayout({style_class: 'lsb-stack', orientation: VERTICAL});

        const track = new St.BoxLayout({style_class: 'lsb-row'});
        this._art = new St.Icon({style_class: 'lsb-art'});
        track.add_child(this._art);
        const names = new St.BoxLayout({
            orientation: VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._trackTitle = makeLabel('', 'lsb-track-title');
        this._trackArtist = makeLabel('', 'lsb-muted');
        names.add_child(this._trackTitle);
        names.add_child(this._trackArtist);
        const raise = new St.Button({
            style_class: 'lsb-track',
            can_focus: true,
            x_expand: true,
            accessible_name: 'Show player',
            child: names,
        });
        raise.connect('clicked', () => {
            const info = this._mpris.active;
            if (info) {
                this._mpris.raise(info.busName);
                this._closeAll();
            }
        });
        track.add_child(raise);
        this._nowPlaying.add_child(track);

        const controls = new St.BoxLayout({style_class: 'lsb-controls'});
        this._prevButton = makeIconButton('media-skip-backward-symbolic', 'lsb-icon-btn',
            'Previous', () => this._media('previous'));
        this._playButton = makeIconButton('media-playback-start-symbolic',
            'lsb-icon-btn lsb-play', 'Play or pause', () => this._media('playPause'));
        this._nextButton = makeIconButton('media-skip-forward-symbolic', 'lsb-icon-btn',
            'Next', () => this._media('next'));
        controls.add_child(this._prevButton);
        controls.add_child(this._playButton);
        controls.add_child(this._nextButton);
        // Decorative level bars; they move while something is playing.
        this._vizArea = new St.DrawingArea({
            height: 34,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._vizArea.connect('repaint',
            area => drawBars(area, this._vizLevels, this._vizLevels.length));
        controls.add_child(this._vizArea);
        this._nowPlaying.add_child(controls);

        this._progress = new St.Widget({
            style_class: 'lsb-progress',
            reactive: true,
            width: UI.trackWidth,
        });
        this._progressFill = new St.Widget({style_class: 'lsb-progress-fill', width: 0});
        this._progress.add_child(this._progressFill);
        this._progress.connect('button-release-event', (_a, event) => {
            const info = this._mpris.active;
            if (!info?.length)
                return Clutter.EVENT_PROPAGATE;
            const [x] = event.get_coords();
            const [left] = this._progress.get_transformed_position();
            const fraction = Math.min(1, Math.max(0, (x - left) / UI.trackWidth));
            this._mpris.seek(info, fraction * info.length);
            this._position = {
                busName: info.busName,
                value: fraction * info.length,
                at: GLib.get_monotonic_time(),
            };
            this._syncProgress();
            return Clutter.EVENT_STOP;
        });
        this._nowPlaying.add_child(this._progress);

        this._times = new St.BoxLayout({width: UI.trackWidth});
        this._timeNow = makeLabel('', 'lsb-time', {x_expand: true});
        this._timeTotal = makeLabel('', 'lsb-time');
        this._times.add_child(this._timeNow);
        this._times.add_child(this._timeTotal);
        this._nowPlaying.add_child(this._times);
        card.add_child(this._nowPlaying);

        this._musicEmpty = new St.BoxLayout({style_class: 'lsb-stack', orientation: VERTICAL});
        this._musicEmpty.add_child(makeWrappingLabel(
            'Nothing playing. Start a song in YouTube Music or Spotify and it shows up here.',
            'lsb-muted'));
        const launch = new St.BoxLayout({style_class: 'lsb-row'});
        launch.add_child(makeTextButton('YouTube Music', 'lsb-btn',
            () => this._openUrl('https://music.youtube.com')));
        launch.add_child(makeTextButton('Spotify', 'lsb-btn',
            () => this._openUrl('https://open.spotify.com')));
        this._musicEmpty.add_child(launch);
        card.add_child(this._musicEmpty);
    }

    _media(action) {
        const info = this._mpris.active;
        if (info)
            this._mpris[action](info.busName);
    }

    _setArt(info) {
        const url = info?.artUrl ?? '';
        if (this._lastArt === url)
            return;
        this._lastArt = url;
        let gicon = null;
        if (/^(file|https?):\/\//i.test(url)) {
            try {
                gicon = new Gio.FileIcon({file: Gio.File.new_for_uri(url)});
            } catch {
                gicon = null;
            }
        }
        if (gicon) {
            this._art.set({gicon, fallback_icon_name: 'audio-x-generic-symbolic'});
        } else {
            this._art.gicon = null;
            this._art.icon_name = 'audio-x-generic-symbolic';
        }
        setClass(this._art, 'placeholder', !gicon);
    }

    _syncMedia() {
        if (this._destroyed || !this._mpris)
            return;
        const players = this._mpris.players;
        const info = this._mpris.active;

        this._nowPlaying.visible = !!info;
        this._musicEmpty.visible = !info;
        this._trackSource.text = info ? info.source : '';

        this._playerChips.destroy_all_children();
        this._playerChips.visible = players.length > 1;
        if (players.length > 1) {
            for (const player of players.slice(0, 3)) {
                const chip = makeTextButton(player.source, 'lsb-chip',
                    () => this._mpris.prefer(player.busName));
                setClass(chip, 'active', player.busName === info.busName);
                this._playerChips.add_child(chip);
            }
        }

        if (info) {
            this._trackTitle.text = info.title || 'Unknown title';
            this._trackArtist.text = info.artist || 'Unknown artist';
            this._playButton.child.icon_name = info.playing
                ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
            this._prevButton.reactive = info.canPrevious;
            this._nextButton.reactive = info.canNext;
            setDim(this._prevButton, !info.canPrevious);
            setDim(this._nextButton, !info.canNext);
            if (this._position.busName !== info.busName)
                this._position = {busName: info.busName, value: 0, at: 0};
        }
        this._setArt(info);
        this._pollPosition();
        this._syncProgress();
        this._syncViz();
    }

    _pollPosition() {
        const info = this._mpris?.active;
        if (!info || !this._isOpen('music'))
            return;
        const busName = info.busName;
        this._mpris.queryPosition(busName, value => {
            if (this._destroyed)
                return;
            this._position = {busName, value, at: GLib.get_monotonic_time()};
            this._syncProgress();
        });
    }

    _syncProgress() {
        const info = this._mpris?.active;
        const hasLength = !!info?.length;
        this._progress.visible = hasLength;
        this._times.visible = hasLength;
        if (!hasLength)
            return;
        let position = this._position.busName === info.busName ? this._position.value : 0;
        if (info.playing && this._position.at)
            position += GLib.get_monotonic_time() - this._position.at;
        position = Math.min(info.length, Math.max(0, position));
        this._progressFill.width = Math.round(UI.trackWidth * position / info.length);
        this._timeNow.text = formatDuration(position / 1e6);
        this._timeTotal.text = formatDuration(info.length / 1e6);
    }

    // Runs the level-bar animation only while the card is open and playing.
    _syncViz() {
        const animate = !this._destroyed && this._isOpen('music') &&
            !!this._mpris?.active?.playing;
        if (animate && !this._vizId) {
            this._vizId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 130, () => {
                this._vizLevels = this._vizLevels.map((level, i) => {
                    const centre = 1 - Math.abs(i / (this._vizLevels.length - 1) - 0.4);
                    const target = 0.12 + Math.random() * 0.88 * centre;
                    return level + (target - level) * 0.55;
                });
                this._vizArea.queue_repaint();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!animate && this._vizId) {
            GLib.source_remove(this._vizId);
            this._vizId = 0;
            this._vizLevels = this._vizLevels.map(() => 0.08);
            this._vizArea.queue_repaint();
        }
    }

    // -------------------------------------------------------- journal card

    _buildJournalCard(card) {
        const stack = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true});

        this._journalFrame = new St.DrawingArea({x_expand: true, y_expand: true});
        this._journalFrame.connect('repaint',
            area => drawJournalFrame(area, this._glassAlpha()));
        stack.add_child(this._journalFrame);

        const content = new St.BoxLayout({
            style_class: 'lsb-j-content',
            orientation: VERTICAL,
            x_expand: true,
            y_expand: true,
        });
        const art = new St.DrawingArea({height: UI.artHeight, x_expand: true});
        art.connect('repaint', area => drawJournalArt(area));
        content.add_child(art);

        const body = new St.BoxLayout({style_class: 'lsb-j-body', orientation: VERTICAL});
        this._journalStatus = makeWrappingLabel('', 'lsb-j-status');
        this._journalStatus.hide();
        body.add_child(this._journalStatus);

        // Composer, used for both new entries and edits.
        this._journalComposer = new St.BoxLayout({
            style_class: 'lsb-j-entry',
            orientation: VERTICAL,
            visible: false,
        });
        this._journalEntry = this._makeEntry('journal', 'What did you get done?',
            LIMITS.journalText, null);
        this._journalEntry.add_style_class_name('lsb-j-input');
        const text = this._journalEntry.clutter_text;
        text.single_line_mode = false;
        text.line_wrap = true;
        text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        text.connect('key-press-event', (_a, event) => {
            const symbol = event.get_key_symbol();
            const enter = symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter;
            if (enter && !(event.get_state() & Clutter.ModifierType.SHIFT_MASK)) {
                this._saveJournalEntry();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._journalComposer.add_child(this._journalEntry);
        const composerActions = new St.BoxLayout({style_class: 'lsb-row'});
        composerActions.add_child(makeLabel('Enter saves · Shift+Enter new line',
            'lsb-j-hint', {x_expand: true}));
        composerActions.add_child(makeTextButton('Cancel', 'lsb-btn',
            () => this._closeComposer()));
        composerActions.add_child(makeTextButton('Save', 'lsb-btn lsb-btn-primary',
            () => this._saveJournalEntry()));
        this._journalComposer.add_child(composerActions);
        body.add_child(this._journalComposer);

        this._journalList = new St.BoxLayout({
            style_class: 'lsb-j-list',
            orientation: VERTICAL,
        });
        this._journalScroll = makeScroll(this._journalList);
        body.add_child(this._journalScroll);
        content.add_child(body);
        stack.add_child(content);

        const plus = new St.Button({
            style_class: 'lsb-j-plus',
            can_focus: true,
            accessible_name: 'New journal entry',
            child: makeIcon('list-add-symbolic', 'lsb-j-plus-icon'),
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
        });
        plus.connect('clicked', () => this._openComposer(null));
        stack.add_child(plus);
        card.add_child(stack);
    }

    _openComposer(entry) {
        if (this._journal.blocked)
            return;
        this._journalEditId = entry?.id ?? null;
        this._journalMenuId = null;
        this._journalConfirmId = null;
        this._syncJournal();
        this._journalEntry.set_text(entry?.text ?? '');
        this._journalComposer.show();
        this._journalEntry.grab_key_focus();
    }

    _closeComposer() {
        this._journalComposer.hide();
        this._journalEditId = null;
        this._journalEntry.set_text('');
        this._endTyping();
        this._cards.get('journal').reveal.poke();
        this._syncJournal();
    }

    // New entries are stamped with the current date and time.
    _saveJournalEntry() {
        const text = cleanText(this._journalEntry.get_text(), LIMITS.journalText);
        if (!text) {
            this._journalEntry.add_style_class_name('lsb-entry-error');
            return;
        }
        const entries = this._journal.entries;
        const existing = entries.find(e => e.id === this._journalEditId);
        if (existing)
            existing.text = text;
        else if (entries.length < LIMITS.journalEntries)
            entries.unshift({id: newId(), text, at: Date.now()});
        this._journal.save();
        this._closeComposer();
    }

    _deleteJournalEntry(id) {
        this._journal.entries = this._journal.entries.filter(e => e.id !== id);
        this._journalMenuId = null;
        this._journalConfirmId = null;
        this._journal.save();
        this._syncJournal();
    }

    _setJournalFolder() {
        const dir = resolveJournalDir(this._journalDirEntry.get_text());
        let usable = !!dir;
        if (usable) {
            try {
                usable = GLib.mkdir_with_parents(dir, 0o700) === 0 &&
                    GLib.file_test(dir, GLib.FileTest.IS_DIR);
            } catch {
                usable = false;
            }
        }
        if (!usable) {
            this._journalDirEntry.add_style_class_name('lsb-entry-error');
            this._journalDirStatus.text =
                'That folder cannot be used. Type a full path such as ~/Documents/Journal.';
            return;
        }
        // Entries written so far follow you to a folder that has no journal yet.
        const carried = this._journal.blocked ? [] : this._journal.entries;
        this._journal.setFolder(dir);
        if (!this._journal.existed && carried.length > 0) {
            this._journal.entries = carried;
            this._journal.save();
        }
        this._state.settings.journalDir = dir;
        this._save();
        this._syncSettings();
        this._syncJournal();
    }

    _journalStamp(at) {
        const when = GLib.DateTime.new_from_unix_local(Math.floor(at / 1000));
        if (!when)
            return '';
        const thisYear = when.get_year() === GLib.DateTime.new_now_local().get_year();
        return when.format(thisYear ? '%b %-d · %H:%M' : '%b %-d, %Y · %H:%M');
    }

    _syncJournal() {
        const journal = this._journal;
        this._journalList.destroy_all_children();
        this._journalStatus.text = journal.error;
        this._journalStatus.visible = !!journal.error;
        if (!this._journalDirEntry.get_text())
            this._journalDirEntry.set_text(this._state.settings.journalDir);

        if (journal.entries.length === 0 && !journal.error) {
            this._journalList.add_child(makeWrappingLabel(
                'No entries yet. Press + to write the first one.', 'lsb-j-empty'));
        }

        for (const entry of journal.entries.slice(0, LIMITS.journalShown)) {
            const row = new St.BoxLayout({style_class: 'lsb-j-entry', orientation: VERTICAL});
            setClass(row, 'editing', entry.id === this._journalEditId);

            const top = new St.BoxLayout({style_class: 'lsb-row'});
            top.add_child(makeWrappingLabel(entry.text, 'lsb-j-text'));
            const actions = new St.BoxLayout({
                style_class: 'lsb-j-actions',
                y_align: Clutter.ActorAlign.START,
            });
            if (this._journalMenuId !== entry.id) {
                // Three dots: reveal the edit and delete icons for this entry.
                const dots = makeTextButton('•••', 'lsb-j-dots', () => {
                    this._journalMenuId = entry.id;
                    this._journalConfirmId = null;
                    this._syncJournal();
                });
                dots.accessible_name = 'Entry options';
                actions.add_child(dots);
            } else if (this._journalConfirmId === entry.id) {
                actions.add_child(makeTextButton('Delete?', 'lsb-btn lsb-btn-danger',
                    () => this._deleteJournalEntry(entry.id)));
            } else {
                actions.add_child(makeIconButton('document-edit-symbolic', 'lsb-icon-btn',
                    'Edit entry', () => this._openComposer(entry)));
                actions.add_child(makeIconButton('user-trash-symbolic',
                    'lsb-icon-btn lsb-j-delete', 'Delete entry', () => {
                        this._journalConfirmId = entry.id;
                        this._syncJournal();
                    }));
            }
            top.add_child(actions);
            row.add_child(top);

            const foot = new St.BoxLayout({style_class: 'lsb-j-foot'});
            foot.add_child(new St.Widget({
                style_class: 'lsb-j-line',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            foot.add_child(makeLabel(this._journalStamp(entry.at), 'lsb-j-date'));
            row.add_child(foot);
            this._journalList.add_child(row);
        }
        this._fitJournalList();
    }

    // Shows at most three entries at once; the rest are reached by scrolling.
    _fitJournalList() {
        const visibleRows = 3;
        const spacing = 12; // matches .lsb-j-list
        const width = UI.journalWidth - 2 * 8 - 2 * 20 - 4; // paddings around the list
        const rows = this._journalList.get_children().slice(0, visibleRows);
        let height = spacing * Math.max(0, rows.length - 1);
        for (const row of rows)
            height += row.get_preferred_height(width)[1];
        if (!(height > 0))
            height = 300;
        this._journalScroll.set_style(`max-height: ${Math.ceil(height)}px;`);
    }

    // ---------------------------------------------------------------- tick

    _tick() {
        const now = GLib.DateTime.new_now_local();
        const clock = now.format('%H:%M');
        if (clock !== this._lastClock) {
            this._lastClock = clock;
            this._clockTime.text = clock;
            this._clockDate.text = now.format('%a, %b %-d, %Y');
        }
        this._seconds = now.get_second();

        this._checkAlarms();
        if (this._ringing && Date.now() - this._ringing.since > RING_MAX_SECONDS * 1000)
            this._stopRinging();

        if (this._undo && Date.now() > this._undo.expires) {
            this._undo = null;
            this._undoButton.hide();
        }

        if (this._isOpen('clock')) {
            this._secondsArea.queue_repaint();
            if (this._state.timer.endsAt)
                this._syncTimer();
        }
        if (this._isOpen('system'))
            this._sampleSystem();
        if (this._isOpen('music')) {
            if (this._mpris.active?.playing)
                this._pollPosition();
            this._syncProgress();
        }
    }

    destroy() {
        this._destroyed = true;
        if (this._tickId) {
            GLib.source_remove(this._tickId);
            this._tickId = 0;
        }
        if (this._vizId) {
            GLib.source_remove(this._vizId);
            this._vizId = 0;
        }
        Main.layoutManager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        global.display.disconnectObject(this);

        this._endTyping();
        this._scanCancellable?.cancel();
        this._scanCancellable = null;
        this._diskCancellable.cancel();
        this._sound.destroy();
        this._mpris.destroy();
        this._mpris = null;
        this._journal.destroy();
        this._store.destroy();

        for (const {root, trigger, reveal} of this._cards.values()) {
            reveal.destroy();
            for (const actor of [root, trigger]) {
                Main.layoutManager.removeChrome(actor);
                actor.destroy();
            }
        }
        this._cards.clear();
        this._syncCompositing();
    }
}

export default class LeftSidebarExtension extends Extension {
    enable() {
        this._sidebar = new Sidebar();
    }

    // This extension also runs in the unlock-dialog session mode so that
    // alarms and timers still ring while the screen is locked. Its cards are
    // hidden and its edge triggers are disabled for as long as the screen is
    // locked (see Sidebar._syncSession).
    disable() {
        this._sidebar?.destroy();
        this._sidebar = null;
    }
}
