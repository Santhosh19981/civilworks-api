/**
 * Mobile OTP: MSG91 when configured, otherwise the existing demo behaviour.
 *
 * Live mode needs, in .env:
 *   OTP_PROVIDER=msg91
 *   MSG91_AUTH_KEY=...            (MSG91 dashboard > Authkey)
 *   MSG91_OTP_TEMPLATE_ID=...     (MSG91 OTP template linked to your DLT template)
 * Optional:
 *   MSG91_OTP_EXPIRY_MINUTES=10
 *   OTP_TEST_NUMBERS=9000000001,9000000002   (these still accept 1234, e.g. for QA testers)
 *
 * Without those values nothing changes: demo OTP 1234 keeps working.
 */
const https = require('https');
const { AppError } = require('../middlewares/error.middleware');

const MSG91_HOST = 'control.msg91.com';
const LIMITS = {
    resendGapMs: 30 * 1000,     // one OTP per number every 30 seconds
    perNumberPerHour: 5,        // max OTPs to one number per hour
    perIpPerHour: 20,           // max OTPs requested from one IP per hour
    verifyAttempts: 5,          // wrong codes allowed per OTP
};

const cleanMobile = mobile => {
    let m = String(mobile || '').replace(/\D/g, '');
    if (m.length > 10 && m.startsWith('91')) m = m.slice(2);
    return m.slice(-10);
};

class OtpService {
    constructor() {
        this.sends = new Map();     // mobile -> [timestamps]
        this.ipSends = new Map();   // ip -> [timestamps]
        this.attempts = new Map();  // mobile -> wrong attempts since last send
    }

    isLive() {
        return String(process.env.OTP_PROVIDER || '').toLowerCase() === 'msg91'
            && !!process.env.MSG91_AUTH_KEY
            && !!process.env.MSG91_OTP_TEMPLATE_ID;
    }

    /** Caller IP for rate limiting (nginx-added header), or null when unknown. */
    clientIp(req) {
        const real = req.headers && req.headers['x-real-ip'];
        const fwd = req.headers && String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
        const ip = real || (fwd && fwd.length ? fwd[fwd.length - 1] : null) || req.ip || '';
        return /^(::1|127\.|::ffff:127\.)/.test(ip) || !ip ? null : ip;
    }

    isTestNumber(mobile) {
        const list = String(process.env.OTP_TEST_NUMBERS || '').split(',').map(cleanMobile).filter(Boolean);
        return list.includes(cleanMobile(mobile));
    }

    /** True when demo codes (1234) are accepted for this number. */
    demoAllowed(mobile) {
        return !this.isLive() || this.isTestNumber(mobile);
    }

    /** Send (or resend) an OTP. Returns { demo, otp? } — otp only in demo mode. */
    async send(mobile, ip = null) {
        const m = cleanMobile(mobile);
        if (m.length !== 10) throw new AppError('Please provide a valid 10-digit mobile number', 400);

        if (this.demoAllowed(m)) {
            return { demo: true, otp: '1234' };
        }

        this.checkRate(m, ip);
        const isRetry = this.recentlySent(m);
        const expiry = parseInt(process.env.MSG91_OTP_EXPIRY_MINUTES, 10) || 10;
        const res = isRetry
            ? await this.msg91('GET', `/api/v5/otp/retry?retrytype=text&mobile=91${m}`)
            : await this.msg91('POST', `/api/v5/otp?template_id=${encodeURIComponent(process.env.MSG91_OTP_TEMPLATE_ID)}&mobile=91${m}&otp_length=4&otp_expiry=${expiry}`, {});

        // A retry with no active OTP: send a fresh one instead
        if (isRetry && res.type !== 'success') {
            const fresh = await this.msg91('POST', `/api/v5/otp?template_id=${encodeURIComponent(process.env.MSG91_OTP_TEMPLATE_ID)}&mobile=91${m}&otp_length=4&otp_expiry=${expiry}`, {});
            if (fresh.type !== 'success') throw this.providerError(fresh);
        } else if (res.type !== 'success') {
            throw this.providerError(res);
        }

        this.record(m, ip);
        this.attempts.delete(m);
        return { demo: false };
    }

