const { pool } = require('../config/db.config');

class PaymentRepository {
    async create(paymentData) {
        const { transaction_id, reference_type, reference_id, user_id, payment_method, amount, status = 'pending' } = paymentData;
        const [result] = await pool.execute(
            'INSERT INTO payments (transaction_id, reference_type, reference_id, user_id, payment_method, amount, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [transaction_id, reference_type, reference_id, user_id, payment_method, amount, status]
        );
        return result.insertId;
    }

    async findById(id) {
        const [rows] = await pool.execute('SELECT p.*, u.name as user_name FROM payments p JOIN users u ON p.user_id = u.id WHERE p.id = ?', [id]);
        return rows[0];
    }

    /**
     * Admin payment history (orders, rentals, helpers and Plus memberships).
     * Filters: status, type (reference_type), user_id, search (transaction id, customer name/mobile, order no).
     */
    async findAll(filters = {}, page = 1, limit = 10) {
        page = Math.max(1, parseInt(page) || 1);
        limit = Math.min(100, Math.max(1, parseInt(limit) || 10));
        const offset = (page - 1) * limit;

        const from = `FROM payments p
             LEFT JOIN users u ON p.user_id = u.id
             LEFT JOIN orders o ON p.reference_type = 'order' AND o.id = p.reference_id`;
        const conditions = [];
        const params = [];

        if (filters.status) {
            conditions.push('p.status = ?');
            params.push(filters.status);
        }
        if (filters.type) {
            conditions.push('p.reference_type = ?');
            params.push(filters.type);
        }
        if (filters.user_id) {
            conditions.push('p.user_id = ?');
            params.push(String(parseInt(filters.user_id) || 0));
        }
        if (filters.search && String(filters.search).trim()) {
            const term = `%${String(filters.search).trim()}%`;
            conditions.push('(p.transaction_id LIKE ? OR u.name LIKE ? OR u.mobile LIKE ? OR o.order_no LIKE ?)');
            params.push(term, term, term, term);
        }
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

        const [[{ total }]] = await pool.execute(`SELECT COUNT(*) as total ${from} ${where}`, params);

        const [rows] = await pool.execute(
            `SELECT p.id, p.transaction_id, p.reference_type, p.reference_id, p.user_id, p.payment_method,
                    p.amount, p.status, p.created_at,
                    u.name as user_name, u.mobile as user_mobile, o.order_no
             ${from} ${where}
             ORDER BY p.created_at DESC, p.id DESC LIMIT ? OFFSET ?`,
            [...params, limit.toString(), offset.toString()]
        );

        return {
            data: rows,
            pagination: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit)
            }
        };
    }

    async updateStatus(id, status, gatewayResponse = null) {
        const [result] = await pool.execute(
            'UPDATE payments SET status = ?, gateway_response = ? WHERE id = ?',
            [status, gatewayResponse ? JSON.stringify(gatewayResponse) : null, id]
        );
        return result.affectedRows > 0;
    }
}

module.exports = new PaymentRepository();
