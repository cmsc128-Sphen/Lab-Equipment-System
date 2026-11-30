const quantityScale = 100;

const timeZone = 'Asia/Manila';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function validCalendarDate(value) {
    if (typeof value !== 'string' || !datePattern.test(value) || value.startsWith('0000')) {
        return false;
    }

    const date = new Date(`${value}T12:00:00Z`);

    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isStoredQuantity(value, { allowZero = true, unit } = {}) {
    if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1)) {
        return false;
    }

    return unit !== 'pcs' || value % quantityScale === 0;
}

function validTimestamp(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)
        && Number.isFinite(Date.parse(value));
}

module.exports = { quantityScale, timeZone, uuidPattern, validCalendarDate, isStoredQuantity, validTimestamp };
