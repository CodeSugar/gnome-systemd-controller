// DevStack: see and control systemd user services and Podman Quadlet
// containers tagged with X-DevStack-* keys.

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {Stack} from './lib/stack.js';
import {FailureNotifier} from './lib/notify.js';
import {showLogs} from './lib/launch.js';
import {DevStackIndicator} from './lib/ui/indicator.js';

export default class DevStackExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._stack = new Stack(this._settings);
        this._indicator = new DevStackIndicator(this, this._stack, this._settings);
        // Leftmost slot of the right box: next to, not inside, Quick Settings.
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'right');
        this._notifier = new FailureNotifier(this._stack, this._settings,
            name => showLogs(name, this._settings.get_string('terminal-command')));

        this._stack.init().catch(e => logError(e, 'DevStack: cannot connect to the systemd user manager'));
    }

    disable() {
        this._notifier?.destroy();
        this._notifier = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._stack?.destroy();
        this._stack = null;
        this._settings = null;
    }
}
