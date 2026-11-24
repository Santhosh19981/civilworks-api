/**
 * Razorpay payments (orders API + signature checks).
 *
 * Live mode needs, in .env:
 *   RAZORPAY_KEY_ID=rzp_test_... or rzp_live_...
 *   RAZORPAY_KEY_SECRET=...
 * Optional:
 *   RAZORPAY_WEBHOOK_SECRET=...   (Razorpay Dashboard > Webhooks; confirms payments even if the customer closes the app)
 *
 * The Plus Membership price comes from the membership_plan table (Admin > Membership Pricing).
 *
 * Without the keys the existing demo flows keep working.
 */
const https = require('https');
const crypto = require('crypto');

class RazorpayService {
    isLive() {
        return !!process.env.RAZORPAY_KEY_ID && !!process.env.RAZORPAY_KEY_SECRET;
    }

    keyId() {
        return process.env.RAZORPAY_KEY_ID || null;
    }

    /** Current Plus Membership plan (price in rupees, duration_months, display texts). */
    membershipPlan() {
        return require('../repositories/membership-plan.repository').get();
    }

    /** Rupees to paise, without floating point surprises. */
    toPaise(rupees) {
        return Math.round(Number(rupees) * 100);
    }

    createOrder(amountPaise, receipt, notes = {}) {
        return this.request('POST', '/v1/orders', {
            amount: amountPaise,
            currency: 'INR',
            receipt: String(receipt).slice(0, 40),
            notes
        });
    }

    fetchOrder(orderId) {
        return this.request('GET', `/v1/orders/${encodeURIComponent(orderId)}`);
    }

    fetchPayment(paymentId) {
        return this.request('GET', `/v1/payments/${encodeURIComponent(paymentId)}`);
    }

    capturePayment(paymentId, amountPaise) {
        return this.request('POST', `/v1/payments/${encodeURIComponent(paymentId)}/capture`, { amount: amountPaise, currency: 'INR' });
    }

    /** Checkout handler signature: HMAC-SHA256(order_id|payment_id, key secret). */
    isValidPaymentSignature(orderId, paymentId, signature) {
        if (!orderId || !paymentId || !signature) return false;
        const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET || '')
            .update(`${orderId}|${paymentId}`).digest('hex');
        return this.safeEqual(expected, String(signature));
    }

    /** Webhook signature: HMAC-SHA256(raw body, webhook secret). */
    isValidWebhookSignature(rawBody, signature) {
        const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
        if (!secret || !rawBody || !signature) return false;
        const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
        return this.safeEqual(expected, String(signature));
    }

    safeEqual(a, b) {
        const x = Buffer.from(a);
        const y = Buffer.from(b);
        return x.length === y.length && crypto.timingSafeEqual(x, y);
    }

    request(method, path, body = null) {
        return new Promise((resolve, reject) => {
            const payload = body ? JSON.stringify(body) : null;
            const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
            const req = https.request({
                host: 'api.razorpay.com', path, method, timeout: 15000,
                headers: {
                    authorization: `Basic ${auth}`,
                    accept: 'application/json',
                    ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {})
                }
            }, res => {
                let data = '';
                res.on('data', c => { data += c; });
                res.on('end', () => {
                    let json = null;
                    try { json = JSON.parse(data); } catch (e) { /* not JSON */ }
                    if (res.statusCode >= 200 && res.statusCode < 300 && json) return resolve(json);
                    const err = new Error(json?.error?.description || `Razorpay HTTP ${res.statusCode}`);
                    err.statusCode = res.statusCode;
                    err.razorpay = json?.error || null;
                    reject(err);
                });
            });
            req.on('timeout', () => req.destroy(new Error('Razorpay request timed out')));
            req.on('error', reject);
            if (payload) req.write(payload);
            req.end();
        });
    }
}

module.exports = new RazorpayService();
