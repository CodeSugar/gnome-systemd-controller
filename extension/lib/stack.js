// The DevStack model: discovered units, their live state, actions, profiles,
// start-at-login, and on-demand resource sampling.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Emitter} from './emitter.js';
import {Registry} from './registry.js';
import {SERVICE_IFACE, SystemdManager, UNIT_IFACE, UNIT_PROPS} from './systemd.js';
import {aggregateStatus, compareEntries} from './unitfile.js';
import {cpuPercent} from './format.js';
import {UnitDirWatcher} from './watcher.js';

Gio._promisify(Gio.File.prototype, 'replace_contents_async');
Gio._promisify(Gio.File.prototype, 'delete_async');

export const AUTOSTART_TARGET = 'devstack-autostart.target';

/**
 * A tracked unit.
 * @typedef {object} Unit
 * @property {string} name      e.g. web.service
 * @property {string} path      D-Bus object path
 * @property {object} tags      parsed X-DevStack-* tags
 * @property {object} props     live Unit properties (ActiveState, SubState, ...)
 * @property {boolean} isProfile
 * @property {boolean} isService
 * @property {boolean} autostart
 * @property {string[]} wants   for profiles: the units the target wants
 * @property {{memory: number|null, cpu: number|null}} stats
 */

/**
 * Signals:
 *  - 'units-changed'          set of units or their tags changed (rebuild UI)
 *  - 'unit-changed' (unit)    live state of one unit changed
 *  - 'unit-failed'  (unit)    unit entered the failed state
 *  - 'stats-updated'          a sampling round finished
 */
export class Stack extends Emitter {
    #manager = null;
    #registry = null;
    #watcher = null;
    #settings;
    #settingsIds = [];
    #managerIds = [];
    #units = new Map(); // name -> Unit
    #byPath = new Map(); // object path -> Unit
    #refreshing = null;
    #refreshQueued = false;
    #sampleId = 0;
    #sampleBusy = false;
    #lastSample = new Map(); // name -> {cpuNs, atUs}
    #suppressWatchUntil = 0;
    #destroyed = false;

    constructor(settings) {
        super();
        this.#settings = settings;
    }

    async init() {
        this.#manager = await SystemdManager.connect();
        if (this.#destroyed) {
            this.#manager.destroy();
            return;
        }
        this.#registry = new Registry(this.#manager);

        this.#managerIds.push(
            this.#manager.connect('properties-changed', (_m, path, iface, changed, invalidated) =>
                this.#onPropertiesChanged(path, iface, changed, invalidated)),
            this.#manager.connect('reloaded', () => this.refresh()));

        this.#watcher = new UnitDirWatcher(() => this.#onFilesChanged());

        for (const key of ['pinned-units', 'hidden-units'])
            this.#settingsIds.push(this.#settings.connect(`changed::${key}`, () => this.refresh()));

        await this.refresh();
    }

