const express = require('express');

const { createAuthenticationMiddleware, requireRoles } = require('../auth');

const { listStudentInventory, listStaffInventory, listCategories } = require('./queries');

const { resolveDamage, setRationing, setInventoryActive } = require('./lifecycle');

const { listInventoryAudit } = require('./audit');

const { listDamageIncidents } = require('./damage');

const { adjustStock, createItem } = require('./commands');

const { editItemDetails } = require('./details');

function createInventoryRouter(authenticate = createAuthenticationMiddleware()) {
    const router = express.Router();

    router.get('/items', authenticate, listStudentInventory);

    router.get('/admin/inventory', authenticate, requireRoles('lab_aid', 'admin'), listStaffInventory);

    router.post('/admin/inventory/:id/adjust', authenticate, requireRoles('lab_aid', 'admin'), adjustStock);

    router.get('/admin/categories', authenticate, requireRoles('lab_aid', 'admin'), listCategories);

    router.post('/admin/inventory', authenticate, requireRoles('lab_aid', 'admin'), createItem);

    router.patch('/admin/inventory/:id', authenticate, requireRoles('lab_aid', 'admin'), editItemDetails);

    router.post('/admin/inventory/:id/damage/:incidentId/resolve', authenticate, requireRoles('lab_aid', 'admin'), resolveDamage);

    router.get('/admin/inventory/:id/damage', authenticate, requireRoles('lab_aid', 'admin'), listDamageIncidents);

    router.patch('/admin/inventory/:id/rationing', authenticate, requireRoles('lab_aid', 'admin'), setRationing);

    router.patch('/admin/inventory/:id/active', authenticate, requireRoles('lab_aid', 'admin'), setInventoryActive);

    router.get('/admin/inventory/:id/audit', authenticate, requireRoles('lab_aid', 'admin'), listInventoryAudit);

    return router;
}

module.exports = { createInventoryRouter };
