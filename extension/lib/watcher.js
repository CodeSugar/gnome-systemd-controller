// Watches the unit and Quadlet directories (and the real directories their
// symlinks point into, e.g. this repo's units/) and fires one debounced
// callback when anything changes, so new or edited units show up on their own.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const DEBOUNCE_MS = 500;
const IGNORED = /(\.swp|~|\.tmp|#)$/;

export class UnitDirWatcher {
    #monitors = new Map(); // dir path -> Gio.FileMonitor
    #timeoutId = 0;
    #callback;

    constructor(callback) {
        this.#callback = callback;
        const config = GLib.get_user_config_dir();
        this.roots = [
            `${config}/systemd/user`,
            `${config}/containers/systemd`,
        ];
        this.refresh();
    }

    /** (Re)compute the set of watched directories. Cheap: a few readdirs. */
    refresh() {
        const wanted = new Set();
        for (const root of this.roots)
            this.#collect(root, wanted, 0);

        for (const [dir, monitor] of this.#monitors) {
            if (!wanted.has(dir)) {
                monitor.cancel();
                this.#monitors.delete(dir);
            }
        }
        for (const dir of wanted) {
            if (this.#monitors.has(dir))
                continue;
            try {
                const monitor = Gio.File.new_for_path(dir)
                    .monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
                monitor.connect('changed', (_m, file) => this.#onChanged(file));
                this.#monitors.set(dir, monitor);
            } catch (e) {
                console.debug(`DevStack: cannot watch ${dir}: ${e.message}`);
            }
        }
    }

    #collect(dir, out, depth) {
        if (depth > 2 || out.has(dir))
            return;
        const file = Gio.File.new_for_path(dir);
        if (file.query_file_type(Gio.FileQueryInfoFlags.NONE, null) !== Gio.FileType.DIRECTORY)
            return;
        out.add(dir);

        let enumerator;
        try {
            enumerator = file.enumerate_children('standard::name,standard::type,standard::is-symlink,standard::symlink-target',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        } catch {
            return;
        }
        let info;
        while ((info = enumerator.next_file(null))) {
            const child = `${dir}/${info.get_name()}`;
            if (info.get_is_symlink()) {
                // Watch where the link points, so editing the repo file is noticed.
                const target = Gio.File.new_for_path(child);
                const real = GLib.canonicalize_filename(info.get_symlink_target(), dir);
                const parent = Gio.File.new_for_path(real).get_parent()?.get_path();
                if (parent && target.query_exists(null))
                    out.add(parent);
            } else if (info.get_file_type() === Gio.FileType.DIRECTORY) {
                this.#collect(child, out, depth + 1);
            }
        }
        enumerator.close(null);
    }

    #onChanged(file) {
        if (IGNORED.test(file.get_basename() ?? ''))
            return;
        if (this.#timeoutId)
            GLib.source_remove(this.#timeoutId);
        this.#timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DEBOUNCE_MS, () => {
            this.#timeoutId = 0;
            this.refresh();
            this.#callback();
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        if (this.#timeoutId)
            GLib.source_remove(this.#timeoutId);
        this.#timeoutId = 0;
        for (const monitor of this.#monitors.values())
            monitor.cancel();
        this.#monitors.clear();
    }
}
