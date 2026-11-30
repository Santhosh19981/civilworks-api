/**
 * Migration 017: editable Plus Membership plan (price, duration and all customer-facing texts).
 *
 * Creates membership_plan with a single row (id = 1) holding the defaults that were hard-coded before.
 * Additive and safe to run more than once: an existing row is never overwritten.
 * Run: node scripts/017_membership_plan.js
 */
const { pool } = require('../src/config/db.config');
const { DEFAULT_PLAN } = require('../src/repositories/membership-plan.repository');

async function migrate() {
    console.log('--- Migration 017: membership plan ---');
    const conn = await pool.getConnection();
    try {
        await conn.query(`
            CREATE TABLE IF NOT EXISTS membership_plan (
                id INT PRIMARY KEY,
                price DECIMAL(10,2) NOT NULL,
                duration_months INT NOT NULL DEFAULT 12,
                content JSON NULL,
                updated_by INT NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            )
        `);
        console.log('membership_plan table ready.');

        const [rows] = await conn.query('SELECT id FROM membership_plan WHERE id = 1');
        if (!rows.length) {
            const envPrice = Number(process.env.PLUS_MEMBERSHIP_PRICE);
            const price = Number.isFinite(envPrice) && envPrice > 0 ? envPrice : DEFAULT_PLAN.price;
            const { price: _p, duration_months, ...content } = DEFAULT_PLAN;
            await conn.query(
                'INSERT INTO membership_plan (id, price, duration_months, content) VALUES (1, ?, ?, ?)',
                [price, duration_months, JSON.stringify(content)]
            );
            console.log(`Inserted default plan (₹${price}, ${duration_months} months).`);
        } else {
            console.log('Plan row already exists, left unchanged.');
        }
        console.log('Migration 017 complete!');
    } catch (err) {
        console.error('Migration error:', err);
        process.exitCode = 1;
    } finally {
        conn.release();
        await pool.end();
    }
}

migrate().then(() => process.exit());
