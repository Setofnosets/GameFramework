/**
 * Deeper combat rules shared by the Tactical and Traditional boards:
 * pacing presets, advantage / disadvantage, damage types, downed allies and death saves,
 * enemy morale, and front / back rows for the Traditional board.
 * Pure JS — zero DOM/SillyTavern dependencies. Functions that change state mutate the
 * (already cloned) board they are given, like the rest of the engine internals.
 */

import { chebyshevDistance } from './aoe.js';

// ── Pacing ────────────────────────────────────────────────────────────────

export const PACING_PRESETS = {
    standard: {
        id: 'standard',
        label: 'Standard',
        description: 'Allies at 0 HP go down and make death saves (DC 10). Enemies can break and run.',
        deathSaves: true,
        deathSaveDc: 10,
        instantDeath: true,
        morale: true,
        moraleDc: 10,
        enemyHpMult: 1,
    },
    gritty: {
        id: 'gritty',
        label: 'Gritty',
        description: 'Tougher enemies (+25% HP) who rarely break. Death saves are DC 12.',
        deathSaves: true,
        deathSaveDc: 12,
        instantDeath: true,
        morale: true,
        moraleDc: 7,
        enemyHpMult: 1.25,
    },
    forgiving: {
        id: 'forgiving',
        label: 'Forgiving',
        description: 'Weaker enemies (-20% HP) who break sooner. Death saves are DC 8, and no instant death.',
        deathSaves: true,
        deathSaveDc: 8,
        instantDeath: false,
        morale: true,
        moraleDc: 13,
        enemyHpMult: 0.8,
    },
};

export function getPacingRules(id = 'standard', overrides = {}) {
    const base = PACING_PRESETS[id] || PACING_PRESETS.standard;
    return { ...base, ...(overrides && typeof overrides === 'object' ? overrides : {}) };
}

// ── Status helpers ────────────────────────────────────────────────────────

function statusNames(unit) {
    return (unit?.statuses || []).map(s => String(typeof s === 'string' ? s : (s?.name || s?.behavior || '')).toLowerCase());
}

export function hasStatus(unit, re) {
    return statusNames(unit).some(n => re.test(n));
}

// ── Advantage / disadvantage ─────────────────────────────────────────────

const IMPAIRED_ATTACKER_RE = /poison|blind|frighten|prone|restrain|exhaust|grappl|daze/;
const EXPOSED_TARGET_RE = /stun|paraly|restrain|unconscious|helpless|sleep|blind/;
const HIDDEN_RE = /hidden|invisib/;

/**
 * Works out whether an attack roll has advantage or disadvantage, with the reasons.
 * `ranged` is true for weapon or spell attacks with reach beyond one cell.
 */
export function getAttackMode(board, actor, target, { ranged = false } = {}) {
    const adv = [];
    const dis = [];
    if (!actor || !target) return { mode: 'normal', adv, dis };
    const names = statusNames(target);
    if (names.includes('defending')) dis.push(`${target.name} is defending`);
    if (hasStatus(target, EXPOSED_TARGET_RE)) adv.push(`${target.name} is helpless`);
    if (hasStatus(target, /prone/)) (ranged ? dis : adv).push(`${target.name} is prone`);
    if (hasStatus(target, HIDDEN_RE)) dis.push(`${target.name} is hidden`);
    if (hasStatus(actor, IMPAIRED_ATTACKER_RE)) dis.push(`${actor.name} is impaired`);
    if (hasStatus(actor, HIDDEN_RE)) adv.push(`${actor.name} is unseen`);
    if (ranged && board?.mode === 'tactical') {
        const threatened = (board.units || []).some(u => !u.defeated && u.side !== actor.side && u.id !== target.id
            && chebyshevDistance(actor, u) <= 1);
        if (threatened || chebyshevDistance(actor, target) <= 1) dis.push('ranged attack in melee');
    }
    const mode = adv.length && !dis.length ? 'adv' : dis.length && !adv.length ? 'dis' : 'normal';
    return { mode, adv, dis };
}

