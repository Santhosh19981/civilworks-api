const membershipPlanRepository = require('../repositories/membership-plan.repository');
const { sendSuccess } = require('../utils/response.helper');
const { AppError } = require('../middlewares/error.middleware');

class MembershipPlanController {
    /** Public: the plan shown on the home hero and the membership checkout page. */
    get = async (req, res, next) => {
        try {
            sendSuccess(res, 'Membership plan', await membershipPlanRepository.get());
        } catch (error) {
            next(error);
        }
    };

    /** Admin: update price, duration and texts. New Razorpay orders use the new price immediately. */
    update = async (req, res, next) => {
        try {
            const plan = await membershipPlanRepository.update(req.body, req.user?.id || null);
            sendSuccess(res, 'Membership plan updated', plan);
        } catch (error) {
            if (error.statusCode === 400) return next(new AppError(error.message, 400));
            if (error.code === 'ER_NO_SUCH_TABLE') return next(new AppError('Run migration 017 (membership plan) first.', 500));
            next(error);
        }
    };
}

module.exports = new MembershipPlanController();