    /** @returns {Unit[]} non-profile units, display-sorted */
    get units() {
        return [...this.#units.values()].filter(u => !u.isProfile).sort(compareEntries);
    }

    /** @returns {Unit[]} */
    get profiles() {
        return [...this.#units.values()].filter(u => u.isProfile).sort(compareEntries);
    }

    getUnit(name) {
        return this.#units.get(name) ?? null;
    }

    /** 'failed' | 'busy' | 'ok' | 'idle' */
    get status() {
        return aggregateStatus(this.units.map(u => u.props.ActiveState));
    }

    get runningCount() {
        return this.units.filter(u => u.props.ActiveState === 'active').length;
    }

    // ---- discovery ------------------------------------------------------

    /** Rediscover units. Concurrent calls coalesce into at most one extra run. */
    refresh() {
        if (this.#refreshing) {
            this.#refreshQueued = true;
            return this.#refreshing;
        }
        this.#refreshing = this.#doRefresh()
            .catch(e => logError(e, 'DevStack: refresh failed'))
            .finally(() => {
                this.#refreshing = null;
                if (this.#refreshQueued && !this.#destroyed) {
                    this.#refreshQueued = false;
                    this.refresh();
                }
            });
        return this.#refreshing;
    }

    async #doRefresh() {
        if (this.#destroyed)
            return;
        const found = await this.#registry.discover({
            pinned: this.#settings.get_strv('pinned-units'),
            hidden: this.#settings.get_strv('hidden-units'),
        });
        const autostart = await this.#readAutostartSet();

        for (const name of [...this.#units.keys()]) {
            if (!found.has(name)) {
                const u = this.#units.get(name);
                this.#units.delete(name);
                this.#byPath.delete(u.path);
            }
        }

        await Promise.all([...found].map(async ([name, tags]) => {
            let unit = this.#units.get(name);
            if (!unit) {
                const path = await this.#manager.loadUnit(name);
                unit = {
                    name, path, tags,
                    props: {},
                    isProfile: tags.category === 'profile',
                    isService: name.endsWith('.service'),
                    autostart: false,
                    wants: [],
                    stats: {memory: null, cpu: null},
                };
                this.#units.set(name, unit);
                this.#byPath.set(path, unit);
            }
            unit.tags = tags;
            unit.isProfile = tags.category === 'profile';
            unit.autostart = autostart.has(name);
            await this.#loadProps(unit);
        }));

        if (!this.#destroyed)
            this.emit('units-changed');
    }

    async #loadProps(unit) {
        try {
            const all = await this.#manager.getAll(unit.path, UNIT_IFACE, [...UNIT_PROPS, 'Wants']);
            for (const p of UNIT_PROPS)
                unit.props[p] = all[p];
            if (unit.isProfile)
                unit.wants = all.Wants ?? [];
        } catch (e) {
            console.debug(`DevStack: cannot read ${unit.name}: ${e.message}`);
        }
    }

    #onPropertiesChanged(path, iface, changed, invalidated) {
        const unit = this.#byPath.get(path);
        if (!unit || iface !== UNIT_IFACE)
            return;
        const before = unit.props.ActiveState;
        let touched = false;
        for (const p of UNIT_PROPS) {
            if (p in changed) {
                unit.props[p] = changed[p];
                touched = true;
            }
        }
        if (invalidated.some(p => UNIT_PROPS.includes(p))) {
            this.#loadProps(unit).then(() => this.emit('unit-changed', unit));
            return;
        }
        if (!touched)
            return;
        const state = unit.props.ActiveState;
        if (state !== 'active')
            unit.stats = {memory: null, cpu: null};

        // Stopping a unit while it is still starting (e.g. Podman is creating the
        // container) makes systemd record "failed". When the user asked for that
        // stop it is not a failure: reset it, show "stopped" and do not notify.
        // systemd may repeat the change, so the flag stays set until the reset
        // lands (inactive/dead) or the unit is started again.
        if (state === 'failed' && unit.stopRequested) {
            if (before !== 'failed')
                this.#manager.resetFailed(unit.name).catch(() => {});
            unit.props.ActiveState = 'inactive';
            unit.props.SubState = 'dead';
            this.emit('unit-changed', unit);
            return;
        }
        if (state === 'inactive' && unit.props.SubState === 'dead')
            unit.stopRequested = false;

        this.emit('unit-changed', unit);
        if (state === 'failed' && before !== 'failed')
            this.emit('unit-failed', unit);
    }

    #onFilesChanged() {
        if (GLib.get_monotonic_time() < this.#suppressWatchUntil)
            return;
        if (this.#settings.get_boolean('auto-reload')) {
            // 'reloaded' then triggers refresh()
            this.#manager.reload().catch(e => logError(e, 'DevStack: daemon-reload failed'));
        } else {
            this.refresh();
        }
    }

    // ---- actions ----------------------------------------------------------

    async start(name) {
        const unit = this.#units.get(name);
        if (unit)
            unit.stopRequested = false;
        if (unit?.props.ActiveState === 'failed')
            await this.#manager.resetFailed(name).catch(() => {});
        return this.#manager.start(name);
    }

