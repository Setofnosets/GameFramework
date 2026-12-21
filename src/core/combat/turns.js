/**
 * Turn & action-economy rules shared by the Tactical and Traditional boards.
 * Each unit gets, per turn: a movement budget (cells), one action and one bonus action.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

/** Which budget slot an action spends. 'none' = free (Wait ends the turn without spending anything). */
const ACTION_SLOT = {
    move: 'move',
    attack: 'action',
    multiattack: 'action',
    skill: 'action',
    spell: 'action',
    use_item: 'action',
    defend: 'action',
    dash: 'action',
    flee: 'action',
    surrender: 'action',
    stabilize: 'action',
    transform: 'action',
    revert_form: 'action',
    wait: 'none',
};

const BONUS_ACTION_RE = /\bbonus[\s-]action\b/i;

export function freshBudget(unit) {
    return { move: Math.max(0, Number(unit?.move ?? 5)), action: true, bonus: true };
}

export function ensureBudget(unit) {
    if (unit && (!unit.budget || typeof unit.budget !== 'object')) unit.budget = freshBudget(unit);
    return unit?.budget;
}

/** True when a skill is used with the bonus action instead of the main action. */
export function isBonusActionSkill(skill) {
    if (!skill) return false;
    if (skill.mechanics?.bonusAction) return true;
    return BONUS_ACTION_RE.test(`${skill.effectSummary || ''} ${skill.effect || ''}`);
}

export function getActionSlot(action = {}, skill = null) {
    if ((action.type === 'skill' || action.type === 'spell') && isBonusActionSkill(skill)) return 'bonus';
    return ACTION_SLOT[action.type] || 'action';
}

/** A unit that still takes turns: alive, on the field, not standing back. */
export function takesTurns(unit) {
    return Boolean(unit) && !unit.defeated && !unit.fled && !unit.observing;
}

/** AI acts for enemies, non-party allies, and party allies while the PC observes with auto-control on. */
export function isAiControlled(board, unit) {
    if (!unit) return false;
    if (unit.control === 'ai' || unit.side === 'enemy') return true;
    if (unit.id === 'pc') return false;
    const pcObserving = (board?.units || []).some(u => u.id === 'pc' && u.observing);
    return Boolean(board?.observerAutoControlAllies && pcObserving);
}

export function isUnitsTurn(board, unit) {
    if (!board || !unit || board.finished || board.phase === 'deployment') return false;
    if (!takesTurns(unit) || unit.turnDone) return false;
    if (board.turnStyle === 'initiative') return board.activeUnitId === unit.id;
    return (board.activeSide || 'ally') === unit.side;
}

/** Why a unit may not take an action right now, or '' when it may. */
export function whyCannotAct(board, unit, slot) {
    if (!board || !unit) return 'Invalid actor';
    if (board.finished) return 'Encounter already finished';
    if (board.phase === 'deployment') return 'Finish deployment first';
    if (!takesTurns(unit)) return `${unit.name} is out of the fight`;
    if (!isUnitsTurn(board, unit)) return `It is not ${unit.name}'s turn`;
    const budget = ensureBudget(unit);
    if (slot === 'action' && !budget.action) return `${unit.name} has already used their action`;
    if (slot === 'bonus' && !budget.bonus) return `${unit.name} has already used their bonus action`;
    if (slot === 'move' && budget.move <= 0) return `${unit.name} has no movement left`;
    return '';
}

/** Short human label for a unit's remaining budget, e.g. "Move 3/6 · Action ready · Bonus used". */
export function describeBudget(unit) {
    const b = ensureBudget(unit);
    const total = Math.max(0, Number(unit?.move ?? 5)) + Math.max(0, Number(unit?.dashBonus || 0));
    return `Move ${b.move}/${total} · Action ${b.action ? 'ready' : 'used'} · Bonus ${b.bonus ? 'ready' : 'used'}`;
}
