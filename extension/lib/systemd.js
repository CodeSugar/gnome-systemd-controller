// Thin async client for the systemd *user* manager over D-Bus.
// One D-Bus signal subscription covers PropertiesChanged for every unit, so
// tracking N units costs no extra proxies, no polling and no subprocesses.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Emitter} from './emitter.js';

Gio._promisify(Gio.DBusConnection.prototype, 'call');
Gio._promisify(Gio, 'bus_get');
Gio._promisify(Gio.DBusConnection, 'new_for_address');

const BUS_NAME = 'org.freedesktop.systemd1';
const MANAGER_PATH = '/org/freedesktop/systemd1';
const MANAGER_IFACE = 'org.freedesktop.systemd1.Manager';
const PROPS_IFACE = 'org.freedesktop.DBus.Properties';
export const UNIT_IFACE = 'org.freedesktop.systemd1.Unit';
export const SERVICE_IFACE = 'org.freedesktop.systemd1.Service';
const UNIT_PATH_PREFIX = '/org/freedesktop/systemd1/unit/';
const U64_UNSET = '18446744073709551615';

/**
 * Unpack one property value. 64-bit integers are converted without going
 * through recursiveUnpack(), which would log a warning for every unset
 * (UINT64_MAX) value; unset becomes null.
 */
export function unpackValue(variant) {
    if (variant instanceof GLib.Variant && variant.get_type_string() === 'v')
        variant = variant.get_variant();
    const type = variant.get_type_string();
    if (type === 't' || type === 'x') {
        const text = variant.print(false);
        return text === U64_UNSET ? null : Number(text);
    }
    return variant.recursiveUnpack();
}

/**
 * The bus the systemd user manager is on. In a normal login session that is
 * the session bus; in a nested/dev shell (dbus-run-session) the session bus is
 * private, so connect to the user bus socket directly.
 * @returns {Promise<[Gio.DBusConnection, boolean]>} connection, owned by caller
 */
async function userBus(cancellable) {
    const userBusPath = `${GLib.get_user_runtime_dir()}/bus`;
    const sessionAddr = GLib.getenv('DBUS_SESSION_BUS_ADDRESS') ?? '';
    if (sessionAddr === `unix:path=${userBusPath}` || !GLib.file_test(userBusPath, GLib.FileTest.EXISTS))
        return [await Gio.bus_get(Gio.BusType.SESSION, cancellable), false];
    const conn = await Gio.DBusConnection.new_for_address(`unix:path=${userBusPath}`,
        Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
        null, cancellable);
    return [conn, true];
}

/** Unpack only the wanted keys of an a{sv} dictionary. */
function unpackDict(dictVariant, wanted) {
    const out = {};
    const dict = dictVariant.deepUnpack(); // {key: GLib.Variant}
    for (const key of wanted ?? Object.keys(dict)) {
        if (key in dict)
            out[key] = unpackValue(dict[key]);
    }
    return out;
}

/** Unit properties the UI needs (fetched on load, then pushed by signals). */
export const UNIT_PROPS = [
    'Id', 'Description', 'LoadState', 'ActiveState', 'SubState',
    'ActiveEnterTimestamp', 'StateChangeTimestamp', 'FragmentPath', 'SourcePath',
];

/**
 * Signals:
 *  - 'properties-changed' (path, iface, changed: object, invalidated: string[])
 *  - 'reloaded'            daemon-reload finished
 *  - 'unit-new'/'unit-removed' (name, path)
 *  - 'job-removed'         (unitName, result)
 */
export class SystemdManager extends Emitter {
    #conn = null;
    #subs = [];
    #cancellable = new Gio.Cancellable();
    #owned = false; // true when we opened a private connection to the user bus
    /** Property names unpacked from PropertiesChanged; others are dropped. */
    watchedProps = UNIT_PROPS;

