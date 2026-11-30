const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const userRepository = require('../repositories/user.repository');
const config = require('../config/app.config');
const otpService = require('./otp.service');
const { AppError } = require('../middlewares/error.middleware');

class AuthService {
    /**
     * Generate JWT Token
     */
    generateToken(id) {
        return jwt.sign({ id }, config.jwt.secret, {
            expiresIn: config.jwt.expiresIn || '30d',
        });
    }

    /**
     * Register User
     */
    async register(userData) {
        // Check if user exists
        const existingUser = await userRepository.findByMobile(userData.mobile);
        if (existingUser) {
            throw new AppError('Mobile number already registered', 400);
        }

        if (userData.email) {
            const existingEmail = await userRepository.findByEmail(userData.email);
            if (existingEmail) {
                throw new AppError('Email already registered', 400);
            }
        }

        // Hash password
        const hashedPassword = await bcrypt.hash(userData.password, 10);

        // Create user
        const userId = await userRepository.create({
            ...userData,
            password: hashedPassword
        });

        // Get created user
        const user = await userRepository.findById(userId);
        const token = this.generateToken(user.id);
        delete user.password;

        return { user, token };
    }

    /**
     * Send Mobile OTP
     */
    async sendOtp(mobile, ip = null) {
        const cleanMobile = String(mobile).replace(/\D/g, '').slice(-10);
        if (cleanMobile.length !== 10) {
            throw new AppError('Please provide a valid 10-digit mobile number', 400);
        }

        // MSG91 when configured; otherwise the demo code 1234
        const sent = await otpService.send(cleanMobile, ip);
        if (sent.demo) {
            return {
                mobile: cleanMobile,
                otp: sent.otp,
                demo: true,
                expiresInSeconds: 300,
                message: 'OTP sent to registered mobile number. Demo OTP is 1234.'
            };
        }
        return {
            mobile: cleanMobile,
            demo: false,
            expiresInSeconds: (parseInt(process.env.MSG91_OTP_EXPIRY_MINUTES, 10) || 10) * 60,
            message: `OTP sent to +91 ${cleanMobile}`
        };
    }

    /**
     * Verify Mobile OTP and Authenticate / Auto-register Customer
     */
    async verifyOtp(mobile, otp) {
        const cleanMobile = String(mobile).replace(/\D/g, '').slice(-10);
        const cleanOtp = String(otp).trim();

        if (cleanMobile.length !== 10) {
            throw new AppError('Invalid mobile number format', 400);
        }

        if (!/^\d{4}$/.test(cleanOtp)) {
            throw new AppError('Please enter a 4-digit verification OTP', 400);
        }

        // Live: checked with MSG91. Demo: "1234"/"0000", or any 4 digits in development
        await otpService.verify(cleanMobile, cleanOtp, { demoAcceptsAny: config.app.env === 'development' });

        let user = await userRepository.findByMobile(cleanMobile);

        if (!user) {
            // Auto-create customer account on verified mobile OTP with nil initial profile data
            const hashedPassword = await bcrypt.hash(cleanOtp, 10);
            const newUserId = await userRepository.create({
                name: null,
                email: null,
                mobile: cleanMobile,
                password: hashedPassword,
                role_id: 4, // Customer role
                status: 'active',
                designation: null,
                organization: null,
                site_location: null,
                safety_clearance: null,
                preferences: null
            });
            user = await userRepository.findById(newUserId);
        }

        if (!user) {
            throw new AppError('Could not process user record', 500);
        }

        if (user.status !== 'active') {
            throw new AppError('Account is inactive. Please contact support.', 403);
        }

        const token = this.generateToken(user.id);
        delete user.password;

        return { user, token };
    }

    /**
     * Login User (Customer/Admin)
     */
    async login(mobileOrEmail, password, roleMatch = null) {
        let user;
        const isEmail = mobileOrEmail.includes('@');

        if (isEmail) {
            user = await userRepository.findByEmail(mobileOrEmail);
        } else {
            const cleanMobile = String(mobileOrEmail).replace(/\D/g, '').slice(-10);
            user = await userRepository.findByMobile(cleanMobile || mobileOrEmail);
        }

        let isMatch = false;
        const is4DigitOtp = password && String(password).length === 4 && /^\d{4}$/.test(String(password));

        // Real OTPs on: a 4-digit code is never a valid password for a mobile login. Accounts created
        // in demo mode have "1234" stored as their password, which would otherwise bypass the SMS OTP.
        if (!isEmail && is4DigitOtp && !otpService.demoAllowed(mobileOrEmail)) {
            throw new AppError('Please log in with the OTP sent to your mobile number.', 401);
        }
        // With real OTPs switched on, a 4-digit code is no longer accepted as a password here
        const demoOtpAllowed = isEmail ? !otpService.isLive() : otpService.demoAllowed(mobileOrEmail);
        const isDemoOTP = demoOtpAllowed && (password === '1234' || password === '0000' || is4DigitOtp);

        // Auto-register if user doesn't exist and uses OTP
        if (!user && isDemoOTP) {
            const cleanMobile = isEmail ? null : String(mobileOrEmail).replace(/\D/g, '').slice(-10);
            const hashedPassword = await bcrypt.hash(String(password), 10);
            const newUserId = await userRepository.create({
                name: isEmail ? mobileOrEmail.split('@')[0] : null,
                email: isEmail ? mobileOrEmail : null,
                mobile: cleanMobile,
                password: hashedPassword,
                role_id: 4,
                status: 'active',
                designation: null,
                organization: null,
                site_location: null,
                safety_clearance: null,
                preferences: null
            });
            user = await userRepository.findById(newUserId);
            isMatch = true;
        } else if (user) {
            isMatch = await bcrypt.compare(password, user.password);
            
            // Allow OTP for any user in customer flow
            if (!isMatch && isDemoOTP) {
                isMatch = true;
            }
        }

        if (!isMatch) {
            throw new AppError('Incorrect mobile/email or password', 401);
        }

        if (user.status !== 'active') {
            throw new AppError('Account is inactive', 403);
        }

        if (!isDemoOTP && roleMatch && !roleMatch.includes(user.role)) {
            throw new AppError('You do not have permission to log in here', 403);
        }

        const token = this.generateToken(user.id);
        delete user.password;

        return { user, token };
    }
}

module.exports = new AuthService();

