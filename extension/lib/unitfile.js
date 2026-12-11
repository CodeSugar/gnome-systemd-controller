// Pure helpers for the X-DevStack-* tag convention. No Gio, no Shell.

export const TAG_PREFIX = 'X-DevStack-';

/** Category display order; unknown categories sort after these, alphabetically. */
export const CATEGORY_ORDER = ['power', 'web', 'ide', 'ai', 'net', 'db', 'other'];

export const CATEGORY_LABELS = {
    power: 'Power',
    web: 'Web',
    ide: 'Editors',
    ai: 'AI',
    net: 'Network',
    db: 'Databases',
    other: 'Other',
    profile: 'Profiles',
};

/**
 * Parse the [Unit] section of a systemd unit (or quadlet) file.
 * Returns null when the file carries no X-DevStack-* key.
 *
 * @param {string} text file contents
 * @returns {null | {name: string?, icon: string?, category: string, url: string?,
 *           order: number, panel: boolean, description: string?}}
 */
export function parseTags(text) {
    let section = null;
    let description = null;
    const tags = {};
    let tagged = false;

    for (let raw of text.split('\n')) {
        const line = raw.trim();
        if (!line || line.startsWith('#') || line.startsWith(';'))
            continue;
        if (line.startsWith('[') && line.endsWith(']')) {
            section = line.slice(1, -1);
            continue;
        }
        if (section !== 'Unit')
            continue;
        const eq = line.indexOf('=');
        if (eq < 0)
            continue;
        const key = line.slice(0, eq).trim();
        const value = line.slice(eq + 1).trim();
        if (key === 'Description') {
            description = value;
        } else if (key.startsWith(TAG_PREFIX)) {
            tagged = true;
            tags[key.slice(TAG_PREFIX.length).toLowerCase()] = value;
        }
    }

    if (!tagged)
        return null;

    const order = Number.parseInt(tags.order ?? '', 10);
    return {
        name: tags.name || null,
        icon: tags.icon || null,
        category: (tags.category || 'other').toLowerCase(),
        url: tags.url || null,
        order: Number.isFinite(order) ? order : 100,
        panel: /^(1|yes|true|on)$/i.test(tags.panel ?? ''),
        description,
    };
}

/** Tags for a unit that is pinned in settings but carries no tags itself. */
export function pinnedTags(description = null) {
    return {name: null, icon: null, category: 'other', url: null, order: 1000, panel: false, description};
}

/**
 * Whether a unit file path may hold user-defined DevStack units. Vendor units
 * (/usr, /lib) and XDG-autostart units (generator.late) are skipped so that
 * discovery reads only a handful of files.
 */
export function isCandidatePath(path, {home, runtimeDir}) {
    if (!path)
        return false;
    if (path.startsWith(`${home}/`))
        return true;
    if (path.startsWith('/etc/systemd/user/'))
        return true;
    if (runtimeDir && path.startsWith(`${runtimeDir}/systemd/generator/`))
        return true;
    return false;
}

export function basename(path) {
    return path.slice(path.lastIndexOf('/') + 1);
}

/** Friendly display name for a unit: tag name, else unit name without suffix. */
export function displayName(unitName, tags) {
    if (tags?.name)
        return tags.name;
    return unitName.replace(/\.(service|target)$/, '');
}

function categoryRank(category) {
    const i = CATEGORY_ORDER.indexOf(category);
    return i < 0 ? CATEGORY_ORDER.length : i;
}

/** Sort comparator for {name, tags} entries: category, then order, then name. */
export function compareEntries(a, b) {
    return categoryRank(a.tags.category) - categoryRank(b.tags.category) ||
        a.tags.category.localeCompare(b.tags.category) ||
        a.tags.order - b.tags.order ||
        displayName(a.name, a.tags).localeCompare(displayName(b.name, b.tags));
}

/**
 * Aggregate traffic-light status for a set of unit ActiveStates.
 * Only units that are not inactive count: a stopped unit is not a problem.
 * @returns {'failed'|'busy'|'ok'|'idle'}
 */
export function aggregateStatus(states) {
    let anyActive = false;
    let busy = false;
    for (const s of states) {
        if (s === 'failed')
            return 'failed';
        if (s === 'activating' || s === 'deactivating' || s === 'reloading' || s === 'refreshing')
            busy = true;
        else if (s === 'active')
            anyActive = true;
    }
    if (busy)
        return 'busy';
    return anyActive ? 'ok' : 'idle';
}
