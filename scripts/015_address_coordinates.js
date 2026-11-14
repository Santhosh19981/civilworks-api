/**
 * Migration 015: exact site location for addresses (pinned on Google Maps at checkout).
 *
 * Adds nullable latitude/longitude to addresses. Additive and safe to run more than once.
 * Run: node scripts/015_address_coordinates.js
 */
const { pool } = require('../src/config/db.config');

async function migrate() {
    console.log('--- Migration 015: address coordinates ---');
    const conn = await pool.getConnection();
    try {
        const [cols] = await conn.query('SHOW COLUMNS FROM addresses');
        const names = cols.map(c => c.Field);
        if (!names.includes('latitude')) {
            await conn.query('ALTER TABLE addresses ADD COLUMN latitude DECIMAL(10,7) NULL');
            console.log('Added addresses.latitude');
        }
        if (!names.includes('longitude')) {
            await conn.query('ALTER TABLE addresses ADD COLUMN longitude DECIMAL(10,7) NULL');
            console.log('Added addresses.longitude');
        }
        console.log('Migration 015 complete!');
    } catch (err) {
        console.error('Migration error:', err);
        process.exitCode = 1;
    } finally {
        conn.release();
        await pool.end();
    }
}

migrate();