/** Rolls a d20 with advantage ('adv'), disadvantage ('dis') or straight. */
export function rollD20(rng, mode = 'normal') {
    const a = rng.nextInt(1, 20);
    if (mode !== 'adv' && mode !== 'dis') return { d20: a, rolls: [a] };
    const b = rng.nextInt(1, 20);
    return { d20: mode === 'adv' ? Math.max(a, b) : Math.min(a, b), rolls: [a, b] };
}

/** Chance to hit as a whole percentage, given the d20 face needed and the roll mode. */
export function hitChancePct(needed, mode = 'normal') {
    const n = Math.max(2, Math.min(20, Number(needed) || 20));
    const p = (21 - n) / 20;
    const q = mode === 'adv' ? 1 - (1 - p) ** 2 : mode === 'dis' ? p * p : p;
    return Math.round(q * 100);
}

export function describeMode(m) {
    if (!m || m.mode === 'normal') return (m?.adv?.length && m?.dis?.length) ? 'advantage and disadvantage cancel' : '';
    return m.mode === 'adv' ? `advantage (${m.adv.join(', ')})` : `disadvantage (${m.dis.join(', ')})`;
}

// ── Damage types ─────────────────────────────────────────────────────────

export const DAMAGE_TYPES = ['slashing', 'piercing', 'bludgeoning', 'fire', 'cold', 'lightning', 'thunder', 'acid', 'poison', 'necrotic', 'radiant', 'psychic', 'force'];
const PHYSICAL = new Set(['slashing', 'piercing', 'bludgeoning', 'physical']);

const TYPE_PATTERNS = [
    ['fire', /fire|flame|burn|ember|blaze|inferno|scorch|magma|lava|fireball/],
    ['cold', /cold|frost|ice|freez|chill|snow|glacial|rime/],
    ['lightning', /lightning|shock|thunderbolt|electric|spark|storm/],
    ['thunder', /thunder|sonic|boom|shockwave/],
    ['acid', /acid|corros|caustic|dissolv/],
    ['poison', /poison|venom|toxic|blight/],
    ['necrotic', /necrot|drain|wither|\brot\b|death|shadow|soul/],
    ['radiant', /radiant|holy|sacred|divine|smite|\blight\b/],
    ['psychic', /psychic|mind|psion|dread|terror/],
    ['force', /force|arcane|magic missile|eldritch/],
    ['piercing', /pierc|arrow|bolt|bite|spear|stab|dagger|fang|sting|rapier|\bbow/],
    ['bludgeoning', /bludgeon|club|mace|hammer|fist|punch|slam|crush|smash|stomp|maul|staff/],
    ['slashing', /slash|sword|axe|blade|cleave|scimitar|claws?|talon|scythe/],
];

/** First damage type named or implied in the text, or `fallback`. */
export function inferDamageType(text = '', fallback = '') {
    const t = String(text || '').toLowerCase();
    if (!t) return fallback;
    for (const type of DAMAGE_TYPES) {
        if (new RegExp(`\\b${type}\\b`).test(t)) return type;
    }
    for (const [type, re] of TYPE_PATTERNS) if (re.test(t)) return type;
    return fallback;
}

export function getSkillDamageType(skill) {
    if (!skill) return '';
    const explicit = String(skill.damageType || skill.mechanics?.damageType || '').toLowerCase();
    if (explicit) return explicit;
    return inferDamageType(`${skill.name || ''} ${skill.effectSummary || ''} ${skill.description || ''} ${skill.effect || ''}`, '');
}

function normList(v) {
    if (!v) return [];
    const arr = Array.isArray(v) ? v : String(v).split(/[,;]/);
    return [...new Set(arr.map(x => String(x || '').toLowerCase().trim()).filter(Boolean))];
}

export function normalizeDamageTraits(u = {}) {
    return {
        resistances: normList(u.resistances),
        immunities: normList(u.immunities),
        vulnerabilities: normList(u.vulnerabilities),
    };
}

function traitMatches(list, type) {
    if (!type) return false;
    return list.some(t => t === type || (t === 'physical' && PHYSICAL.has(type)) || (t === 'all' && type));
}

