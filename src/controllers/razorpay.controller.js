/**
 * Razorpay checkout for Plus Membership and product orders.
 *
 * Flow: app asks for a Razorpay order (amount decided here, never by the app) -> customer pays in
 * Razorpay Checkout -> app sends the signed result to /verify -> we check the signature, re-read the
 * order and payment from Razorpay, then activate the membership or mark the order paid.
 * The webhook does the same if the customer closes the app before /verify runs.
 */
const { pool } = require('../config/db.config');
const razorpay = require('../services/razorpay.service');
const orderRepository = require('../repositories/order.repository');
const userRepository = require('../repositories/user.repository');
const { sendSuccess } = require('../utils/response.helper');
const { AppError } = require('../middlewares/error.middleware');

const processed = new Set(); // Razorpay payment ids already applied (this process)

class RazorpayController {
    /** Public: is online payment available, and the publishable key id. */
    getConfig = async (req, res, next) => {
        try {
            const plan = await razorpay.membershipPlan();
            sendSuccess(res, 'Payment configuration', {
                enabled: razorpay.isLive(),
                keyId: razorpay.isLive() ? razorpay.keyId() : null,
                membershipPrice: plan.price
            });
        } catch (error) {
            next(error);
        }
    };

    /** Customer: create a Razorpay order for { purpose: 'membership' } or { purpose: 'order', order_id }. */
    createOrder = async (req, res, next) => {
        try {
            if (!razorpay.isLive()) return next(new AppError('Online payment is not enabled yet.', 503));
            const { purpose } = req.body || {};
            const user = req.user;

            let amountRupees, receipt, notes, description;
            if (purpose === 'membership') {
                // Price and duration from Admin > Membership Pricing; stored on the order so a later
                // price change never affects a payment that is already in progress.
                const plan = await razorpay.membershipPlan();
                amountRupees = plan.price;
                receipt = `plus_${user.id}_${Date.now()}`;
                notes = { purpose: 'membership', user_id: String(user.id), plan: 'annual_plus', duration_months: String(plan.duration_months) };
                description = `${plan.card.name || 'InfraMart Plus Membership'} (${plan.duration_months} months)`.slice(0, 255);
            } else if (purpose === 'order') {
                const order = await orderRepository.findById(req.body.order_id);
                if (!order || Number(order.user_id) !== Number(user.id)) return next(new AppError('Order not found', 404));
                if (order.payment_status === 'paid') return next(new AppError('This order is already paid.', 400));
                if (order.order_status === 'cancelled') return next(new AppError('This order was cancelled.', 400));
                amountRupees = Number(order.total_amount);
                receipt = `order_${order.order_no}`;
                notes = { purpose: 'order', user_id: String(user.id), order_id: String(order.id), order_no: order.order_no };
                description = `InfraMart order #${order.order_no}`;
            } else {
                return next(new AppError('Unknown payment purpose', 400));
            }

            const amount = razorpay.toPaise(amountRupees);
            if (!(amount >= 100)) return next(new AppError('Amount must be at least ₹1.', 400));

            const rzpOrder = await razorpay.createOrder(amount, receipt, notes);
            sendSuccess(res, 'Payment order created', {
                key_id: razorpay.keyId(),
                razorpay_order_id: rzpOrder.id,
                amount: rzpOrder.amount,
                currency: rzpOrder.currency || 'INR',
                name: 'InfraMart',
                description,
                prefill: { name: user.name || '', contact: user.mobile || '', email: user.email || '' },
                notes
            }, 201);
        } catch (error) {
            if (error.razorpay !== undefined || error.statusCode >= 400) {
                console.error('Razorpay create order failed:', error.message);
                return next(new AppError('Could not start the payment. Please try again.', 502));
            }
            next(error);
        }
    };

    /** Customer: confirm the payment returned by Razorpay Checkout. */
    verify = async (req, res, next) => {
        try {
            if (!razorpay.isLive()) return next(new AppError('Online payment is not enabled yet.', 503));
            const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
            if (!razorpay.isValidPaymentSignature(razorpay_order_id, razorpay_payment_id, razorpay_signature)) {
                return next(new AppError('Payment could not be verified.', 400));
            }
            const result = await this.applyPayment(razorpay_order_id, razorpay_payment_id, req.user.id);
            sendSuccess(res, result.message, result.data);
        } catch (error) {
            if (error instanceof AppError) return next(error);
            console.error('Razorpay verify failed:', error.message);
            next(new AppError('Payment received but confirmation is delayed. It will update automatically shortly.', 502));
        }
    };

