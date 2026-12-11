// Small formatting helpers (pure).

const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
const U64_MAX = 18446744073709551615n;

/** Human-readable byte size. Returns null for systemd's "unset" (UINT64_MAX). */
export function bytes(value) {
    if (value === null || value === undefined)
        return null;
    if (typeof value === 'bigint') {
        if (value === U64_MAX)
            return null;
        value = Number(value);
    }
    if (!Number.isFinite(value) || value < 0 || value >= 2 ** 63)
        return null;
    let i = 0;
    while (value >= 1024 && i < UNITS.length - 1) {
        value /= 1024;
        i++;
    }
    return i === 0 ? `${value} ${UNITS[i]}` : `${value.toFixed(value < 10 ? 1 : 0)} ${UNITS[i]}`;
}

/** Compact duration: 42s, 7m, 3h 12m, 2d 4h. */
export function duration(seconds) {
    seconds = Math.max(0, Math.floor(seconds));
    if (seconds < 60)
        return `${seconds}s`;
    if (seconds < 3600)
        return `${Math.floor(seconds / 60)}m`;
    if (seconds < 86400)
        return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
    return `${Math.floor(seconds / 86400)}d ${Math.floor(seconds % 86400 / 3600)}h`;
}

/** Uptime from a systemd realtime timestamp in microseconds (0 = never). */
export function uptimeSince(timestampUs, nowUs) {
    const ts = Number(timestampUs ?? 0);
    if (!ts)
        return null;
    return duration((nowUs - ts) / 1e6);
}

/** CPU percent from two CPUUsageNSec samples taken intervalUs apart. */
export function cpuPercent(prevNs, curNs, intervalUs) {
    if (prevNs === null || prevNs === undefined || curNs === null || curNs === undefined || intervalUs <= 0)
        return null;
    const p = Number(prevNs), c = Number(curNs);
    if (!Number.isFinite(p) || !Number.isFinite(c) || c < p || c >= 2 ** 63)
        return null;
    return ((c - p) / 1000) / intervalUs * 100;
}
