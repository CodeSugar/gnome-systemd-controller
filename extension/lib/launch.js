// Shell-side side effects: open URLs, show logs in a terminal, clipboard.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

const TERMINALS = [
    ['ptyxis', '--'],
    ['kgx', '--'],
    ['gnome-terminal', '--'],
    ['xterm', '-e'],
];

export function openUrl(url) {
    try {
        Gio.AppInfo.launch_default_for_uri(url, global.create_app_launch_context(0, -1));
    } catch (e) {
        logError(e, `DevStack: cannot open ${url}`);
    }
}

function terminalPrefix(setting) {
    if (setting?.trim()) {
        const [ok, argv] = GLib.shell_parse_argv(setting.trim());
        if (ok && argv.length)
            return argv;
    }
    for (const [bin, sep] of TERMINALS) {
        if (GLib.find_program_in_path(bin))
            return [bin, sep];
    }
    return null;
}

/** Follow a unit's journal in a terminal window. */
export function showLogs(unitName, terminalSetting) {
    const prefix = terminalPrefix(terminalSetting);
    if (!prefix) {
        console.warn('DevStack: no terminal found to show logs');
        return;
    }
    const argv = [...prefix, 'journalctl', '--user', '-u', unitName, '-f', '-n', '200', '-o', 'short-iso'];
    try {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.set_cwd(GLib.get_home_dir());
        launcher.spawnv(argv);
    } catch (e) {
        logError(e, `DevStack: cannot launch ${argv.join(' ')}`);
    }
}

export function copyToClipboard(text) {
    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
}
