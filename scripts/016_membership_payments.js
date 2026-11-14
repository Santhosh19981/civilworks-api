/**
 * Migration 016: allow Plus Membership payments in the payments history.
 *
 * Adds 'membership' to payments.reference_type. Additive and safe to run more than once.
 * Razorpay membership payments work without it; they just aren't listed in payments until it runs.
 * Run: node scripts/016_membership_payments.js
 */
const { pool } = require('../src/config/db.config');

async function migrate() {
    console.log('--- Migration 016: membership payments ---');
    const conn = await pool.getConnection();
    try {
        const [cols] = await conn.query("SHOW COLUMNS FROM payments LIKE 'reference_type'");
        if (!String(cols[0].Type).includes("'membership'")) {
            await conn.query("ALTER TABLE payments MODIFY COLUMN reference_type ENUM('order','rental','helper','membership') NOT NULL");
            console.log("Added 'membership' to payments.reference_type");
        } else {
            console.log("payments.reference_type already includes 'membership'.");
        }
        console.log('Migration 016 complete!');
    } catch (err) {
        console.error('Migration error:', err);
        process.exitCode = 1;
    } finally {
        conn.release();
        await pool.end();
    }
}

migrate();
