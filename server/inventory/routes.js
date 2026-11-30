const express = require('express');

const { createAuthenticationMiddleware, requireRoles } = require('../auth');

const { listStudentInventory, listStaffInventory, listCategories } = require('./queries');

const { adjustStock, createItem } = require('./commands');

function createInventoryRouter(authenticate = createAuthenticationMiddleware()) {
    const router = express.Router();

    router.get('/items', authenticate, listStudentInventory);

    router.get('/admin/inventory', authenticate, requireRoles('lab_aid', 'admin'), listStaffInventory);

    router.post('/admin/inventory/:id/adjust', authenticate, requireRoles('lab_aid', 'admin'), adjustStock);

    router.get('/admin/categories', authenticate, requireRoles('lab_aid', 'admin'), listCategories);

    router.post('/admin/inventory', authenticate, requireRoles('lab_aid', 'admin'), createItem);

    return router;
}

module.exports = { createInventoryRouter };
