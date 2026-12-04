/**
 * Admin header tools: the notification bell feed and the global search.
 *
 * The feed is built from data that already exists (orders, vendor responses, payments, sign-ups),
 * written for admins, so nothing has to change in the order, vendor or payment flows.
 * Both only return what the logged-in staff member has permission to see.
 */
const { pool } = require('../config/db.config');
const { sendSuccess } = require('../utils/response.helper');
const { AppError } = require('../middlewares/error.middleware');

const FEED_LIMIT = 40;
const PER_SOURCE = 30;
const SEARCH_PER_GROUP = 5;

const rupees = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const who = (name, mobile) => (name && mobile ? `${name} (${mobile})` : name || mobile || 'A customer');

/** Same rule as the admin sidebar: admins see everything, staff need the module permission. */
function canSee(user, ...modules) {
    if (user.role === 'super_admin' || user.role === 'admin') return true;
    const perms = String(user.permissions || '').split(',').map(p => p.trim());
    return perms.includes('all') || modules.some(m => perms.includes(m));
}

/** Staff only: customers and vendors never reach these routes. */
function assertStaff(req) {
    if (!req.user || req.user.vendor_id || req.user.role === 'vendor' || req.user.role === 'customer') {
        throw new AppError('You do not have permission to access this resource', 403);
    }
}

class AdminToolsController {
    /** GET /admin/notifications -> newest admin events first. */
    notifications = async (req, res, next) => {
        try {
            assertStaff(req);
            const user = req.user;
            const items = [];
            const svc = `COALESCE(NULLIF(os.service_name, ''), sc.name, 'a service')`;

            if (canSee(user, 'orders')) {
                const [orders] = await pool.query(
                    `SELECT o.id, o.order_no, o.order_type, o.total_amount, o.created_at, u.name, u.mobile
                     FROM orders o LEFT JOIN users u ON u.id = o.user_id
                     ORDER BY o.created_at DESC LIMIT ?`, [PER_SOURCE]);
                for (const o of orders) {
                    items.push({
                        key: `order-${o.id}`, kind: 'new_order', created_at: o.created_at,
                        title: `New ${o.order_type || ''} order #${o.order_no}`.replace('  ', ' '),
                        message: `${who(o.name, o.mobile)} placed an order worth ${rupees(o.total_amount)}.`,
                        link: `/orders/${o.id}`
                    });
                }

                // Vendor responses and work updates, from the events already recorded for customers/vendors
                const [events] = await pool.query(
                    `SELECT n.id, n.type, n.created_at, o.id AS order_id, o.order_no, ${svc} AS service, v.name AS vendor
                     FROM notifications n
                     JOIN orders o ON o.id = n.order_id
                     LEFT JOIN order_services os ON os.id = n.service_id
                     LEFT JOIN subcategories sc ON sc.id = os.subcategory_id
                     LEFT JOIN vendors v ON v.id = COALESCE(n.vendor_id, os.vendor_id)
                     WHERE (n.target_type = 'customer' AND n.type IN ('vendor_accepted', 'completion_request'))
                        OR (n.target_type = 'vendor' AND n.type IN ('work_completed', 'service_removed'))
                     ORDER BY n.created_at DESC LIMIT ?`, [PER_SOURCE]);
                for (const e of events) {
                    const vendor = e.vendor || 'The vendor';
                    const text = {
                        vendor_accepted: [`Vendor accepted: ${e.service}`, `${vendor} accepted ${e.service} on order #${e.order_no}.`],
                        completion_request: [`Work awaiting approval: ${e.service}`, `${vendor} finished ${e.service} on order #${e.order_no}. Waiting for the customer to approve.`],
                        work_completed: [`Service completed: ${e.service}`, `The customer accepted ${vendor}'s work for ${e.service} on order #${e.order_no}.`],
                        service_removed: [`Service removed: ${e.service}`, `The customer removed ${e.service} from order #${e.order_no}.`]
                    }[e.type];
                    items.push({ key: `event-${e.id}`, kind: e.type, created_at: e.created_at, title: text[0], message: text[1], link: `/orders/${e.order_id}` });
                }

                const [rejections] = await pool.query(
                    `SELECT r.id, r.created_at, o.id AS order_id, o.order_no, ${svc} AS service, v.name AS vendor
                     FROM order_service_rejections r
                     JOIN order_services os ON os.id = r.order_service_id
                     JOIN orders o ON o.id = os.order_id
                     LEFT JOIN subcategories sc ON sc.id = os.subcategory_id
                     LEFT JOIN vendors v ON v.id = r.vendor_id
                     ORDER BY r.created_at DESC LIMIT ?`, [PER_SOURCE]);
                for (const r of rejections) {
                    items.push({
                        key: `rejection-${r.id}`, kind: 'vendor_rejected', created_at: r.created_at,
                        title: `Vendor declined: ${r.service}`,
                        message: `${r.vendor || 'A vendor'} declined ${r.service} on order #${r.order_no}. The customer needs to choose another vendor.`,
                        link: `/orders/${r.order_id}`
                    });
                }
            }

            if (canSee(user, 'payments', 'members', 'customers')) {
                const [payments] = await pool.query(
                    `SELECT p.id, p.reference_type, p.reference_id, p.amount, p.created_at, u.name, u.mobile
                     FROM payments p LEFT JOIN users u ON u.id = p.user_id
                     WHERE p.status = 'paid'
                     ORDER BY p.created_at DESC LIMIT ?`, [PER_SOURCE]);
                for (const p of payments) {
                    const membership = p.reference_type === 'membership';
                    items.push({
                        key: `payment-${p.id}`, kind: membership ? 'membership' : 'payment', created_at: p.created_at,
                        title: membership ? 'New Plus membership' : 'Payment received',
                        message: membership
                            ? `${who(p.name, p.mobile)} bought Plus Membership for ${rupees(p.amount)}.`
                            : `${who(p.name, p.mobile)} paid ${rupees(p.amount)} online.`,
                        link: membership || !p.reference_id ? '/payments' : `/orders/${p.reference_id}`
                    });
                }
            }

            if (canSee(user, 'customers')) {
                const [customers] = await pool.query(
                    `SELECT u.id, u.name, u.mobile, u.created_at FROM users u JOIN roles r ON r.id = u.role_id
                     WHERE r.name = 'customer' ORDER BY u.created_at DESC LIMIT ?`, [PER_SOURCE]);
                for (const c of customers) {
                    items.push({
                        key: `customer-${c.id}`, kind: 'new_customer', created_at: c.created_at,
                        title: 'New customer signed up',
                        message: `${who(c.name, c.mobile)} created an account.`,
                        link: `/customers?search=${encodeURIComponent(c.mobile || c.name || '')}`
                    });
                }
            }

            items.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
            sendSuccess(res, 'Admin notifications', items.slice(0, FEED_LIMIT));
        } catch (error) {
            next(error);
        }
    };

