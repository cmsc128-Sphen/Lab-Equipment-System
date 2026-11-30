import { mockItems } from '../data/mockItems.js'

// Staff-view mock data: the student mock catalogue plus a few cases the staff
// page has to handle. Amounts are hundredths of the unit (500 = 5 pcs).
const overrides = {
  // The acceptance case: 5 good + 1 damaged. Students may borrow 5; staff see all buckets.
  'beaker-250ml': { stock: { available: 500, reserved: 0, checkedOut: 0, unusable: 100 } },
  'test-tubes': { stock: { available: 7500, reserved: 500, checkedOut: 100, unusable: 300 } },
  // Low stock (at or below the default 50.00 mL threshold).
  'iodine-solution': { stock: { available: 4000, reserved: 2000, checkedOut: 0, unusable: 0 } },
  // Out of stock with nothing out on loan.
  methanol: { stock: { available: 0, reserved: 0, checkedOut: 0, unusable: 0 } },
  // Nothing available, but items are reserved or on loan.
  spectrophotometer: { stock: { available: 0, reserved: 100, checkedOut: 200, unusable: 0 } },
  // Retired items stay visible to staff.
  'autoclave-tabletop': { isActive: false },
}

// Same ordering as the server (name, then id), so page 1 looks like the real thing.
export function buildMockAdminItems() {
  return mockItems
    .map((item) => ({ ...item, ...overrides[item.id] }))
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id))
}
