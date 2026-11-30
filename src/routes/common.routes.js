const express = require('express');
const paymentController = require('../controllers/payment.controller');
const bannerController = require('../controllers/banner.controller');
const settingsController = require('../controllers/settings.controller');
const razorpayController = require('../controllers/razorpay.controller');
const membershipPlanController = require('../controllers/membership-plan.controller');
const { protect, restrictTo } = require('../middlewares/auth.middleware');

const router = express.Router();

// Public routes
router.get('/banners', bannerController.getAll);
router.get('/settings', settingsController.getSettings);
router.get('/membership/plan', membershipPlanController.get);

// Google Maps browser key (public by design; restrict it to your domains in Google Cloud)
router.get('/config/maps', (req, res) => {
    const apiKey = process.env.GOOGLE_MAPS_API_KEY || '';
    res.json({
        status: 'success',
        data: {
            enabled: !!apiKey,
            apiKey: apiKey || null,
            mapId: process.env.GOOGLE_MAPS_MAP_ID || 'DEMO_MAP_ID',
            region: 'IN'
        }
    });
});

// Protected routes (Customer)
// Razorpay (off until RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are set)
router.get('/payments/razorpay/config', razorpayController.getConfig);
router.post('/payments/razorpay/order', protect, razorpayController.createOrder);
router.post('/payments/razorpay/verify', protect, razorpayController.verify);
router.post('/payments/razorpay/webhook', razorpayController.webhook);

router.post('/payments/initiate', protect, paymentController.initiate);
router.post('/payments/verify', protect, paymentController.verify);

// Admin routes
router.get('/admin/payments', protect, restrictTo('super_admin', 'admin'), paymentController.getAllAdmin);
router.post('/admin/banners', protect, restrictTo('super_admin', 'admin'), bannerController.create);
router.put('/admin/banners/:id', protect, restrictTo('super_admin', 'admin'), bannerController.update);
router.delete('/admin/banners/:id', protect, restrictTo('super_admin', 'admin'), bannerController.delete);
router.put('/admin/settings', protect, restrictTo('super_admin', 'admin'), settingsController.updateSettings);
router.put('/admin/membership/plan', protect, restrictTo('super_admin', 'admin'), membershipPlanController.update);

module.exports = router;
