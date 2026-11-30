const express = require('express');
const vendorController = require('../controllers/vendor.controller');
const { protect, checkPermission } = require('../middlewares/auth.middleware');

const router = express.Router();

/**
 * Optional admin detection for the public vendor routes.
 * If the request carries a valid token of an admin (or a staff user with the
 * vendors/helpers permission), mark it so full details are returned.
 * This keeps the currently deployed admin panel (which calls GET /vendors with
 * its token) working. Everyone else - no token, customers, vendors, invalid or
 * expired tokens - gets only the public fields. Never blocks the request.
 */
const detectVendorAdmin = (req, res, next) => {
    req.isVendorAdmin = false;
    if (!req.headers.authorization || !req.headers.authorization.startsWith('Bearer')) {
        return next();
    }
    protect(req, res, (authErr) => {
        if (authErr || !req.user) {
            req.user = undefined;
            return next();
        }
        checkPermission('vendors', 'helpers')(req, res, (permErr) => {
            req.isVendorAdmin = !permErr;
            next();
        });
    });
};

// Admin routes (used by Admin Vendors module) - full vendor details incl. mobile/email.
// Declared before '/:id' so 'admin' is not treated as a vendor id.
router.get('/admin', protect, checkPermission('vendors', 'helpers'), vendorController.getAllAdmin);
router.get('/admin/:id', protect, checkPermission('vendors', 'helpers'), vendorController.getByIdAdmin);
router.post('/admin', protect, checkPermission('vendors', 'helpers'), vendorController.create);
router.put('/admin/:id', protect, checkPermission('vendors', 'helpers'), vendorController.update);
router.delete('/admin/:id', protect, checkPermission('vendors', 'helpers'), vendorController.delete);

// Public routes (used by customer application to view vendors mapped to a subcategory)
// Return only id, name, image, services - no contact or internal fields
// (full details only when detectVendorAdmin recognises an admin token).
router.get('/', detectVendorAdmin, vendorController.getAll);
router.get('/:id', detectVendorAdmin, vendorController.getById);

module.exports = router;
