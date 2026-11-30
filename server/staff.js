const express = require('express');

const { createAuthenticationMiddleware, requireRoles } = require('./auth');

const { mutationContracts } = require('./contracts/mutations');

function createStaffRouter(authenticate = createAuthenticationMiddleware()) {
    const router = express.Router();

    router.patch('/staff/me/duty', authenticate, requireRoles('admin', 'lab_aid'), async (request, response) => {
        const body = request.body;

        if (!body || typeof body.isOnDuty !== 'boolean'
            || Object.keys(body).some((key) => key !== 'isOnDuty')) {
            return response.status(400).json({ error: { code: 'DUTY_INVALID', message: 'Choose On duty or Off duty.' } });
        }

        // INFO before the own-account operation; no identity or recipient email is logged.
        console.log(`[INFO] staff.duty_started onDuty=${body.isOnDuty}`);

        try {
            const { data, error } = await request.auth.supabase.rpc(mutationContracts.setStaffDuty.rpc, {
                p_is_on_duty: body.isOnDuty,
            }).abortSignal(AbortSignal.timeout(15000));

            if (error?.message === 'DUTY_FORBIDDEN') {
                console.warn('[WARN] staff.duty_rejected code=DUTY_FORBIDDEN nextAction=check_account');

                return response.status(403).json({ error: { code: 'DUTY_FORBIDDEN', message: 'Your account cannot change staff duty.' } });
            }

            const validResult = !error && data?.profileId === request.auth.user.id
                && data.isOnDuty === body.isOnDuty
                && Number.isSafeInteger(data.assignedNotifications) && data.assignedNotifications >= 0
                && Number.isSafeInteger(data.releasedNotifications) && data.releasedNotifications >= 0;

            if (!validResult) {
                throw new Error('Duty outcome unavailable');
            }

            console.log(`[INFO] staff.duty_completed onDuty=${data.isOnDuty} assigned=${data.assignedNotifications} released=${data.releasedNotifications}`);

            return response.json(data);
        } catch {
            // ERROR for an uncertain outcome; retry the same desired value, not an inverse toggle.
            console.error('[ERROR] staff.duty_failed nextAction=refresh_or_retry_same_value');

            return response.status(503).json({ error: { code: 'DUTY_UNAVAILABLE', message: 'Unable to confirm your duty status. Refresh before changing it again.' } });
        }
    });

    return router;
}

module.exports = { createStaffRouter };
