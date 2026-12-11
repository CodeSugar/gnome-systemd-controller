// Discovery of DevStack units: which units to show, and their X-DevStack-* tags.
//
// One ListUnitFilesByPatterns call, then only unit files outside vendor dirs
// are read (a handful), each cached by mtime so rediscovery after a
// daemon-reload reads only what changed.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {basename, isCandidatePath, parseTags, pinnedTags} from './unitfile.js';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');

const PATTERNS = ['*.service', '*.target'];

export class Registry {
    #manager;
    #cache = new Map(); // path -> {mtime, tags}
    #env;

    /** @param {import('./systemd.js').SystemdManager} manager */
    constructor(manager) {
        this.#manager = manager;
        this.#env = {
            home: GLib.get_home_dir(),
            runtimeDir: GLib.get_user_runtime_dir(),
        };
    }

    async #readTags(path) {
        const file = Gio.File.new_for_path(path);
        let mtime;
        try {
            const info = await file.query_info_async('time::modified,time::modified-usec',
                Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null);
            mtime = info.get_attribute_uint64('time::modified') * 1e6 +
                info.get_attribute_uint32('time::modified-usec');
        } catch {
            this.#cache.delete(path);
            return null;
        }
        const cached = this.#cache.get(path);
        if (cached && cached.mtime === mtime)
            return cached.tags;

        let tags = null;
        try {
            const [contents] = await file.load_contents_async(null);
            tags = parseTags(new TextDecoder().decode(contents));
        } catch (e) {
            console.debug(`DevStack: cannot read ${path}: ${e.message}`);
        }
        this.#cache.set(path, {mtime, tags});
        return tags;
    }

    /**
     * @param {{pinned?: string[], hidden?: string[]}} opts
     * @returns {Promise<Map<string, object>>} unit name -> tags
     */
    async discover({pinned = [], hidden = []} = {}) {
        const files = await this.#manager.listUnitFiles(PATTERNS);
        const candidates = files
            .map(([path]) => path)
            .filter(path => isCandidatePath(path, this.#env));

        const results = await Promise.all(candidates.map(async path =>
            [basename(path), await this.#readTags(path)]));

        const found = new Map();
        for (const [name, tags] of results) {
            if (tags && !found.has(name))
                found.set(name, tags);
        }

        for (const name of pinned) {
            if (!found.has(name))
                found.set(name, pinnedTags());
        }
        for (const name of hidden)
            found.delete(name);

        // Forget cache entries for files that no longer exist as candidates.
        const live = new Set(candidates);
        for (const path of this.#cache.keys()) {
            if (!live.has(path))
                this.#cache.delete(path);
        }
        return found;
    }
}
