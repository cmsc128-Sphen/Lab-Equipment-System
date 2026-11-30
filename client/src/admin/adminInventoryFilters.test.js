import test from 'node:test'

import assert from 'node:assert/strict'

import { normalizeAdminItem } from '../services/adminInventory.js'

import { getItemStatus, isReturnable } from './adminInventoryFilters.js'

test('saved low-stock thresholds and return policies control inventory status and returnability', () => {
    // Three pieces are low stock with a threshold of five, rather than the old default of two.
    const item = normalizeAdminItem({ id: 'beaker', name: 'Beaker', unit: 'pcs',
        stock: { available: 300 }, lowStockThreshold: 500, returnPolicy: 'reusable' })

    assert.equal(getItemStatus(item), 'low_stock')

    assert.equal(isReturnable(item), true)

    // Zero is a valid saved threshold; consumables do not become reusable equipment.
    const consumable = { ...item, lowStockThreshold: 0, returnPolicy: 'no_return' }

    assert.equal(getItemStatus(consumable), 'available')

    assert.equal(isReturnable(consumable), false)
})
