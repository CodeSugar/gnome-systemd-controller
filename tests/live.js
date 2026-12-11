// Live smoke test against the real systemd user manager (no GNOME Shell needed).
// Run: gjs -m tests/live.js
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import System from 'system';

import {Stack} from '../extension/lib/stack.js';

const loop = new GLib.MainLoop(null, false);
const dir = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
// Use the extension's schema straight from the repo.
const source = Gio.SettingsSchemaSource.new_from_directory(`${dir}/../extension/schemas`,
    Gio.SettingsSchemaSource.get_default(), false);
const settings = new Gio.Settings({
    settings_schema: source.lookup('org.gnome.shell.extensions.devstack', false),
    backend: Gio.memory_settings_backend_new(),
});

const stack = new Stack(settings);
let exitCode = 0;
try {
    const t0 = GLib.get_monotonic_time();
    await stack.init();
    print(`discovery: ${((GLib.get_monotonic_time() - t0) / 1000).toFixed(1)} ms`);
    for (const u of [...stack.profiles, ...stack.units])
        print(`  ${u.name.padEnd(32)} ${String(u.tags.category).padEnd(8)} ${u.props.ActiveState}/${u.props.SubState} autostart=${u.autostart} ${u.tags.url ?? ''} ${u.isProfile ? `wants=${u.wants}` : ''}`);
    print(`status: ${stack.status}`);

    if (ARGV.includes('--toggle')) {
        const name = ARGV[ARGV.indexOf('--toggle') + 1] ?? 'stay-awake.service';
        const seen = [];
        stack.connect('unit-changed', (_s, u) => {
            if (u.name === name)
                seen.push(u.props.ActiveState);
        });
        const t1 = GLib.get_monotonic_time();
        await stack.start(name);
        await new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => r() ?? GLib.SOURCE_REMOVE));
        stack.startSampling();
        await new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, () => r() ?? GLib.SOURCE_REMOVE));
        const u = stack.getUnit(name);
        print(`${name}: states via signals ${JSON.stringify(seen)} memory=${u.stats.memory} cpu=${u.stats.cpu}`);
        stack.stopSampling();
        await stack.stop(name);
        await new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => r() ?? GLib.SOURCE_REMOVE));
        print(`${name}: after stop ${stack.getUnit(name).props.ActiveState}; total ${((GLib.get_monotonic_time() - t1) / 1000).toFixed(0)} ms`);
        if (!seen.includes('active'))
            exitCode = 1;
    }
} catch (e) {
    logError(e);
    exitCode = 1;
}
stack.destroy();
System.exit(exitCode);
