// One menu row per unit, plus its expandable action strip.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {bytes, uptimeSince} from '../format.js';
import {displayName} from '../unitfile.js';

const CATEGORY_ICONS = {
    power: 'gnome-power-manager-symbolic',
    web: 'network-server-symbolic',
    ide: 'utilities-terminal-symbolic',
    ai: 'applications-engineering-symbolic',
    net: 'network-workgroup-symbolic',
    profile: 'applications-engineering-symbolic',
};

/** ThemedIcon with fallbacks so a missing tag icon never renders blank. */
export function unitIcon(unit) {
    const names = [unit.tags.icon, CATEGORY_ICONS[unit.tags.category], 'system-run-symbolic']
        .filter(Boolean);
    return Gio.ThemedIcon.new_from_names(names);
}

export function isOn(state) {
    return state === 'active' || state === 'activating' || state === 'reloading' || state === 'refreshing';
}

const STATE_TEXT = {
    active: 'running',
    activating: 'starting…',
    deactivating: 'stopping…',
    reloading: 'reloading…',
    inactive: 'stopped',
    failed: 'failed',
    maintenance: 'maintenance',
};

function stateClass(state) {
    switch (state) {
    case 'active': return 'ok';
    case 'failed': return 'failed';
    case 'activating':
    case 'deactivating':
    case 'reloading':
    case 'refreshing': return 'busy';
    default: return 'idle';
    }
}

function iconButton(iconNames, accessibleName) {
    return new St.Button({
        style_class: 'icon-button devstack-icon-button',
        can_focus: true,
        accessible_name: accessibleName,
        y_align: Clutter.ActorAlign.CENTER,
        child: new St.Icon({gicon: Gio.ThemedIcon.new_from_names(iconNames)}),
    });
}

export const UnitRow = GObject.registerClass(
class UnitRow extends PopupMenu.PopupBaseMenuItem {
    /**
     * @param {object} unit
     * @param {object} handlers {onToggle(on), onOpen(), onExpand()}
     */
    _init(unit, handlers) {
        super._init({activate: false, style_class: 'devstack-row'});
        this._handlers = handlers;
        this._pendingState = null;

        this._icon = new St.Icon({style_class: 'popup-menu-icon devstack-unit-icon'});
        this.add_child(this._icon);

        const text = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const titleBox = new St.BoxLayout({style_class: 'devstack-title-box'});
        this._dot = new St.Widget({style_class: 'devstack-dot', y_align: Clutter.ActorAlign.CENTER});
        this._title = new St.Label({style_class: 'devstack-title', y_align: Clutter.ActorAlign.CENTER});
        titleBox.add_child(this._dot);
        titleBox.add_child(this._title);
        this._subtitle = new St.Label({style_class: 'devstack-subtitle'});
        text.add_child(titleBox);
        text.add_child(this._subtitle);
        this.add_child(text);
        this.label_actor = this._title;

        this._openButton = iconButton(
            ['adw-external-link-symbolic', 'external-link-symbolic', 'web-browser-symbolic'], 'Open in browser');
        this._openButton.connect('clicked', () => handlers.onOpen());
        this.add_child(this._openButton);

        this._moreButton = iconButton(['view-more-symbolic'], 'More actions');
        this._moreButton.connect('clicked', () => handlers.onExpand());
        this.add_child(this._moreButton);

        this._switch = new PopupMenu.Switch(false);
        this._switchButton = new St.Button({
            style_class: 'devstack-switch-button',
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: this._switch,
        });
        this._switchButton.connect('clicked', () => {
            const on = !this._switch.state;
            this._switch.state = on;      // optimistic; D-Bus state confirms it
            this._pendingState = on;
            handlers.onToggle(on);
        });
        this.add_child(this._switchButton);

        this.update(unit, {showResources: true, nowUs: GLib.get_real_time()});
    }

    update(unit, {showResources, nowUs}) {
        const {ActiveState: state = 'inactive', SubState: sub = ''} = unit.props;
        this._unit = unit;
        this._icon.gicon = unitIcon(unit);
        this._title.text = displayName(unit.name, unit.tags);

        for (const c of ['ok', 'busy', 'failed', 'idle'])
            this._dot.remove_style_class_name(`devstack-dot-${c}`);
        this._dot.add_style_class_name(`devstack-dot-${stateClass(state)}`);

        const parts = [STATE_TEXT[state] ?? state];
        if (state === 'failed' && sub && sub !== 'failed')
            parts[0] = `failed (${sub})`;
        if (state === 'active') {
            const up = uptimeSince(unit.props.ActiveEnterTimestamp, nowUs);
            if (up)
                parts.push(up);
            if (showResources) {
                const mem = bytes(unit.stats.memory);
                if (mem)
                    parts.push(mem);
                if (unit.stats.cpu !== null && unit.stats.cpu !== undefined)
                    parts.push(`${unit.stats.cpu.toFixed(unit.stats.cpu < 10 ? 1 : 0)}%`);
            }
        }
        if (unit.autostart)
            parts.push('at login');
        this._subtitle.text = parts.join(' · ');

        const on = isOn(state);
        if (this._pendingState === null || this._pendingState === on || state === 'failed') {
            this._pendingState = null;
            this._switch.state = on;
        }

        this._openButton.visible = !!unit.tags.url;
        // Only clickable once healthy/active, so it never opens a dead page.
        this._openButton.reactive = state === 'active';
        this._openButton.opacity = state === 'active' ? 255 : 90;
    }
});

/** Hidden strip under a row: Restart · Logs · At login · Copy URL. */
export const UnitActions = GObject.registerClass(
class UnitActions extends PopupMenu.PopupBaseMenuItem {
    _init(unit, handlers) {
        super._init({activate: false, reactive: false, can_focus: false, style_class: 'devstack-actions'});
        this.visible = false;

        const box = new St.BoxLayout({style_class: 'devstack-actions-box', x_expand: true});
        this.add_child(box);

        const mk = (label, cb) => {
            const text = new St.Label({text: label});
            text.clutter_text.ellipsize = 0; // Pango.EllipsizeMode.NONE
            const b = new St.Button({style_class: 'button devstack-action', child: text, can_focus: true,
                x_expand: true, accessible_name: label});
            b.connect('clicked', cb);
            box.add_child(b);
            return b;
        };
        this._restart = mk('Restart', () => handlers.onRestart());
        mk('Logs', () => handlers.onLogs());
        this._autostart = mk('At login', () => handlers.onAutostart(!this._autostart.checked));
        this._autostart.toggle_mode = false;
        this._copyUrl = mk('Copy URL', () => handlers.onCopyUrl());

        this.update(unit);
    }

    update(unit) {
        this._restart.reactive = unit.isService;
        this._autostart.checked = !!unit.autostart;
        if (unit.autostart)
            this._autostart.add_style_pseudo_class('checked');
        else
            this._autostart.remove_style_pseudo_class('checked');
        this._copyUrl.visible = !!unit.tags.url;
    }
});