    #markStopping(name) {
        const unit = this.#units.get(name);
        const state = unit?.props.ActiveState;
        // Only while running or starting; a stale flag could hide a later real crash.
        if (unit && state !== 'inactive' && state !== 'failed')
            unit.stopRequested = true;
    }

    stop(name) {
        this.#markStopping(name);
        return this.#manager.stop(name);
    }

    restart(name) {
        return this.#manager.restart(name);
    }

    async setRunning(name, on) {
        return on ? this.start(name) : this.stop(name);
    }

    /** A profile counts as on when every unit it wants (that we track) is active. */
    isProfileActive(profile) {
        const members = this.profileMembers(profile);
        if (!members.length)
            return profile.props.ActiveState === 'active';
        return members.every(u => u.props.ActiveState === 'active' || u.props.ActiveState === 'activating');
    }

    profileMembers(profile) {
        return profile.wants.map(n => this.#units.get(n)).filter(u => u && !u.isProfile);
    }

    async setProfile(name, on) {
        const profile = this.#units.get(name);
        if (!profile)
            return;
        if (on) {
            const members = this.profileMembers(profile);
            members.forEach(u => (u.stopRequested = false));
            await Promise.all(members
                .filter(u => u.props.ActiveState === 'failed')
                .map(u => this.#manager.resetFailed(u.name).catch(() => {})));
            await this.#manager.start(name);
        } else {
            // Stopping a target does not stop what it Wants=, so stop members too.
            await this.#manager.stop(name);
            await Promise.all(profile.wants.map(n => this.stop(n).catch(() => {})));
        }
    }

    // ---- start at login -----------------------------------------------------

    #autostartDir() {
        return `${GLib.get_user_config_dir()}/systemd/user/${AUTOSTART_TARGET}.d`;
    }

    async #readAutostartSet() {
        const set = new Set();
        const dir = Gio.File.new_for_path(this.#autostartDir());
        try {
            const e = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = e.next_file(null))) {
                const n = info.get_name();
                if (n.endsWith('.conf'))
                    set.add(n.slice(0, -'.conf'.length));
            }
            e.close(null);
        } catch {
            // directory does not exist: nothing autostarts
        }
        return set;
    }

    async setAutostart(name, on) {
        const dir = this.#autostartDir();
        const file = Gio.File.new_for_path(`${dir}/${name}.conf`);
        this.#suppressWatchUntil = GLib.get_monotonic_time() + 2 * 1e6;
        if (on) {
            GLib.mkdir_with_parents(dir, 0o755);
            const data = new TextEncoder().encode(
                `# Managed by the DevStack GNOME extension\n[Unit]\nWants=${name}\n`);
            await file.replace_contents_async(data, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } else {
            await file.delete_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
        }
        const unit = this.#units.get(name);
        if (unit)
            unit.autostart = on;
        await this.#manager.reload();
    }

    // ---- resource sampling (only while someone is looking) ------------------

    startSampling() {
        if (this.#sampleId)
            return;
        const interval = Math.max(1, this.#settings.get_uint('sample-interval'));
        this.#sample();
        this.#sampleId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT_IDLE, interval, () => {
            this.#sample();
            return GLib.SOURCE_CONTINUE;
        });
    }

    stopSampling() {
        if (this.#sampleId)
            GLib.source_remove(this.#sampleId);
        this.#sampleId = 0;
        this.#lastSample.clear();
    }

    async #sample() {
        if (this.#sampleBusy || this.#destroyed)
            return;
        this.#sampleBusy = true;
        try {
            const active = this.units.filter(u => u.isService && u.props.ActiveState === 'active');
            await Promise.all(active.map(async u => {
                const v = await this.#manager.getMany(u.path, SERVICE_IFACE, ['MemoryCurrent', 'CPUUsageNSec']);
                const now = GLib.get_monotonic_time();
                const prev = this.#lastSample.get(u.name);
                u.stats = {
                    memory: v.MemoryCurrent,
                    cpu: prev ? cpuPercent(prev.cpuNs, v.CPUUsageNSec, now - prev.atUs) : null,
                };
                this.#lastSample.set(u.name, {cpuNs: v.CPUUsageNSec, atUs: now});
            }));
            if (!this.#destroyed)
                this.emit('stats-updated');
        } catch (e) {
            console.debug(`DevStack: sampling failed: ${e.message}`);
        } finally {
            this.#sampleBusy = false;
        }
    }

    destroy() {
        this.#destroyed = true;
        this.stopSampling();
        this.#watcher?.destroy();
        for (const id of this.#settingsIds)
            this.#settings.disconnect(id);
        for (const id of this.#managerIds)
            this.#manager?.disconnect(id);
        this.#manager?.destroy();
        this.disconnectAll();
        this.#units.clear();
        this.#byPath.clear();
    }
}
