const { pool } = require('../config/db.config');

/**
 * Plus Membership plan: one row (id = 1) in membership_plan.
 * price / duration_months are columns (used for billing); everything shown to customers lives in `content`.
 * Missing fields (or a missing table, before migration 017) fall back to DEFAULT_PLAN.
 */
const DEFAULT_PLAN = {
    price: 999,
    duration_months: 12,
    hero: {
        badge: 'PLUS MEMBERSHIP',
        title: 'join us to use our services',
        subtitle: 'Subscribe to InfraMart Plus membership to unlock verified contractors, direct booking, and end-to-end project management.',
        cta_label: 'Join Membership',
        assurance_label: 'Verified Solutions'
    },
    header: {
        title: 'InfraMart Plus',
        badge: 'MEMBERSHIP',
        subtitle: 'Unlock direct booking & verified contractors for all services'
    },
    card: {
        name: 'Annual Plus Pass',
        tagline: 'UNLIMITED ACCESS & PRIORITY BOOKINGS',
        period_label: 'per year',
        features: [
            { title: 'Select & Book Any Verified Vendor', description: 'Access contractors, plumbers, electricians, painters, and site teams.' },
            { title: 'Dedicated Site Supervisor', description: 'Milestone quality inspections & sequence tracking.' },
            { title: 'Zero Platform Convenience Fees', description: 'Free quotations and no surprise service markups.' },
            { title: 'Live Project WhatsApp Group & Project Discussions', description: 'Direct connection with assigned artisans.' }
        ]
    },
    summary: {
        line_label: 'InfraMart Annual Plus Membership',
        gst_percent: 18,
        setup_fee_label: 'Activation & Setup Fee',
        setup_fee_value: 'FREE (Promo)',
        pay_button_suffix: '& Activate Plus'
    }
};

const LIMITS = { price: [1, 1000000], duration_months: [1, 60], gst_percent: [0, 28], features: 10 };

const text = (value, fallback, max) => {
    if (value === undefined || value === null) return fallback;
    return String(value).trim().slice(0, max);
};

const num = (value, fallback, [min, max], label) => {
    if (value === undefined || value === null || value === '') return fallback;
    const n = Number(value);
    if (!Number.isFinite(n) || n < min || n > max) {
        const err = new Error(`${label} must be between ${min} and ${max}.`);
        err.statusCode = 400;
        throw err;
    }
    return n;
};

/** Merge stored values over the defaults, so older rows keep working when fields are added. */
function merge(stored = {}) {
    const d = DEFAULT_PLAN;
    const s = stored || {};
    const features = Array.isArray(s.card?.features) ? s.card.features : d.card.features;
    return {
        price: Number(s.price ?? d.price),
        duration_months: Number(s.duration_months ?? d.duration_months),
        hero: { ...d.hero, ...(s.hero || {}) },
        header: { ...d.header, ...(s.header || {}) },
        card: { ...d.card, ...(s.card || {}), features: features.map(f => ({ title: f.title || '', description: f.description || '' })) },
        summary: { ...d.summary, ...(s.summary || {}) },
        updated_at: s.updated_at || null
    };
}

/** Validate and clean an admin update. Unknown fields are ignored. */
function sanitize(input = {}, current) {
    const c = current;
    const i = input || {};
    const features = Array.isArray(i.card?.features)
        ? i.card.features
            .map(f => ({ title: text(f?.title, '', 120), description: text(f?.description, '', 300) }))
            .filter(f => f.title || f.description)
            .slice(0, LIMITS.features)
        : c.card.features;

    const price = Math.round(num(i.price, c.price, LIMITS.price, 'Price') * 100) / 100;
    return {
        price,
        duration_months: Math.round(num(i.duration_months, c.duration_months, LIMITS.duration_months, 'Duration (months)')),
        hero: {
            badge: text(i.hero?.badge, c.hero.badge, 60),
            title: text(i.hero?.title, c.hero.title, 120),
            subtitle: text(i.hero?.subtitle, c.hero.subtitle, 400),
            cta_label: text(i.hero?.cta_label, c.hero.cta_label, 40),
            assurance_label: text(i.hero?.assurance_label, c.hero.assurance_label, 60)
        },
        header: {
            title: text(i.header?.title, c.header.title, 60),
            badge: text(i.header?.badge, c.header.badge, 30),
            subtitle: text(i.header?.subtitle, c.header.subtitle, 160)
        },
        card: {
            name: text(i.card?.name, c.card.name, 80),
            tagline: text(i.card?.tagline, c.card.tagline, 120),
            period_label: text(i.card?.period_label, c.card.period_label, 40),
            features
        },
        summary: {
            line_label: text(i.summary?.line_label, c.summary.line_label, 120),
            gst_percent: num(i.summary?.gst_percent, c.summary.gst_percent, LIMITS.gst_percent, 'GST %'),
            setup_fee_label: text(i.summary?.setup_fee_label, c.summary.setup_fee_label, 80),
            setup_fee_value: text(i.summary?.setup_fee_value, c.summary.setup_fee_value, 40),
            pay_button_suffix: text(i.summary?.pay_button_suffix, c.summary.pay_button_suffix, 60)
        }
    };
}

class MembershipPlanRepository {
    async get() {
        try {
            const [rows] = await pool.execute('SELECT price, duration_months, content, updated_at FROM membership_plan WHERE id = 1');
            if (!rows.length) return merge();
            const row = rows[0];
            const content = typeof row.content === 'string' ? JSON.parse(row.content || '{}') : (row.content || {});
            return merge({ ...content, price: row.price, duration_months: row.duration_months, updated_at: row.updated_at });
        } catch (err) {
            if (err.code === 'ER_NO_SUCH_TABLE') return merge(); // before migration 017
            throw err;
        }
    }

    async update(input, userId = null) {
        const clean = sanitize(input, await this.get());
        const { price, duration_months, ...content } = clean;
        await pool.execute(
            `INSERT INTO membership_plan (id, price, duration_months, content, updated_by) VALUES (1, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE price = VALUES(price), duration_months = VALUES(duration_months),
                                     content = VALUES(content), updated_by = VALUES(updated_by)`,
            [price, duration_months, JSON.stringify(content), userId]
        );
        return this.get();
    }
}

module.exports = new MembershipPlanRepository();
module.exports.DEFAULT_PLAN = DEFAULT_PLAN;
