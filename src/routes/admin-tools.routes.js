const express = require('express');
const adminToolsController = require('../controllers/admin-tools.controller');
const { protect } = require('../middlewares/auth.middleware');

const router = express.Router();

// Admin header: notification bell and global search (staff only, filtered by permissions)
router.get('/notifications', protect, adminToolsController.notifications);
router.get('/search', protect, adminToolsController.search);

module.exports = router;
