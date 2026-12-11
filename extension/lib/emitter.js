// Minimal event emitter with no GNOME Shell dependency, so the same modules
// load in gnome-shell, in prefs (Gtk) and in plain gjs tests.
export class Emitter {
    #handlers = new Map();
    #nextId = 1;

    connect(signal, callback) {
        const id = this.#nextId++;
        this.#handlers.set(id, {signal, callback});
        return id;
    }

    disconnect(id) {
        this.#handlers.delete(id);
    }

    disconnectAll() {
        this.#handlers.clear();
    }

    emit(signal, ...args) {
        for (const {signal: s, callback} of [...this.#handlers.values()]) {
            if (s !== signal)
                continue;
            try {
                callback(this, ...args);
            } catch (e) {
                logError(e, `DevStack: handler for "${signal}" failed`);
            }
        }
    }
}
