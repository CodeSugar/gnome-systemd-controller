// Top-bar button: status icon (+ icons of running X-DevStack-Panel units);
// one click opens the DevStack menu.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {CATEGORY_LABELS, displayName} from '../unitfile.js';
import {copyToClipboard, openUrl, showLogs} from '../launch.js';
import {UnitActions, UnitRow, unitIcon} from './row.js';

const MAIN_ICON = 'system-run-symbolic';
const STATUS_CLASSES = ['ok', 'busy', 'failed', 'idle'];

function logErr(what) {
    return e => logError(e, `DevStack: ${what}`);
}

export const DevStackIndicator = GObject.registerClass(
class DevStackIndicator extends PanelMenu.Button {
    _init(extension, stack, settings) {
        super._init(0.5, 'DevStack');
        this._ext = extension;
        this._stack = stack;
        this._settings = settings;
        this._rows = new Map();          // unit name -> {row, actions}
        this._profileItems = new Map();  // profile name -> PopupSwitchMenuItem
        this._unitIcons = new Map();     // unit name -> St.Icon in the panel

        // ---- panel box ----
        this._box = new St.BoxLayout({style_class: 'panel-status-indicators-box'});
        this._mainIcon = new St.Icon({
            icon_name: MAIN_ICON,
            style_class: 'system-status-icon devstack-panel-icon',
        });
        this._box.add_child(this._mainIcon);
        this.add_child(this._box);

        // ---- menu ----
        this.menu.box.add_style_class_name('devstack-menu');

        const header = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false, can_focus: false});
        const headerBox = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        headerBox.add_child(new St.Label({text: 'DevStack', style_class: 'devstack-header-title'}));
        this._summary = new St.Label({style_class: 'devstack-subtitle'});
        headerBox.add_child(this._summary);
        header.add_child(headerBox);
        this.menu.addMenuItem(header);

        this._profilesSection = new PopupMenu.PopupMenuSection();
        this._unitsSection = new PopupMenu.PopupMenuSection();
        this._emptyItem = new PopupMenu.PopupMenuItem(
            'No DevStack units found. Tag a unit with X-DevStack-* keys or run "devstack install".',
            {reactive: false});
        this._emptyItem.label.clutter_text.line_wrap = true;
        this.menu.addMenuItem(this._profilesSection);
        this.menu.addMenuItem(this._unitsSection);
        this.menu.addMenuItem(this._emptyItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('Reload units', () => this._stack.refresh());
        this.menu.addAction('Settings', () => this._ext.openPreferences());

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open && this._settings.get_boolean('show-resources'))
                this._stack.startSampling();
            else
                this._stack.stopSampling();
            if (!open)
                this._collapseAll();
        });

        this._ids = [
            stack.connect('units-changed', () => this._rebuild()),
            stack.connect('unit-changed', (_s, unit) => this._onUnitChanged(unit)),
            stack.connect('stats-updated', () => this._updateAll()),
        ];
        this._settingsId = settings.connect('changed::show-resources', () => this._updateAll());

        this._rebuild();
    }

    _rebuild() {
        this._profilesSection.removeAll();
        this._unitsSection.removeAll();
        this._rows.clear();
        this._profileItems.clear();

        // Profiles: one switch each; on = all members running.
        const profiles = this._stack.profiles;
        if (profiles.length) {
            this._profilesSection.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(CATEGORY_LABELS.profile));
            for (const p of profiles) {
                const members = this._stack.profileMembers(p).map(u => displayName(u.name, u.tags));
                const item = new PopupMenu.PopupSwitchMenuItem(displayName(p.name, p.tags),
                    this._stack.isProfileActive(p));
                if (members.length) {
                    item.label.text = `${displayName(p.name, p.tags)}  ·  ${members.join(', ')}`;
                    item.label.add_style_class_name('devstack-profile-label');
                }
                item.connect('toggled', (_i, on) =>
                    this._stack.setProfile(p.name, on).catch(logErr(`profile ${p.name}`)));
                this._profilesSection.addMenuItem(item);
                this._profileItems.set(p.name, item);
            }
        }

        // Units grouped by category.
        let lastCategory = null;
        for (const unit of this._stack.units) {
            if (unit.tags.category !== lastCategory) {
                lastCategory = unit.tags.category;
                this._unitsSection.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(
                    CATEGORY_LABELS[lastCategory] ?? lastCategory));
            }
            const name = unit.name;
            const actions = new UnitActions(unit, {
                onRestart: () => this._stack.restart(name).catch(logErr(`restart ${name}`)),
                onLogs: () => {
                    showLogs(name, this._settings.get_string('terminal-command'));
                    this.menu.close();
                },
                onAutostart: on => this._stack.setAutostart(name, on).catch(logErr(`autostart ${name}`)),
                onCopyUrl: () => copyToClipboard(this._stack.getUnit(name)?.tags.url ?? ''),
            });
            const row = new UnitRow(unit, {
                onToggle: on => this._stack.setRunning(name, on).catch(logErr(`toggle ${name}`)),
                onOpen: () => {
                    const url = this._stack.getUnit(name)?.tags.url;
                    if (url) {
                        openUrl(url);
                        this.menu.close();
                    }
                },
                onExpand: () => {
                    const show = !actions.visible;
                    this._collapseAll();
                    actions.visible = show;
                },
            });
            this._unitsSection.addMenuItem(row);
            this._unitsSection.addMenuItem(actions);
            this._rows.set(name, {row, actions});
        }
        this._emptyItem.visible = this._stack.units.length === 0 && profiles.length === 0;

        // Panel icons for X-DevStack-Panel=yes units.
        for (const icon of this._unitIcons.values())
            icon.destroy();
        this._unitIcons.clear();
        for (const unit of this._stack.units.filter(u => u.tags.panel)) {
            const icon = new St.Icon({gicon: unitIcon(unit), style_class: 'system-status-icon', visible: false});
            this._box.add_child(icon);
            this._unitIcons.set(unit.name, icon);
        }

        this._updateAll();
    }

    _collapseAll() {
        for (const {actions} of this._rows.values())
            actions.visible = false;
    }

    _rowOpts() {
        return {showResources: this._settings.get_boolean('show-resources'), nowUs: GLib.get_real_time()};
    }

    _onUnitChanged(unit) {
        const entry = this._rows.get(unit.name);
        if (entry) {
            entry.row.update(unit, this._rowOpts());
            entry.actions.update(unit);
        }
        this._sync();
    }

    _updateAll() {
        const opts = this._rowOpts();
        for (const [name, {row, actions}] of this._rows) {
            const unit = this._stack.getUnit(name);
            if (unit) {
                row.update(unit, opts);
                actions.update(unit);
            }
        }
        this._sync();
    }

    _sync() {
        const status = this._stack.status;
        for (const c of STATUS_CLASSES)
            this._mainIcon.remove_style_class_name(`devstack-status-${c}`);
        this._mainIcon.add_style_class_name(`devstack-status-${status}`);

        for (const [name, icon] of this._unitIcons)
            icon.visible = this._stack.getUnit(name)?.props.ActiveState === 'active';

        for (const [name, item] of this._profileItems) {
            const p = this._stack.getUnit(name);
            if (p)
                item.setToggleState(this._stack.isProfileActive(p));
        }

        const units = this._stack.units;
        this._summary.text = units.length
            ? `${this._stack.runningCount}/${units.length} running`
            : 'Nothing tracked';
    }

    destroy() {
        this._ids.forEach(id => this._stack.disconnect(id));
        this._settings.disconnect(this._settingsId);
        this._stack.stopSampling();
        super.destroy();
    }
});
