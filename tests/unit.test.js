// Run: gjs -m tests/unit.test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {aggregateStatus, compareEntries, displayName, isCandidatePath, parseTags} from '../extension/lib/unitfile.js';
import {bytes, cpuPercent, duration, uptimeSince} from '../extension/lib/format.js';

let failures = 0, passed = 0;
function eq(actual, expected, what) {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a === e) {
        passed++;
    } else {
        failures++;
        print(`FAIL ${what}\n  expected ${e}\n  actual   ${a}`);
    }
}

const dir = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const read = name => new TextDecoder().decode(Gio.File.new_for_path(`${dir}/fixtures/${name}`).load_contents(null)[1]);

// parseTags
const web = parseTags(read('tagged.container'));
eq(web, {
    name: 'Web (Caddy)', icon: 'network-server-symbolic', category: 'web',
    url: 'http://localhost:8088', order: 50, panel: false,
    description: 'DevStack demo web server (Caddy)',
}, 'parseTags: quadlet with all tags');
eq(parseTags(read('untagged.service')), null, 'parseTags: untagged returns null');
eq(parseTags(read('service-section-tag.service')), null, 'parseTags: tags outside [Unit] ignored');
eq(parseTags('[Unit]\nX-DevStack-Panel=yes\n').panel, true, 'parseTags: panel=yes');
eq(parseTags('[Unit]\nX-DevStack-Panel=no\n').panel, false, 'parseTags: panel=no');
eq(parseTags('[Unit]\nX-DevStack-Category=AI\n').category, 'ai', 'parseTags: category lowercased');
eq(parseTags('[Unit]\nx-devstack-icon=foo\n'), null, 'parseTags: key prefix is case-sensitive');
eq(parseTags('[Unit]\n# X-DevStack-Icon=foo\n'), null, 'parseTags: comments ignored');
eq(parseTags('[Unit]\nX-DevStack-Url=http://a/?x=1\n').url, 'http://a/?x=1', 'parseTags: "=" inside value kept');
eq(parseTags('[Unit]\nX-DevStack-Order=abc\n').order, 100, 'parseTags: bad order defaults');

// isCandidatePath
const env = {home: '/home/u', runtimeDir: '/run/user/1000'};
eq(isCandidatePath('/home/u/.config/systemd/user/a.service', env), true, 'candidate: home');
eq(isCandidatePath('/run/user/1000/systemd/generator/web.service', env), true, 'candidate: quadlet generator');
eq(isCandidatePath('/run/user/1000/systemd/generator.late/app-x@autostart.service', env), false, 'candidate: xdg autostart skipped');
eq(isCandidatePath('/usr/lib/systemd/user/dbus.service', env), false, 'candidate: vendor skipped');
eq(isCandidatePath('/etc/systemd/user/x.service', env), true, 'candidate: /etc');

// displayName / sort
eq(displayName('web.service', {name: null}), 'web', 'displayName: strips suffix');
eq(displayName('web.service', {name: 'Web'}), 'Web', 'displayName: tag wins');
const entries = [
    {name: 'z.service', tags: {category: 'web', order: 50}},
    {name: 'b.service', tags: {category: 'power', order: 20}},
    {name: 'a.service', tags: {category: 'power', order: 10}},
    {name: 'c.service', tags: {category: 'zzz', order: 1}},
];
eq(entries.sort(compareEntries).map(e => e.name), ['a.service', 'b.service', 'z.service', 'c.service'], 'compareEntries');

// aggregateStatus
eq(aggregateStatus(['inactive', 'inactive']), 'idle', 'status idle');
eq(aggregateStatus(['active', 'inactive']), 'ok', 'status ok');
eq(aggregateStatus(['active', 'activating']), 'busy', 'status busy');
eq(aggregateStatus(['active', 'activating', 'failed']), 'failed', 'status failed wins');

// format
eq(bytes(512), '512 B', 'bytes B');
eq(bytes(33955840), '32 MiB', 'bytes MiB');
eq(bytes(2 ** 64), null, 'bytes unset (UINT64_MAX as number)');
eq(bytes(18446744073709551615n), null, 'bytes unset (bigint)');
eq(duration(42), '42s', 'duration s');
eq(duration(3 * 3600 + 12 * 60), '3h 12m', 'duration h');
eq(duration(2 * 86400 + 4 * 3600), '2d 4h', 'duration d');
eq(uptimeSince(0, 1e12), null, 'uptime never');
eq(uptimeSince(1e12 - 90e6, 1e12), '1m', 'uptime 90s');
eq(cpuPercent(0, 1e9, 2e6), 50, 'cpu 0.5s over 2s = 50%');
eq(cpuPercent(null, 1e9, 2e6), null, 'cpu no previous sample');
eq(cpuPercent(0, 2 ** 64, 2e6), null, 'cpu unset');

print(`${passed} passed, ${failures} failed`);
System.exit(failures ? 1 : 0);