    /** GET /admin/search?q= -> up to 5 matches per module, grouped. */
    search = async (req, res, next) => {
        try {
            assertStaff(req);
            const q = String(req.query.q || '').trim().slice(0, 60);
            if (q.length < 2) return sendSuccess(res, 'Search results', []);
            const like = `%${q.replace(/[\\%_]/g, m => '\\' + m)}%`;
            const user = req.user;
            const groups = [];

            const run = async (module, permission, label, sql, params, map) => {
                if (!canSee(user, ...[].concat(permission))) return;
                const [rows] = await pool.query(sql, [...params, SEARCH_PER_GROUP]);
                if (rows.length) groups.push({ module, label, items: rows.map(map) });
            };
            const list = (path, term) => `${path}?search=${encodeURIComponent(term)}`;

            await run('orders', 'orders', 'Orders',
                `SELECT o.id, o.order_no, o.order_type, o.total_amount, o.order_status, u.name, u.mobile
                 FROM orders o LEFT JOIN users u ON u.id = o.user_id
                 WHERE o.order_no LIKE ? OR o.project_name LIKE ? OR u.name LIKE ? OR u.mobile LIKE ?
                 ORDER BY o.created_at DESC LIMIT ?`, [like, like, like, like],
                r => ({ title: `#${r.order_no}`, subtitle: `${r.order_type} · ${rupees(r.total_amount)} · ${who(r.name, r.mobile)} · ${r.order_status}`, link: `/orders/${r.id}` }));

            await run('customers', 'customers', 'Customers',
                `SELECT u.id, u.name, u.mobile, u.email, u.is_plus_member FROM users u JOIN roles r ON r.id = u.role_id
                 WHERE r.name = 'customer' AND (u.name LIKE ? OR u.mobile LIKE ? OR u.email LIKE ?)
                 ORDER BY u.created_at DESC LIMIT ?`, [like, like, like],
                r => ({ title: r.name || r.mobile, subtitle: [r.mobile, r.email, r.is_plus_member ? 'Plus member' : null].filter(Boolean).join(' · '), link: list('/customers', r.mobile || r.name) }));

            await run('products', 'products', 'Products',
                `SELECT p.id, p.name, p.price, s.name AS sub, s.type, c.name AS cat FROM products p
                 LEFT JOIN subcategories s ON s.id = p.subcategory_id LEFT JOIN categories c ON c.id = p.category_id
                 WHERE p.name LIKE ? ORDER BY p.name LIMIT ?`, [like],
                r => ({ title: r.name, subtitle: [r.cat, r.sub, r.type, rupees(r.price)].filter(Boolean).join(' · '), link: `/products/edit/${r.id}` }));

            await run('vendors', 'helpers', 'Vendors',
                `SELECT id, name, mobile, email, status FROM vendors
                 WHERE name LIKE ? OR mobile LIKE ? OR email LIKE ? ORDER BY name LIMIT ?`, [like, like, like],
                r => ({ title: r.name, subtitle: [r.mobile, r.email, r.status].filter(Boolean).join(' · '), link: `/vendors/edit/${r.id}` }));

            await run('main_categories', 'categories', 'Main Categories',
                `SELECT id, name, status FROM main_categories WHERE name LIKE ? ORDER BY name LIMIT ?`, [like],
                r => ({ title: r.name, subtitle: r.status, link: '/main-categories' }));

            await run('categories', 'categories', 'Categories',
                `SELECT id, name, status FROM categories WHERE name LIKE ? ORDER BY name LIMIT ?`, [like],
                r => ({ title: r.name, subtitle: r.status, link: list('/categories', r.name) }));

            await run('subcategories', 'categories', 'Sub Categories',
                `SELECT s.id, s.name, s.type, c.name AS cat FROM subcategories s LEFT JOIN categories c ON c.id = s.category_id
                 WHERE s.name LIKE ? ORDER BY s.name LIMIT ?`, [like],
                r => ({ title: r.name, subtitle: [r.cat, r.type].filter(Boolean).join(' · '), link: list('/categories/subcategories', r.name) }));

            await run('units', 'products', 'Units',
                `SELECT id, name, unit_category FROM units WHERE name LIKE ? ORDER BY name LIMIT ?`, [like],
                r => ({ title: r.name, subtitle: String(r.unit_category || '').replace(/_/g, ' '), link: list('/units', r.name) }));

            await run('skills', 'categories', 'Skills',
                `SELECT id, name, status FROM skills WHERE name LIKE ? ORDER BY name LIMIT ?`, [like],
                r => ({ title: r.name, subtitle: r.status, link: list('/skills', r.name) }));

            await run('hero_ads', 'categories', 'Hero Ads',
                `SELECT id, title, tag, status FROM banners WHERE title LIKE ? OR tag LIKE ? OR subtitle LIKE ? ORDER BY sort_order, id LIMIT ?`, [like, like, like],
                r => ({ title: r.title || r.tag || `Ad #${r.id}`, subtitle: [r.tag, r.status].filter(Boolean).join(' · '), link: list('/advertisements', r.title || r.tag || '') }));

            await run('payments', 'payments', 'Payments',
                `SELECT p.id, p.transaction_id, p.reference_type, p.amount, u.name, u.mobile FROM payments p
                 LEFT JOIN users u ON u.id = p.user_id
                 WHERE p.transaction_id LIKE ? OR u.name LIKE ? OR u.mobile LIKE ?
                 ORDER BY p.created_at DESC LIMIT ?`, [like, like, like],
                r => ({ title: `${r.reference_type === 'membership' ? 'Plus membership' : 'Payment'} · ${rupees(r.amount)}`, subtitle: [who(r.name, r.mobile), r.transaction_id].filter(Boolean).join(' · '), link: list('/payments', r.transaction_id || r.mobile || '') }));

            await run('employees', 'employees', 'Employees',
                `SELECT u.id, u.name, u.email, u.mobile, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id
                 WHERE r.name <> 'customer' AND (u.name LIKE ? OR u.email LIKE ? OR u.mobile LIKE ?)
                 ORDER BY u.name LIMIT ?`, [like, like, like],
                r => ({ title: r.name || r.email, subtitle: [String(r.role || '').replace('_', ' '), r.email, r.mobile].filter(Boolean).join(' · '), link: `/employees/edit/${r.id}` }));

            sendSuccess(res, 'Search results', groups);
        } catch (error) {
            next(error);
        }
    };
}

module.exports = new AdminToolsController();