    static async connect() {
        const mgr = new SystemdManager();
        [mgr.#conn, mgr.#owned] = await userBus(mgr.#cancellable);
        mgr.#subscribeSignals();
        // Ask systemd to emit unit signals to us (needed on some versions).
        await mgr.#managerCall('Subscribe', null).catch(() => {});
        return mgr;
    }

    get connection() {
        return this.#conn;
    }

    #subscribeSignals() {
        this.#subs.push(this.#conn.signal_subscribe(
            BUS_NAME, PROPS_IFACE, 'PropertiesChanged', null, null,
            Gio.DBusSignalFlags.NONE,
            (_c, _sender, path, _iface, _signal, params) => {
                if (!path.startsWith(UNIT_PATH_PREFIX))
                    return;
                const iface = params.get_child_value(0).unpack();
                const changed = unpackDict(params.get_child_value(1), this.watchedProps);
                const invalidated = params.get_child_value(2).deepUnpack();
                this.emit('properties-changed', path, iface, changed, invalidated);
            }));

        this.#subs.push(this.#conn.signal_subscribe(
            BUS_NAME, MANAGER_IFACE, null, MANAGER_PATH, null,
            Gio.DBusSignalFlags.NONE,
            (_c, _sender, _path, _iface, signal, params) => {
                switch (signal) {
                case 'Reloading':
                    if (!params.deepUnpack()[0])
                        this.emit('reloaded');
                    break;
                case 'UnitNew':
                case 'UnitRemoved': {
                    const [name, path] = params.deepUnpack();
                    this.emit(signal === 'UnitNew' ? 'unit-new' : 'unit-removed', name, path);
                    break;
                }
                case 'JobRemoved': {
                    const [, , unit, result] = params.deepUnpack();
                    this.emit('job-removed', unit, result);
                    break;
                }
                }
            }));
    }

    async #call(path, iface, method, params, replyType = null) {
        const reply = await this.#conn.call(
            BUS_NAME, path, iface, method, params,
            replyType ? new GLib.VariantType(replyType) : null,
            Gio.DBusCallFlags.NONE, -1, this.#cancellable);
        return reply;
    }

    #managerCall(method, params, replyType = null) {
        return this.#call(MANAGER_PATH, MANAGER_IFACE, method, params, replyType);
    }

    /** @returns {Promise<Array<[string, string]>>} [path, state] pairs */
    async listUnitFiles(patterns) {
        const reply = await this.#managerCall('ListUnitFilesByPatterns',
            new GLib.Variant('(asas)', [[], patterns]), '(a(ss))');
        return reply.deepUnpack()[0];
    }

    /** Loads (if needed) and returns the D-Bus object path of a unit. */
    async loadUnit(name) {
        const reply = await this.#managerCall('LoadUnit',
            new GLib.Variant('(s)', [name]), '(o)');
        return reply.deepUnpack()[0];
    }

    /** GetAll, unpacking only `props` (all when omitted). */
    async getAll(path, iface, props = null) {
        const reply = await this.#call(path, PROPS_IFACE, 'GetAll',
            new GLib.Variant('(s)', [iface]), '(a{sv})');
        return unpackDict(reply.get_child_value(0), props);
    }

    async get(path, iface, prop) {
        const reply = await this.#call(path, PROPS_IFACE, 'Get',
            new GLib.Variant('(ss)', [iface, prop]), '(v)');
        return unpackValue(reply.get_child_value(0));
    }

    /** Fetch several properties in parallel (cheaper than GetAll on Service, which has ~200). */
    async getMany(path, iface, props) {
        const values = await Promise.all(props.map(p => this.get(path, iface, p).catch(() => null)));
        return Object.fromEntries(props.map((p, i) => [p, values[i]]));
    }

    #job(method, name) {
        return this.#managerCall(method, new GLib.Variant('(ss)', [name, 'replace']), '(o)');
    }

    start(name) {
        return this.#job('StartUnit', name);
    }

    stop(name) {
        return this.#job('StopUnit', name);
    }

    restart(name) {
        return this.#job('RestartUnit', name);
    }

    resetFailed(name) {
        return this.#managerCall('ResetFailedUnit', new GLib.Variant('(s)', [name]));
    }

    /** daemon-reload */
    reload() {
        return this.#managerCall('Reload', null);
    }

    destroy() {
        this.#cancellable.cancel();
        for (const id of this.#subs)
            this.#conn?.signal_unsubscribe(id);
        this.#subs = [];
        if (this.#owned)
            this.#conn?.close(null, null);
        this.disconnectAll();
        this.#conn = null;
    }
}