/** Applies immunity (0), resistance (half) or vulnerability (double) for one damage type. */
export function applyDamageTraits(unit, dmg, type) {
    const amount = Math.max(0, Number(dmg) || 0);
    if (!unit || !type || !amount) return { dmg: amount, tag: '' };
    if (traitMatches(unit.immunities || [], type)) return { dmg: 0, tag: 'immune' };
    const resist = traitMatches(unit.resistances || [], type);
    const vuln = traitMatches(unit.vulnerabilities || [], type);
    if (resist && !vuln) return { dmg: Math.floor(amount / 2), tag: 'resisted' };
    if (vuln && !resist) return { dmg: amount * 2, tag: 'vulnerable' };
    return { dmg: amount, tag: '' };
}

export function describeDamageTag(tag, type) {
    if (!tag) return type ? ` ${type}` : '';
    return ` ${type}, ${tag}`;
}

// ── Downed allies and death saves ────────────────────────────────────────

/** True for an ally at 0 HP who is still making death saves (or stable). */
export function isDowned(u) {
    return Boolean(u?.downed && !u?.dead);
}

/**
 * Called when an ally hits 0 HP: drops them (out of the turn order, but alive) or kills them
 * outright when the hit's overflow reaches their max HP and the pacing allows instant death.
 */
export function knockDown(board, unit, overflow = 0) {
    const rules = board.rules || getPacingRules();
    unit.hp = 0;
    unit.defeated = true;
    if (rules.instantDeath && overflow >= unit.maxHp) {
        unit.dead = true;
        unit.downed = false;
        board.log.push(`${unit.name} was slain outright (${overflow} damage past 0 HP)!`);
        return 'dead';
    }
    unit.downed = true;
    unit.stable = false;
    unit.deathSaves = { successes: 0, failures: 0 };
    board.log.push(`${unit.name} is down and dying! Heal or stabilize them before three death saves fail.`);
    return 'downed';
}

/** Brings a downed ally back with some HP. They act again from their next turn. */
export function reviveUnit(board, unit, hp = 1) {
    if (!isDowned(unit)) return false;
    unit.hp = Math.max(1, Math.min(unit.maxHp, Math.round(hp)));
    unit.defeated = false;
    unit.downed = false;
    unit.stable = false;
    unit.deathSaves = null;
    unit.turnDone = true;
    board.log.push(`${unit.name} is back on their feet with ${unit.hp} HP!`);
    return true;
}

/** One death save. Natural 20 revives at 1 HP, natural 1 counts as two failures. */
export function rollDeathSave(board, unit, rng) {
    if (!isDowned(unit) || unit.stable) return null;
    const rules = board.rules || getPacingRules();
    const dc = Number(rules.deathSaveDc || 10);
    const d20 = rng.nextInt(1, 20);
    const ds = unit.deathSaves || (unit.deathSaves = { successes: 0, failures: 0 });
    if (d20 === 20) {
        board.log.push(`${unit.name} death save: natural 20!`);
        reviveUnit(board, unit, 1);
        return 'revived';
    }
    if (d20 === 1) ds.failures += 2;
    else if (d20 >= dc) ds.successes += 1;
    else ds.failures += 1;
    board.log.push(`${unit.name} death save (${d20} vs DC ${dc}): ${ds.successes} success / ${Math.min(3, ds.failures)} fail.`);
    if (ds.failures >= 3) {
        unit.dead = true;
        unit.downed = false;
        board.log.push(`${unit.name} has died.`);
        return 'dead';
    }
    if (ds.successes >= 3) {
        unit.stable = true;
        board.log.push(`${unit.name} is stable, unconscious at 0 HP.`);
        return 'stable';
    }
    return d20 >= dc ? 'success' : 'failure';
}

/** Start of each round: every dying ally rolls a death save. */
export function rollDeathSavesForRound(board, rng) {
    const rules = board.rules || getPacingRules();
    if (!rules.deathSaves) return;
    for (const u of board.units || []) {
        if (isDowned(u) && !u.stable) rollDeathSave(board, u, rng);
    }
}

/** Stabilize: an adjacent ally makes a DC 10 check to stop a dying ally's death saves. */
export function stabilizeCheck(board, actor, target, rng) {
    const bonus = Math.max(0, Number(actor?.saves?.will ?? 0));
    const d20 = rng.nextInt(1, 20);
    const ok = d20 + bonus >= 10;
    if (ok) target.stable = true;
    board.log.push(`${actor.name} tries to stabilize ${target.name} (${d20}+${bonus} vs DC 10): ${ok ? 'stable' : 'failed'}.`);
    return ok;
}

