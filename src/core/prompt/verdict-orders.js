/**
 * Writing orders attached to a resolved verdict (narrative branch, dice check, finished fight).
 * They travel with the result, right before the narrator writes, so a loss is not softened in prose.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

const NO_RESCUE = 'No rescue, lucky interruption, mercy or second wind unless the story had already set it up.';

const BRANCH_ORDERS = {
    triumph: 'Write it as a full win. Do not add a hidden cost.',
    success: 'Write it as a real success. Do not take it back with a new complication in the same reply.',
    mixed: 'Show both the gain and the price in this reply. The price must be concrete and must last beyond this scene.',
    complication: 'The new problem lands in this reply and changes the situation. Do not resolve it here.',
    failure: `The goal is not reached. Show the loss happening and name what is lost or changed. ${NO_RESCUE} Do not turn it into a partial win. End inside the new situation, not at the moment before it.`,
};

const DICE_ORDERS = {
    crit_success: BRANCH_ORDERS.triumph,
    success: BRANCH_ORDERS.success,
    fail: `The attempt does not work. Show a concrete consequence that changes the situation; "nothing happens" is not enough. ${NO_RESCUE}`,
    crit_fail: `The attempt goes badly wrong. Show a serious, lasting consequence. ${NO_RESCUE}`,
};

const wrap = (text) => (text ? `Writing orders: this result is canon. ${text}` : '');

/** Orders for a chosen narrative branch tier; '' for an unknown tier. */
export function branchVerdictOrders(tier) {
    return wrap(BRANCH_ORDERS[String(tier || '').toLowerCase()]);
}

/** Orders for a dice verdict (`resolveCommittedRoll().verdict`); '' for an unknown verdict. */
export function diceVerdictOrders(verdict) {
    return wrap(DICE_ORDERS[verdict]);
}

/** Aftermath instruction for a finished combat board. */
export function combatAftermathOrders(outcome) {
    if (outcome === 'defeat' || outcome === 'surrender') {
        const lost = outcome === 'surrender' ? 'The party surrendered' : 'The party lost this fight';
        return `Narrate the immediate aftermath without re-rolling combat. ${lost}, and that is canon. The winners now act on what they want, and the party loses something concrete that fits the tone of the story. ${NO_RESCUE}`;
    }
    return 'Narrate the immediate aftermath cleanly without re-rolling combat.';
}
