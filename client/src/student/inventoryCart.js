const STORAGE_KEY = 'lab-equipment-student-cart'
const DRAFT_KEY = 'lab-equipment-booking-draft'
export const BOOKING_DRAFT_READ_ERROR = 'Your saved booking draft could not be read. Discard it to start a new request.'

function storageKey(userId, prefix = STORAGE_KEY) {
  if (typeof userId !== 'string' || !userId.trim()) {
    throw new Error('Sign in before using the booking cart.')
  }

  return `${prefix}:${encodeURIComponent(userId)}`
}

function getStorage(storage) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
    throw new Error('Cart storage is unavailable in this browser.')
  }
  return storage
}

function getRemovableStorage(storage) {
  if (!storage || typeof storage.removeItem !== 'function') {
    throw new Error('Cart storage is unavailable in this browser.')
  }
  return storage
}

function isCartItem(item) {
  return item &&
    typeof item.id === 'string' &&
    typeof item.name === 'string' &&
    typeof item.category === 'string' &&
    typeof item.categoryName === 'string' &&
    typeof item.unit === 'string' &&
    Number.isFinite(item.available) &&
    typeof item.quantity === 'string'
}

function hasBookingFields(value) {
  return value && ['subject', 'purpose', 'borrowDate', 'returnDate'].every((field) => typeof value[field] === 'string')
}

function isBookingAttempt(attempt, submissionKey) {
  return hasBookingFields(attempt) &&
    attempt.submissionKey === submissionKey &&
    Array.isArray(attempt.items) &&
    attempt.items.every((item) => typeof item?.inventoryId === 'string' && Number.isSafeInteger(item.quantity))
}

export function readInventoryCart(userId, storage = globalThis.localStorage) {
  const saved = getStorage(storage).getItem(storageKey(userId))
  if (saved === null) return []

  let cart
  try {
    cart = JSON.parse(saved)
  } catch {
    throw new Error('Your saved booking cart is unreadable. Clear its browser storage to start a new cart.')
  }

  if (!Array.isArray(cart) || !cart.every(isCartItem)) {
    throw new Error('Your saved booking cart has an invalid format. Clear its browser storage to start a new cart.')
  }

  return cart
}

export function writeInventoryCart(userId, cart, storage = globalThis.localStorage) {
  if (!Array.isArray(cart) || !cart.every(isCartItem)) {
    throw new TypeError('Cannot save an invalid booking cart.')
  }
  getStorage(storage).setItem(storageKey(userId), JSON.stringify(cart))
}

export function clearInventoryCart(userId, storage = globalThis.localStorage) {
  const cartStorage = getRemovableStorage(storage)
  cartStorage.removeItem(storageKey(userId))
  cartStorage.removeItem(STORAGE_KEY)
  clearBookingDraft(userId, cartStorage)
}

// Re-authentication keeps a draft whose last submit is unresolved, so the same account can still recover it.
export function clearInventoryCartForReauth(userId, storage = globalThis.localStorage) {
  let draft = null
  try {
    draft = readBookingDraft(userId, storage)
  } catch {
    // An unreadable draft cannot be recovered; clear it with the cart.
  }
  if (!draft?.attempt) return clearInventoryCart(userId, storage)
  getRemovableStorage(storage).removeItem(STORAGE_KEY)
}

export function readBookingDraft(userId, storage = globalThis.localStorage) {
  const key = storageKey(userId, DRAFT_KEY)
  const saved = storage.getItem(key)
  if (saved === null) return null

  let draft
  try {
    draft = JSON.parse(saved)
  } catch {
    throw new Error(BOOKING_DRAFT_READ_ERROR)
  }

  const { form, submissionKey, attempt } = draft ?? {}
  if (!hasBookingFields(form) ||
      typeof form.purposeOther !== 'string' || typeof submissionKey !== 'string' ||
      (attempt !== null && !isBookingAttempt(attempt, submissionKey))) {
    throw new Error(BOOKING_DRAFT_READ_ERROR)
  }

  return { form, submissionKey, attempt }
}

export function writeBookingDraft(userId, draft, storage = globalThis.localStorage) {
  const key = storageKey(userId, DRAFT_KEY)
  storage.setItem(key, JSON.stringify(draft))
}

export function clearBookingDraft(userId, storage = globalThis.localStorage) {
  const key = storageKey(userId, DRAFT_KEY)
  getRemovableStorage(storage).removeItem(key)
}

export function toInventoryCartItem(item) {
  return {
    id: item.id,
    name: item.name,
    category: item.type === 'chemical' ? 'chemical' : 'equipment',
    categoryName: item.categoryName,
    unit: item.unit,
    available: item.stock.available / item.quantityScale,
    quantity: '1',
  }
}