    /** Throws if the code is wrong; resolves when it is correct. */
    async verify(mobile, otp, { demoAcceptsAny = false, demoCodes = ['1234', '0000'] } = {}) {
        const m = cleanMobile(mobile);
        const code = String(otp || '').trim();
        if (!/^\d{4}$/.test(code)) throw new AppError('Please enter the 4-digit OTP', 400);

        if (this.demoAllowed(m)) {
            if (demoAcceptsAny || demoCodes.includes(code)) return true;
            throw new AppError('Invalid OTP. Please use demo code: 1234', 401);
        }

        const wrong = this.attempts.get(m) || 0;
        if (wrong >= LIMITS.verifyAttempts) {
            throw new AppError('Too many wrong attempts. Please request a new OTP.', 429);
        }

        const res = await this.msg91('GET', `/api/v5/otp/verify?otp=${code}&mobile=91${m}`);
        if (res.type === 'success') {
            this.attempts.delete(m);
            return true;
        }
        this.attempts.set(m, wrong + 1);
        const msg = String(res.message || '').toLowerCase();
        if (msg.includes('expired')) throw new AppError('This OTP has expired. Please request a new one.', 401);
        if (msg.includes('already verified')) throw new AppError('This OTP was already used. Please request a new one.', 401);
        throw new AppError('Incorrect OTP. Please check the code and try again.', 401);
    }

    // ── rate limiting (in memory; the API runs as a single process) ──

    prune(list, windowMs = 60 * 60 * 1000) {
        const now = Date.now();
        return (list || []).filter(t => now - t < windowMs);
    }

    recentlySent(m) {
        return this.prune(this.sends.get(m), 10 * 60 * 1000).length > 0;
    }

    checkRate(m, ip) {
        const now = Date.now();
        const sent = this.prune(this.sends.get(m));
        if (sent.length && now - sent[sent.length - 1] < LIMITS.resendGapMs) {
            const wait = Math.ceil((LIMITS.resendGapMs - (now - sent[sent.length - 1])) / 1000);
            throw new AppError(`Please wait ${wait} seconds before requesting another OTP.`, 429);
        }
        if (sent.length >= LIMITS.perNumberPerHour) {
            throw new AppError('Too many OTP requests for this number. Please try again in an hour.', 429);
        }
        if (ip && this.prune(this.ipSends.get(ip)).length >= LIMITS.perIpPerHour) {
            throw new AppError('Too many OTP requests. Please try again later.', 429);
        }
    }

    record(m, ip) {
        this.sends.set(m, [...this.prune(this.sends.get(m)), Date.now()]);
        if (ip) this.ipSends.set(ip, [...this.prune(this.ipSends.get(ip)), Date.now()]);
    }

    providerError(res) {
        console.error('MSG91 OTP error:', res && res.message);
        return new AppError('Could not send the OTP right now. Please try again in a moment.', 502);
    }

    // ── MSG91 HTTP ──

    msg91(method, path, body = null) {
        return new Promise((resolve) => {
            const payload = body ? JSON.stringify(body) : null;
            const req = https.request({
                host: MSG91_HOST, path, method, timeout: 10000,
                headers: {
                    authkey: process.env.MSG91_AUTH_KEY,
                    accept: 'application/json',
                    ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {})
                }
            }, res => {
                let data = '';
                res.on('data', c => { data += c; });
                res.on('end', () => {
                    try { resolve(JSON.parse(data)); } catch (e) { resolve({ type: 'error', message: `HTTP ${res.statusCode}` }); }
                });
            });
            req.on('timeout', () => req.destroy(new Error('timeout')));
            req.on('error', err => resolve({ type: 'error', message: err.message }));
            if (payload) req.write(payload);
            req.end();
        });
    }
}

module.exports = new OtpService();
module.exports.cleanMobile = cleanMobile;
