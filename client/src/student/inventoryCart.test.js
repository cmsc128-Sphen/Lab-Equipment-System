import assert from 'node:assert/strict'
import test from 'node:test'
import { clearInventoryCart, clearInventoryCartForReauth, readBookingDraft, readInventoryCart, toInventoryCartItem, writeBookingDraft, writeInventoryCart } from './inventoryCart.js'

function createStorage() {
  const values = new Map()
  return {
    getItem(key) {
      return values.get(key) ?? null
    },
    setItem(key, value) {
      values.set(key, value)
    },
    removeItem(key) {
      values.delete(key)
    },
  }
}

const form = {
  subject: 'Chemistry 16', purpose: 'Other', purposeOther: 'Science fair',
  borrowDate: '2026-11-01', returnDate: '2026-11-02',
}
const draft = {
  form,
  submissionKey: 'key-a',
  attempt: {
    submissionKey: 'key-a', subject: form.subject, purpose: form.purposeOther,
    borrowDate: form.borrowDate, returnDate: form.returnDate,
    items: [{ inventoryId: 'beaker', quantity: 200 }],
  },
}

test('cart persists per user and stores data in booking display units', () => {
  const storage = createStorage()
  const userId = 'student-a'
  const item = {
    id: 'ethanol',
    name: 'Ethanol',
    type: 'chemical',
    categoryName: 'Solvents',
    unit: 'mL',
    quantityScale: 100,
    stock: { available: 375 },
  }
  const cart = [toInventoryCartItem(item)]

  writeInventoryCart(userId, cart, storage)

  assert.deepEqual(readInventoryCart(userId, storage), [{
    id: 'ethanol',
    name: 'Ethanol',
    category: 'chemical',
    categoryName: 'Solvents',
    unit: 'mL',
    available: 3.75,
    quantity: '1',
  }])
  assert.deepEqual(readInventoryCart('student-b', storage), [])
})

test('invalid saved cart data fails explicitly', () => {
  const storage = createStorage()
  storage.setItem('lab-equipment-student-cart:student-a', '{')

  assert.throws(() => readInventoryCart('student-a', storage), /saved booking cart is unreadable/)
})

test('cart operations require a signed-in user and ignore the old shared cart key', () => {
  const storage = createStorage()
  storage.setItem('lab-equipment-student-cart', JSON.stringify([{ id: 'old-shared-cart' }]))

  assert.deepEqual(readInventoryCart('student-a', storage), [])
  assert.throws(() => readInventoryCart('', storage), /Sign in before using/)
  assert.throws(() => writeInventoryCart(null, [], storage), /Sign in before using/)
})

test('booking drafts round-trip per user with the original attempt', () => {
  const storage = createStorage()
  writeBookingDraft('student-a', draft, storage)

  assert.deepEqual(readBookingDraft('student-a', storage), draft)
  assert.equal(readBookingDraft('student-b', storage), null)
})

test('invalid JSON and mismatched attempt keys fail explicitly', () => {
  const storage = createStorage()
  storage.setItem('lab-equipment-booking-draft:student-a', '{')
  assert.throws(() => readBookingDraft('student-a', storage), /could not be read/)

  writeBookingDraft('student-a', { ...draft, submissionKey: 'different-key' }, storage)
  assert.throws(() => readBookingDraft('student-a', storage), /could not be read/)
})

test('booking draft writes propagate storage errors', () => {
  const error = new Error('Quota exceeded')
  const storage = { ...createStorage(), setItem() { throw error } }

  assert.throws(() => writeBookingDraft('student-a', draft, storage), (thrown) => thrown === error)
})

test('sign-out cleanup removes the signed-out user cart and draft', () => {
  const storage = createStorage()
  const cartA = [{ id: 'item-a', name: 'Item A', category: 'equipment', categoryName: 'Glassware', unit: 'pcs', available: 2, quantity: '1' }]
  const cartB = [{ id: 'item-b', name: 'Item B', category: 'equipment', categoryName: 'Glassware', unit: 'pcs', available: 3, quantity: '1' }]
  writeInventoryCart('student-a', cartA, storage)
  writeInventoryCart('student-b', cartB, storage)
  const draftB = { form, submissionKey: 'key-b', attempt: null }
  writeBookingDraft('student-a', draft, storage)
  writeBookingDraft('student-b', draftB, storage)
  storage.setItem('lab-equipment-student-cart', JSON.stringify(cartA))

  clearInventoryCart('student-a', storage)

  assert.deepEqual(readInventoryCart('student-a', storage), [])
  assert.deepEqual(readInventoryCart('student-b', storage), cartB)
  assert.equal(readBookingDraft('student-a', storage), null)
  assert.deepEqual(readBookingDraft('student-b', storage), draftB)
  assert.equal(storage.getItem('lab-equipment-student-cart'), null)
})

test('switching accounts loads only the newly active account cart', () => {
  const storage = createStorage()
  const cartA = [{ id: 'item-a', name: 'Item A', category: 'equipment', categoryName: 'Glassware', unit: 'pcs', available: 2, quantity: '1' }]
  const cartB = [{ id: 'item-b', name: 'Item B', category: 'equipment', categoryName: 'Glassware', unit: 'pcs', available: 3, quantity: '1' }]
  writeInventoryCart('student-a', cartA, storage)
  writeInventoryCart('student-b', cartB, storage)

  assert.deepEqual(readInventoryCart('student-a', storage), cartA)
  assert.deepEqual(readInventoryCart('student-b', storage), cartB)
})

test('re-authentication keeps only an unresolved attempt for the same account', () => {
  const storage = createStorage()
  const cartA = [{ id: 'item-a', name: 'Item A', category: 'equipment', categoryName: 'Glassware', unit: 'pcs', available: 2, quantity: '1' }]
  writeInventoryCart('student-a', cartA, storage)
  writeBookingDraft('student-a', draft, storage)
  writeInventoryCart('student-b', cartA, storage)
  writeBookingDraft('student-b', { form, submissionKey: 'key-b', attempt: null }, storage)

  clearInventoryCartForReauth('student-a', storage)
  clearInventoryCartForReauth('student-b', storage)

  assert.deepEqual(readBookingDraft('student-a', storage), draft)
  assert.deepEqual(readInventoryCart('student-a', storage), cartA)
  assert.equal(readBookingDraft('student-b', storage), null)
  assert.deepEqual(readInventoryCart('student-b', storage), [])

  clearInventoryCart('student-a', storage)
  assert.equal(readBookingDraft('student-a', storage), null, 'a deliberate logout still clears the attempt')
})
