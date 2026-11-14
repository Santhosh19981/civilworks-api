/**
 * Small cache of which optional columns exist, so new features can ship before their migration runs.
 */
const { pool } = require('../config/db.config');

const cache = new Map();

async function hasColumns(table, columns) {
    const key = `${table}:${columns.join(',')}`;
    if (cache.has(key)) return cache.get(key);
    try {
        const [rows] = await pool.query(`SHOW COLUMNS FROM \`${table.replace(/`/g, '')}\``);
        const names = new Set(rows.map(r => r.Field));
        const ok = columns.every(c => names.has(c));
        // Remember a "yes" forever; re-check a "no" after a minute so a migration is picked up without a restart
        cache.set(key, ok);
        if (!ok) setTimeout(() => cache.delete(key), 60 * 1000).unref?.();
        return ok;
    } catch (err) {
        return false;
    }
}

/** Valid latitude/longitude pair, or null. */
function cleanCoordinates(lat, lng) {
    const la = Number(lat);
    const lo = Number(lng);
    if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') return null;
    if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) return null;
    return { latitude: Math.round(la * 1e7) / 1e7, longitude: Math.round(lo * 1e7) / 1e7 };
}

module.exports = { hasColumns, cleanCoordinates };
