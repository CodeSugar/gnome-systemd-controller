// Failure notifications with Restart / Logs actions.

import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {displayName} from './unitfile.js';

const REPEAT_GUARD_US = 15 * 1e6;

export class FailureNotifier {
    #stack;
    #settings;
    #onLogs;
    #source = null;
    #lastNotified = new Map(); // unit name -> monotonic us
    #signalId;

    constructor(stack, settings, onLogs) {
        this.#stack = stack;
        this.#settings = settings;
        this.#onLogs = onLogs;
        this.#signalId = stack.connect('unit-failed', (_s, unit) => this.#notify(unit));
    }

    #getSource() {
        if (!this.#source) {
            this.#source = new MessageTray.Source({
                title: 'DevStack',
                iconName: 'system-run-symbolic',
            });
            this.#source.connect('destroy', () => (this.#source = null));
            Main.messageTray.add(this.#source);
        }
        return this.#source;
    }

    #notify(unit) {
        if (!this.#settings.get_boolean('notify-on-failure'))
            return;
        const now = GLib.get_monotonic_time();
        const last = this.#lastNotified.get(unit.name) ?? 0;
        if (now - last < REPEAT_GUARD_US)
            return;
        this.#lastNotified.set(unit.name, now);

        const source = this.#getSource();
        const sub = unit.props.SubState && unit.props.SubState !== 'failed' ? ` (${unit.props.SubState})` : '';
        const notification = new MessageTray.Notification({
            source,
            title: `${displayName(unit.name, unit.tags)} failed`,
            body: `${unit.name} entered the failed state${sub}.`,
            iconName: 'dialog-error-symbolic',
            urgency: MessageTray.Urgency.HIGH,
        });
        notification.addAction('Restart', () => {
            this.#stack.start(unit.name).catch(e => logError(e, 'DevStack: restart failed'));
        });
        notification.addAction('Logs', () => this.#onLogs(unit.name));
        source.addNotification(notification);
    }

    destroy() {
        this.#stack.disconnect(this.#signalId);
        this.#source?.destroy();
        this.#source = null;
    }
}
