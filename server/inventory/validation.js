const { uuidPattern, validTimestamp, isStoredQuantity } = require('../contracts/validation');

// Same rules as the student catalogue: page 1-10000, limit 1-200, nothing else.
function parsePagination(query) {
    const pageText = query.page ?? '1';

    const limitText = query.limit ?? '200';

    const page = Number(pageText);

    const limit = Number(limitText);

    const valid = typeof pageText === 'string' && /^\d+$/.test(pageText)
        && typeof limitText === 'string' && /^\d+$/.test(limitText)
        && Number.isInteger(page) && page >= 1 && page <= 10000
        && Number.isInteger(limit) && limit >= 1 && limit <= 200
        && Object.keys(query).every((key) => ['page', 'limit'].includes(key));

    return valid ? { page, limit, offset: (page - 1) * limit } : null;
}

function parseNewItem(body) {
    const {
        code,
        name,
        specification = '',
        type,
        categoryId,
        unit,
        returnPolicy,
        location = '',
        initialStock = 0,
        lowStockThreshold = 0,
        reason = 'Initial inventory entry',
    } = body ?? {};

    const trimmedCode = typeof code === 'string' ? code.trim().toUpperCase() : '';
    const trimmedName = typeof name === 'string' ? name.trim() : '';
    const trimmedLocation = typeof location === 'string' ? location.trim() : '';
    const trimmedSpec = typeof specification === 'string' ? specification.trim() : '';
    const trimmedReason = typeof reason === 'string' ? reason.trim() : '';

    if (!/^[A-Z0-9][A-Z0-9-]{0,49}$/.test(trimmedCode)) {
        return {
            error: { code: 'INVALID_CODE', message: 'Code must be 1–50 uppercase letters, numbers, or hyphens.' },
        };
    }

    if (trimmedName.length < 1 || trimmedName.length > 200) {
        return {
            error: { code: 'INVALID_NAME', message: 'Name is required (1–200 characters).' },
        };
    }

    if (!['equipment', 'chemical', 'disposable'].includes(type)) {
        return {
            error: { code: 'INVALID_TYPE', message: 'Type must be equipment, chemical, or disposable.' },
        };
    }

    if (typeof categoryId !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(categoryId.trim()) || categoryId.trim().length > 100) {
        return {
            error: { code: 'INVALID_CATEGORY', message: 'Category is required.' },
        };
    }

    if (!['pcs', 'mL', 'L', 'mg', 'g', 'kg'].includes(unit)) {
        return {
            error: { code: 'INVALID_UNIT', message: 'Invalid unit.' },
        };
    }

    if (type !== 'chemical' && unit !== 'pcs') {
        return {
            error: { code: 'INCONSISTENT_UNIT', message: 'Equipment and disposable items must use pcs.' },
        };
    }

    if (!['reusable', 'consumable_reconcile', 'no_return'].includes(returnPolicy)) {
        return {
            error: { code: 'INVALID_RETURN_POLICY', message: 'Invalid return policy.' },
        };
    }

    if (!isStoredQuantity(initialStock)) {
        return {
            error: { code: 'INVALID_INITIAL_STOCK', message: 'Initial stock must be a non-negative integer in hundredths.' },
        };
    }

    if (unit === 'pcs' && initialStock % 100 !== 0) {
        return {
            error: { code: 'WHOLE_PIECES_ONLY', message: 'Whole pieces only for pcs items.' },
        };
    }

    if (!isStoredQuantity(lowStockThreshold)) {
        return {
            error: { code: 'INVALID_THRESHOLD', message: 'Low-stock threshold must be non-negative.' },
        };
    }

    if (unit === 'pcs' && lowStockThreshold % 100 !== 0) {
        return {
            error: { code: 'WHOLE_PIECES_ONLY', message: 'Use whole pieces for the low-stock threshold.' },
        };
    }

    if (typeof location !== 'string' || trimmedLocation.length > 200
        || typeof specification !== 'string' || trimmedSpec.length > 1000
        || typeof reason !== 'string' || trimmedReason.length > 2000) {
        return {
            error: { code: 'INVALID_DETAILS', message: 'Check the location, specification, and stock reason lengths.' },
        };
    }

    return {
        value: {
            trimmedCode,
            trimmedName,
            trimmedLocation,
            trimmedSpec,
            trimmedReason,
            type,
            categoryId,
            unit,
            returnPolicy,
            initialStock,
            lowStockThreshold,
        },
    };
}

function validAdjustment(id, body) {
    const { adjustmentType, quantity, expectedUpdatedAt, reason, operationId } = body ?? {};

    return uuidPattern.test(id) && typeof operationId === 'string' && uuidPattern.test(operationId)
        && validTimestamp(expectedUpdatedAt) && ['add', 'remove'].includes(adjustmentType)
        && isStoredQuantity(quantity, { allowZero: false })
        && typeof reason === 'string' && reason.trim().length >= 3 && reason.length <= 2000;
}

module.exports = { parsePagination, parseNewItem, validAdjustment };
