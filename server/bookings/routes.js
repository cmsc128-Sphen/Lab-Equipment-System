const express = require('express');

const { createAuthenticationMiddleware, requireRoles } = require('../auth');

const { listStudentBookings, getStudentSummary, listStudentHistory, getStudentBooking, listStaffBookings, getStaffBooking } = require('./queries');

const { pickupBooking, recordReturn, inspectReturn, flagMissing, resolveLoss, recordChemicalUsage, correctChemicalUsage } = require('./lifecycle');

const { submitBooking, reviseBooking, reviewBooking, cancelOwnBooking, cancelStaffBooking } = require('./commands');

const { listStudentActivity, getStudentActivity } = require('./activity');

const { listStaffRecords, getStaffRecord, listStaffReturns, getStaffReturn } = require('./staffHistory');

const { getBookingMissing } = require('./missing');

const { getConditionHistory } = require('./conditionHistory');

function createBookingsRouter(authenticate = createAuthenticationMiddleware()) {
    const router = express.Router();

    router.use('/admin/bookings', authenticate, requireRoles('admin', 'lab_aid'));

    router.use('/admin/returns', authenticate, requireRoles('admin', 'lab_aid'));

    router.use('/admin/records', authenticate, requireRoles('admin', 'lab_aid'));

    router.use('/bookings', authenticate, requireRoles('student'));

    router.post('/bookings', submitBooking);

    router.get('/bookings', listStudentBookings);

    router.get('/bookings/summary', getStudentSummary);

    router.get('/bookings/history', listStudentHistory);

    router.get('/bookings/activity', listStudentActivity);

    router.get('/bookings/:id/activity', getStudentActivity);

    router.get('/bookings/:id/missing', getBookingMissing);

    router.get('/bookings/:id', getStudentBooking);

    router.put('/bookings/:id', reviseBooking);

    router.get('/admin/bookings', listStaffBookings);

    router.get('/admin/bookings/:id', getStaffBooking);

    router.get('/admin/bookings/:id/missing', getBookingMissing);

    router.get('/admin/records', listStaffRecords);

    router.get('/admin/records/:id', getStaffRecord);

    router.get('/admin/records/:id/conditions', getConditionHistory);

    router.get('/admin/returns', listStaffReturns);

    router.get('/admin/returns/:id', getStaffReturn);

    router.post('/admin/bookings/:id/decision', reviewBooking);

    router.post('/bookings/:id/cancel', cancelOwnBooking);

    router.post('/admin/bookings/:id/cancel', cancelStaffBooking);

    router.post('/admin/bookings/:id/pickup', pickupBooking);

    router.post('/bookings/:id/returns', (_request, response) => response.status(410).json({
        error: { code: 'STAFF_RETURN_REQUIRED', message: 'Hand equipment to lab staff. Staff records and verifies the return.' },
    }));

    router.post('/admin/bookings/:id/returns', recordReturn);

    router.post('/admin/returns/:id/inspection', inspectReturn);

    router.post('/admin/bookings/:id/missing', flagMissing);

    router.post('/admin/bookings/:id/loss', requireRoles('admin'), resolveLoss);

    router.post('/admin/bookings/:id/chemical-usage', recordChemicalUsage);

    router.post('/admin/bookings/:id/chemical-usage/:usageId/corrections', requireRoles('admin'), correctChemicalUsage);

    return router;
}

module.exports = { createBookingsRouter };