// ── Enemy morale ─────────────────────────────────────────────────────────

const FEARLESS_RE = /skeleton|zombie|ghoul|undead|lich|wraith|ghost|golem|construct|automaton|ooze|slime|elemental|mindless/i;

export function isFearless(u) {
    return Boolean(u?.fearless || u?.isBoss || FEARLESS_RE.test(String(u?.name || '')));
}

export function isRouted(u) {
    return hasStatus(u, /^routed$/);
}

/** One morale check for one enemy. Willpower helps: full resolve +2, shaken (below a quarter) -2. */
export function moraleCheck(board, unit, rng, why = '') {
    if (!unit || unit.defeated || isFearless(unit) || isRouted(unit)) return null;
    const rules = board.rules || getPacingRules();
    const dc = Number(rules.moraleDc || 10);
    const ratio = unit.maxWillpower ? unit.willpower / unit.maxWillpower : 1;
    const mod = Number(unit.morale || 0) + (ratio >= 0.75 ? 2 : ratio < 0.25 ? -2 : 0);
    const d20 = rng.nextInt(1, 20);
    const held = d20 + mod >= dc;
    if (held) {
        board.log.push(`[MORALE] ${unit.name} holds firm${why ? ` (${why})` : ''}: ${d20}${mod >= 0 ? '+' : ''}${mod} vs DC ${dc}.`);
        return 'held';
    }
    unit.statuses.push('Routed');
    board.log.push(`[MORALE] ${unit.name} breaks${why ? ` (${why})` : ''}: ${d20}${mod >= 0 ? '+' : ''}${mod} vs DC ${dc}. They will try to escape or give up.`);
    return 'routed';
}

/**
 * Runs the morale checks owed after something happened: the leader falling, the side losing
 * half its number (once), or one enemy dropping below a quarter of its HP (once each).
 */
export function evaluateMorale(board, rng) {
    const rules = board.rules || getPacingRules();
    if (!rules.morale) return;
    const enemies = (board.units || []).filter(u => u.side === 'enemy');
    if (!enemies.length) return;
    const standing = enemies.filter(u => !u.defeated);
    if (!standing.length) return;
    board.morale = board.morale || { leaderFell: false, halfLost: false };

    const leaderDown = enemies.some(u => (u.isBoss || u.tier === 'boss' || u.leader) && u.defeated);
    if (leaderDown && !board.morale.leaderFell) {
        board.morale.leaderFell = true;
        for (const u of standing) moraleCheck(board, u, rng, 'their leader fell');
    }
    const startCount = Number(board.morale.startCount || enemies.length);
    board.morale.startCount = startCount;
    if (!board.morale.halfLost && standing.length <= startCount / 2 && startCount > 1) {
        board.morale.halfLost = true;
        for (const u of standing.filter(x => !x.defeated)) moraleCheck(board, u, rng, 'half their side is down');
    }
    for (const u of standing) {
        if (u.defeated || u._moraleLowChecked) continue;
        if (u.hp > 0 && u.hp <= u.maxHp * 0.25) {
            u._moraleLowChecked = true;
            moraleCheck(board, u, rng, 'badly hurt');
        }
    }
}

// ── Traditional front / back rows ────────────────────────────────────────

export function defaultRow(u) {
    if (u?.row === 'front' || u?.row === 'back') return u.row;
    return Number(u?.range || 1) > 1 ? 'back' : 'front';
}

/**
 * Traditional board: a melee attack (reach 1) cannot reach the back row while the target's
 * side still has someone standing in the front row.
 */
export function rowBlockReason(board, actor, target, reach = 1) {
    if (!board || board.mode !== 'traditional' || !target || Number(reach) > 1) return '';
    if (defaultRow(target) !== 'back') return '';
    const screen = (board.units || []).some(u => u.side === target.side && !u.defeated && u.id !== target.id && defaultRow(u) === 'front');
    return screen ? `${target.name} is in the back row, screened by the front line` : '';
}
