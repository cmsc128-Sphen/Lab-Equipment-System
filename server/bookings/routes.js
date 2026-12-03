const express = require('express');

const { createAuthenticationMiddleware, requireRoles } = require('../auth');

const { listStudentBookings, getStudentSummary, listStudentHistory, getStudentBooking, listStaffBookings, getStaffBooking } = require('./queries');

const { submitBooking, reviseBooking, reviewBooking, pickupBooking, cancelOwnBooking, cancelStaffBooking } = require('./commands');

function createBookingsRouter(authenticate = createAuthenticationMiddleware()) {
    const router = express.Router();

    router.use('/admin/bookings', authenticate, requireRoles('admin', 'lab_aid'));

    router.use('/bookings', authenticate, requireRoles('student'));

    router.post('/bookings', submitBooking);

    router.get('/bookings', listStudentBookings);

    router.get('/bookings/summary', getStudentSummary);

    router.get('/bookings/history', listStudentHistory);

    router.get('/bookings/:id', getStudentBooking);

    router.put('/bookings/:id', reviseBooking);

    router.get('/admin/bookings', listStaffBookings);

    router.get('/admin/bookings/:id', getStaffBooking);

    router.post('/admin/bookings/:id/decision', reviewBooking);

    router.post('/admin/bookings/:id/pickup', pickupBooking);

    router.post('/bookings/:id/cancel', cancelOwnBooking);

    router.post('/admin/bookings/:id/cancel', cancelStaffBooking);

    return router;
}

module.exports = { createBookingsRouter };
