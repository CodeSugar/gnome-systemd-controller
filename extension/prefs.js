import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {Registry} from './lib/registry.js';
import {SystemdManager} from './lib/systemd.js';
import {compareEntries, displayName} from './lib/unitfile.js';

export default class DevStackPreferences extends ExtensionPreferences {
    async fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        window.set_default_size(640, 720);

        const unitsPage = new Adw.PreferencesPage({title: 'Units', iconName: 'system-run-symbolic'});
        const behaviourPage = new Adw.PreferencesPage({title: 'Behaviour', iconName: 'preferences-system-symbolic'});
        window.add(unitsPage);
        window.add(behaviourPage);

        // ---- discovered units ------------------------------------------------
        let discovered = new Map();
        try {
            const manager = await SystemdManager.connect();
            discovered = await new Registry(manager).discover({pinned: settings.get_strv('pinned-units')});
            manager.destroy();
        } catch (e) {
            console.error(`DevStack prefs: discovery failed: ${e.message}`);
        }

        const units = [...discovered].filter(([, t]) => t.category !== 'profile')
            .sort(([a, ta], [b, tb]) => compareEntries({name: a, tags: ta}, {name: b, tags: tb}));

        const unitGroup = new Adw.PreferencesGroup({
            title: 'Discovered units',
            description: 'Units carrying X-DevStack-* keys in their [Unit] section. Switch off to hide one from the menu.',
        });
        const hidden = new Set(settings.get_strv('hidden-units'));
        if (!units.length)
            unitGroup.add(new Adw.ActionRow({title: 'No tagged units found', subtitle: 'Run "devstack install" from the repository.'}));
        for (const [name, tags] of units) {
            const row = new Adw.SwitchRow({
                title: displayName(name, tags),
                subtitle: `${name} · ${tags.category}${tags.url ? ` · ${tags.url}` : ''}`,
                active: !hidden.has(name),
            });
            row.connect('notify::active', () => {
                const set = new Set(settings.get_strv('hidden-units'));
                if (row.active)
                    set.delete(name);
                else
                    set.add(name);
                settings.set_strv('hidden-units', [...set]);
            });
            unitGroup.add(row);
        }
        for (const name of hidden) {
            if (discovered.has(name))
                continue;
            const row = new Adw.ActionRow({title: name, subtitle: 'hidden (not currently discovered)'});
            const btn = new Gtk.Button({iconName: 'edit-undo-symbolic', valign: Gtk.Align.CENTER, tooltipText: 'Unhide'});
            btn.add_css_class('flat');
            btn.connect('clicked', () => {
                settings.set_strv('hidden-units', settings.get_strv('hidden-units').filter(n => n !== name));
                unitGroup.remove(row);
            });
            row.add_suffix(btn);
            unitGroup.add(row);
        }
        unitsPage.add(unitGroup);

        // ---- pinned units ------------------------------------------------------
        const pinGroup = new Adw.PreferencesGroup({
            title: 'Pinned units',
            description: 'Show any other user unit, even without X-DevStack-* tags (e.g. pipewire.service).',
        });
        const addRow = new Adw.EntryRow({title: 'Unit name', showApplyButton: true});
        pinGroup.add(addRow);
        const pinRows = new Map();
        const addPinRow = name => {
            const row = new Adw.ActionRow({title: name});
            const btn = new Gtk.Button({iconName: 'user-trash-symbolic', valign: Gtk.Align.CENTER, tooltipText: 'Unpin'});
            btn.add_css_class('flat');
            btn.connect('clicked', () => {
                settings.set_strv('pinned-units', settings.get_strv('pinned-units').filter(n => n !== name));
                pinGroup.remove(row);
                pinRows.delete(name);
            });
            row.add_suffix(btn);
            pinGroup.add(row);
            pinRows.set(name, row);
        };
        settings.get_strv('pinned-units').forEach(addPinRow);
        addRow.connect('apply', () => {
            let name = addRow.text.trim();
            if (!name)
                return;
            if (!/\.[a-z]+$/.test(name))
                name += '.service';
            const list = settings.get_strv('pinned-units');
            if (!list.includes(name)) {
                settings.set_strv('pinned-units', [...list, name]);
                addPinRow(name);
            }
            addRow.text = '';
        });
        unitsPage.add(pinGroup);

        // ---- behaviour -----------------------------------------------------------
        const panelGroup = new Adw.PreferencesGroup({title: 'Menu'});
        const bindSwitch = (group, key, title, subtitle) => {
            const row = new Adw.SwitchRow({title, subtitle});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            group.add(row);
        };
        bindSwitch(panelGroup, 'show-resources', 'Show memory and CPU', 'Sampled only while the menu is open');
        const interval = new Adw.SpinRow({
            title: 'Sampling interval',
            subtitle: 'Seconds between resource samples',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 60, stepIncrement: 1}),
        });
        settings.bind('sample-interval', interval, 'value', Gio.SettingsBindFlags.DEFAULT);
        panelGroup.add(interval);
        behaviourPage.add(panelGroup);

        const sysGroup = new Adw.PreferencesGroup({title: 'Automation'});
        bindSwitch(sysGroup, 'auto-reload', 'Reload systemd on file changes',
            'Runs daemon-reload when unit or Quadlet files change, so new units appear on their own');
        bindSwitch(sysGroup, 'notify-on-failure', 'Notify on failure', 'With Restart and Logs actions');
        const term = new Adw.EntryRow({title: 'Terminal command for logs (empty = auto: ptyxis, kgx, gnome-terminal)'});
        settings.bind('terminal-command', term, 'text', Gio.SettingsBindFlags.DEFAULT);
        sysGroup.add(term);
        behaviourPage.add(sysGroup);
    }
}