    /** Razorpay webhook (payment.captured / order.paid). */
    webhook = async (req, res) => {
        try {
            const signature = req.headers['x-razorpay-signature'];
            if (!razorpay.isLive() || !razorpay.isValidWebhookSignature(req.rawBody, signature)) {
                return res.status(400).json({ status: 'error', message: 'Invalid signature' });
            }
            const event = req.body?.event;
            const payment = req.body?.payload?.payment?.entity;
            if ((event === 'payment.captured' || event === 'order.paid') && payment?.order_id && payment?.id) {
                await this.applyPayment(payment.order_id, payment.id, null).catch(err => {
                    console.error('Razorpay webhook apply failed:', err.message);
                });
            }
            res.json({ status: 'ok' });
        } catch (err) {
            console.error('Razorpay webhook error:', err.message);
            res.json({ status: 'ok' });
        }
    };

    /**
     * Check the payment against Razorpay and apply it once.
     * expectedUserId: the logged-in customer (null for webhooks).
     */
    async applyPayment(rzpOrderId, rzpPaymentId, expectedUserId) {
        const [rzpOrder, payment] = await Promise.all([razorpay.fetchOrder(rzpOrderId), razorpay.fetchPayment(rzpPaymentId)]);
        const notes = rzpOrder.notes || {};

        if (payment.order_id !== rzpOrder.id || Number(payment.amount) !== Number(rzpOrder.amount)) {
            throw new AppError('Payment details do not match this order.', 400);
        }
        if (expectedUserId && String(notes.user_id) !== String(expectedUserId)) {
            throw new AppError('This payment belongs to another account.', 403);
        }
        if (payment.status === 'authorized') {
            await razorpay.capturePayment(payment.id, payment.amount);
            payment.status = 'captured';
        }
        if (payment.status !== 'captured') {
            throw new AppError('Payment was not completed.', 400);
        }

        const already = processed.has(payment.id) || await this.isRecorded(payment.id);
        const gateway = { razorpay_order_id: rzpOrder.id, razorpay_payment_id: payment.id, method: payment.method, amount: payment.amount / 100, email: payment.email, contact: payment.contact };

        if (notes.purpose === 'membership') {
            if (!already) {
                // Duration paid for (older orders without it were 12 months)
                const months = Math.min(60, Math.max(1, parseInt(notes.duration_months, 10) || 12));
                await pool.execute(
                    `UPDATE users SET is_plus_member = 1, plus_membership_plan = ?,
                         plus_membership_expiry = DATE_ADD(GREATEST(NOW(), COALESCE(plus_membership_expiry, NOW())), INTERVAL ? MONTH),
                         updated_at = NOW()
                     WHERE id = ?`,
                    [notes.plan || 'annual_plus', months, notes.user_id]
                );
                await this.record('membership', notes.user_id, notes.user_id, payment, gateway);
                processed.add(payment.id);
            }
            const user = await userRepository.findById(notes.user_id);
            if (user) delete user.password;
            return {
                message: 'Payment successful. Your Plus Membership is active.',
                data: { purpose: 'membership', user, membership: { status: 'active', plan: notes.plan || 'annual_plus', payment_id: payment.id, amount: payment.amount / 100, expiry: user?.plus_membership_expiry } }
            };
        }

        if (notes.purpose === 'order') {
            if (!already) {
                await pool.execute(
                    `UPDATE orders SET payment_status = 'paid',
                         order_status = IF(order_status = 'pending', 'confirmed', order_status), updated_at = NOW()
                     WHERE id = ?`,
                    [notes.order_id]
                );
                await this.record('order', notes.order_id, notes.user_id, payment, gateway);
                processed.add(payment.id);
            }
            return { message: 'Payment successful.', data: { purpose: 'order', order_id: Number(notes.order_id), order_no: notes.order_no, payment_id: payment.id, amount: payment.amount / 100 } };
        }

        throw new AppError('Unknown payment.', 400);
    }

    async isRecorded(paymentId) {
        const [rows] = await pool.execute("SELECT id FROM payments WHERE transaction_id = ? AND status = 'paid' LIMIT 1", [paymentId]);
        return rows.length > 0;
    }

    /** Payment history row (membership rows need migration 016; skipped quietly before that). */
    async record(referenceType, referenceId, userId, payment, gateway) {
        try {
            await pool.execute(
                "INSERT INTO payments (transaction_id, reference_type, reference_id, user_id, payment_method, amount, status, gateway_response) VALUES (?, ?, ?, ?, ?, ?, 'paid', ?)",
                [payment.id, referenceType, referenceId, userId, `razorpay_${payment.method || 'online'}`, payment.amount / 100, JSON.stringify(gateway)]
            );
        } catch (err) {
            console.warn(`Payment ${payment.id} applied but not logged in payments (${err.code || err.message})`);
        }
    }
}

module.exports = new RazorpayController();
