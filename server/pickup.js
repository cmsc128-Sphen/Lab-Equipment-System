const defaultPickupInstructions = 'Collect your prepared items from laboratory staff. Have your request reference ready.';

function getPickupInstructions(env = process.env) {
    const instructions = env.PICKUP_INSTRUCTIONS?.trim() || defaultPickupInstructions;

    if (instructions.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(instructions)) {
        throw new Error('PICKUP_INSTRUCTIONS must be plain text of at most 2000 characters.');
    }

    return instructions;
}

module.exports = { getPickupInstructions };
