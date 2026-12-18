/**
 * Point Allocation / Progression Engine.
 * Optional, per-system point pools (Attribute Points, Skill Ranks, ...) that are granted on level-up
 * (or by the GM / an opt-in AI award) and spent by the player from the UI.
 *
 * - Pools are configured on the RpgSystemSchema under `progression` (custom systems get it for free).
 * - Grants are evaluated once, at grant time, and frozen into the character's progression state.
 * - Caps and costs only look at the character's base score / purchased ranks (gear, class, race
 *   and status bonuses are ignored).
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import { evaluateFormula } from '../scripting/declarative-engine.js';
import { computeAttributeModifier } from './rulesets.js';

export const PROGRESSION_TARGETS = ['attributes', 'skills'];

function slugId(s, fallback = 'pool') {
    return String(s || fallback).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || fallback;
}

function numOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

function exprOr(v, fallback) {
    if (v === null || v === undefined || String(v).trim() === '') return fallback;
    return typeof v === 'number' ? String(v) : String(v).trim();
}

export function normalizeProgressionPool(raw = {}, idx = 0) {
    const target = PROGRESSION_TARGETS.includes(raw.target) ? raw.target : 'attributes';
    return {
        id: slugId(raw.id || raw.label, `pool_${idx + 1}`),
        label: String(raw.label || raw.id || (target === 'skills' ? 'Skill Ranks' : 'Attribute Points')),
        target,
        atCreation: Math.max(0, Math.floor(Number(raw.atCreation) || 0)),
        perLevel: exprOr(raw.perLevel, '0'),
        everyNLevels: Math.max(1, Math.floor(Number(raw.everyNLevels) || 1)),
        cost: exprOr(raw.cost, '1'),
        maxPerLevel: numOrNull(raw.maxPerLevel),
        allowedTargets: Array.isArray(raw.allowedTargets) ? raw.allowedTargets.map(String).filter(Boolean) : [],
        maxRank: target === 'skills' ? (raw.maxRank == null || String(raw.maxRank).trim() === '' ? null : exprOr(raw.maxRank, null)) : null,
        trainCost: target === 'skills' ? numOrNull(raw.trainCost) : null,
        // Currency pools spend the earned balance of a skill-based system (unit.xp) instead of level grants.
        ...(raw.source === 'currency' ? { source: 'currency' } : {}),
    };
}

export function isCurrencyPool(pool) {
    return pool?.source === 'currency';
}

export function normalizeProgression(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const seen = new Set();
    const pools = (Array.isArray(src.pools) ? src.pools : []).map((p, i) => normalizeProgressionPool(p, i)).filter(p => {
        if (seen.has(p.id)) return false;
        seen.add(p.id);
        return true;
    });
    return {
        enabled: Boolean(src.enabled),
        respec: Boolean(src.respec),
        aiBonusAwards: Boolean(src.aiBonusAwards),
        pools,
    };
}

/**
 * Presets for the built-in systems (all shipped disabled). Keyed by ruleset id.
 */
export const PROGRESSION_PRESETS = {
    dnd_lite: {
        enabled: false, respec: false, aiBonusAwards: false,
        pools: [
            { id: 'attr', label: 'Ability Score Points', target: 'attributes', perLevel: '2', everyNLevels: 4, cost: '1', maxPerLevel: 2 },
            { id: 'skill', label: 'Skill Ranks', target: 'skills', perLevel: 'max(1, 2 + mod.INT)', cost: '1', maxRank: 'level + 3', trainCost: 1 },
        ],
    },
    classic_jrpg: {
        enabled: false, respec: false, aiBonusAwards: false,
        pools: [
            { id: 'attr', label: 'Stat Points', target: 'attributes', perLevel: '3', cost: '1' },
        ],
    },
    narrative_lite: {
        enabled: false, respec: false, aiBonusAwards: false,
        pools: [
            { id: 'attr', label: 'Advancement Points', target: 'attributes', perLevel: '1', everyNLevels: 2, cost: '1', maxPerLevel: 1 },
        ],
    },
    scifi_cyberpunk: {
        enabled: false, respec: false, aiBonusAwards: false,
        pools: [
            { id: 'attr', label: 'Stat Points', target: 'attributes', perLevel: '2', cost: '1' },
            { id: 'skill', label: 'Skill Ranks', target: 'skills', perLevel: '2', cost: '1', maxRank: 'level + 2', trainCost: 1 },
        ],
    },
    cultivation_xianxia: {
        enabled: false, respec: false, aiBonusAwards: false,
        pools: [
            { id: 'attr', label: 'Breakthrough Points', target: 'attributes', perLevel: '5', everyNLevels: 3, cost: '1' },
        ],
    },
};

export function getProgressionPreset(rulesetId) {
    const p = PROGRESSION_PRESETS[rulesetId];
    return p ? normalizeProgression(deepClone(p)) : null;
}

/**
 * Snapshot of everything the engine needs from a schema. Stored on the sheet state by `applySchema`
 * so replays stay deterministic even if the live config changes later.
 */
export function buildProgressionRules(schema) {
    if (!schema) return null;
    const prog = normalizeProgression(schema.progression);
    return {
        systemId: String(schema.id || 'custom'),
        ...prog,
        modifierMode: schema.modifierMode || 'd20',
        customModifierFormula: schema.customModifierFormula || '',
        attributes: (schema.attributes || []).map(a => (typeof a === 'string'
            ? { id: a, label: a, default: 10, min: 0, max: 100 }
            : { id: String(a.id), label: String(a.label || a.id), default: Number(a.default ?? 10), min: numOrNull(a.min), max: numOrNull(a.max) })),
        skills: (schema.skills || []).map(s => (typeof s === 'string' ? s : String(s?.name || ''))).filter(Boolean),
        ...(currencyActiveFor(schema) ? { currencyActive: true, currencyLabel: String(schema.advancement.currencyLabel || 'IP') } : {}),
    };
}

/** Skill-based systems with point spending turn XP into a spendable currency (see advancement.js). */
function currencyActiveFor(schema) {
    const adv = schema?.advancement;
    return Boolean(adv && adv.mode === 'skill_based' && (adv.skillGrowth?.currency ?? true));
}

export function isProgressionActive(rules) {
    return Boolean(rules?.enabled && rules.pools?.length);
}

export function getPool(rules, poolId) {
    return (rules?.pools || []).find(p => p.id === poolId) || null;
}

// ── Unit State ──────────────────────────────────────────────────────────────

export function createUnitProgression(unit, rules) {
    return {
        systemId: rules?.systemId || '',
        baseLevel: Math.max(1, Number(unit?.level) || 1),
        pools: {},
        grantedLevels: [],
        creationGranted: false,
        ranks: {},
        ledger: [],
    };
}

/**
 * Ensures the unit carries a progression block for the active system. Switching systems resets it
 * (unspent points and the ledger are cleared); the base level is the level at the time of the reset,
 * so earlier levels are only granted through the one-time retroactive grant.
 */
export function ensureUnitProgression(unit, rules) {
    if (!unit || !rules) return null;
    if (!unit.progression || unit.progression.systemId !== rules.systemId) {
        unit.progression = createUnitProgression(unit, rules);
    }
    const p = unit.progression;
    p.pools = p.pools || {};
    p.grantedLevels = Array.isArray(p.grantedLevels) ? p.grantedLevels : [];
    p.ranks = p.ranks || {};
    p.ledger = Array.isArray(p.ledger) ? p.ledger : [];
    for (const pool of rules.pools || []) {
        if (!p.pools[pool.id]) p.pools[pool.id] = { earned: 0, unspent: 0 };
    }
    return p;
}

function attrDef(rules, id) {
    return (rules?.attributes || []).find(a => a.id === id) || null;
}

function baseScore(unit, rules, id) {
    const raw = unit?.attributes?.[id];
    if (raw !== undefined && Number.isFinite(Number(raw))) return Number(raw);
    const def = attrDef(rules, id);
    return Number(def?.default ?? 10);
}

/** Formula variables for a unit: level, raw scores, `mod.*`, plus extras. */
export function progressionVars(unit, rules, extra = {}) {
    const scores = {};
    const mod = {};
    for (const a of rules?.attributes || []) {
        scores[a.id] = baseScore(unit, rules, a.id);
        mod[a.id] = computeAttributeModifier(scores[a.id], rules.modifierMode, rules.customModifierFormula);
    }
    return { ...scores, mod, level: Math.max(1, Number(unit?.level) || 1), ...extra };
}

function evalNum(expr, vars, fallback = 0) {
    if (expr === null || expr === undefined) return fallback;
    if (typeof expr === 'number') return expr;
    const s = String(expr).trim();
    if (!s) return fallback;
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    try {
        const v = evaluateFormula(s, vars);
        return Number.isFinite(v) ? v : fallback;
    } catch {
        return fallback;
    }
}

/** Points a pool grants when a unit reaches `level` (0 when the level is not a grant step). */
export function computePoolGrantForLevel(pool, unit, rules, level) {
    const lvl = Math.max(1, Number(level) || 1);
    if (lvl <= 1 || isCurrencyPool(pool)) return 0;
    if (lvl % (pool.everyNLevels || 1) !== 0) return 0;
    return Math.max(0, Math.floor(evalNum(pool.perLevel, progressionVars(unit, rules, { level: lvl }), 0)));
}

function addPoints(p, poolId, amount) {
    const slot = p.pools[poolId] || (p.pools[poolId] = { earned: 0, unspent: 0 });
    const n = Math.floor(Number(amount) || 0);
    if (n >= 0) {
        slot.earned += n;
        slot.unspent += n;
        return n;
    }
    const removed = Math.min(slot.unspent, -n);
    slot.unspent -= removed;
    slot.earned = Math.max(0, slot.earned - removed);
    return -removed;
}

/**
 * Grants points for every level crossed above the base level that hasn't paid out yet.
 * Returns a list of human-readable grant notes.
 */
export function grantLevelPoints(unit, rules) {
    if (!isProgressionActive(rules) || !unit) return [];
    const p = ensureUnitProgression(unit, rules);
    const level = Math.max(1, Number(unit.level) || 1);
    const granted = new Set(p.grantedLevels);
    const notes = [];
    for (let lvl = p.baseLevel + 1; lvl <= level; lvl++) {
        if (granted.has(lvl)) continue;
        granted.add(lvl);
        for (const pool of rules.pools) {
            const n = computePoolGrantForLevel(pool, unit, rules, lvl);
            if (n > 0) {
                addPoints(p, pool.id, n);
                notes.push(`+${n} ${pool.label} (Lv.${lvl})`);
            }
        }
    }
    p.grantedLevels = [...granted].sort((a, b) => a - b);
    return notes;
}

/**
 * One-time grant of the creation budget plus every level from 2 up to the base level.
 * Used when progression is turned on mid-campaign and for freshly created characters.
 */
export function grantRetroactivePoints(unit, rules) {
    if (!isProgressionActive(rules) || !unit) return [];
    const p = ensureUnitProgression(unit, rules);
    const notes = [];
    if (!p.creationGranted) {
        p.creationGranted = true;
        for (const pool of rules.pools) {
            if (pool.atCreation > 0 && !isCurrencyPool(pool)) {
                addPoints(p, pool.id, pool.atCreation);
                notes.push(`+${pool.atCreation} ${pool.label} (creation)`);
            }
        }
    }
    p.baseLevel = 1;
    notes.push(...grantLevelPoints(unit, rules));
    return notes;
}

export function hasRetroactiveGrantAvailable(unit, rules) {
    if (!isProgressionActive(rules) || !unit) return false;
    const p = unit.progression;
    if (!p || p.systemId !== rules.systemId) {
        return (Number(unit.level) || 1) > 1 || rules.pools.some(pl => pl.atCreation > 0);
    }
    return p.baseLevel > 1 || (!p.creationGranted && rules.pools.some(pl => pl.atCreation > 0 && !isCurrencyPool(pl)));
}

/** Points a pool can spend right now: its unspent points, or the currency balance for currency pools. */
export function poolBalance(unit, pool) {
    if (isCurrencyPool(pool)) return Math.max(0, Number(unit?.xp) || 0);
    return Number(unit?.progression?.pools?.[pool?.id]?.unspent) || 0;
}

/** Manual GM / AI award (negative amounts remove unspent points). */
export function grantPoints(unit, rules, poolId, amount) {
    if (!isProgressionActive(rules) || !unit) return { ok: false, error: 'Progression is not enabled.' };
    const pool = getPool(rules, poolId);
    if (!pool) return { ok: false, error: `Unknown pool "${poolId}".` };
    const p = ensureUnitProgression(unit, rules);
    const n = addPoints(p, pool.id, amount);
    return { ok: n !== 0, amount: n, pool };
}

// ── Spending ────────────────────────────────────────────────────────────────

function findSkill(unit, name) {
    const lc = String(name || '').toLowerCase();
    return (unit.skills || []).find(s => String(typeof s === 'string' ? s : s?.name || '').toLowerCase() === lc) || null;
}

function spentThisLevel(p, poolId, targetId, level) {
    let total = 0;
    for (const e of p.ledger || []) {
        if (e.pool !== poolId || e.level !== level) continue;
        const ch = e.changes?.[targetId];
        if (ch) total += ch[1] - ch[0];
    }
    return total;
}

export function isTargetAllowed(pool, rules, targetId) {
    if (pool.allowedTargets?.length && !pool.allowedTargets.some(t => t.toLowerCase() === String(targetId).toLowerCase())) return false;
    if (pool.target === 'attributes') return Boolean(attrDef(rules, targetId));
    return true;
}

/**
 * Cost of raising a target by one step from its current value.
 * Attributes: `val` = current base score. Skills: `val` = purchased ranks.
 */
export function stepCost(pool, unit, rules, val) {
    return Math.max(0, Math.ceil(evalNum(pool.cost, progressionVars(unit, rules, { val, score: val, rank: val }), 1)));
}

export function skillRankCap(pool, unit, rules) {
    if (pool.maxRank === null || pool.maxRank === undefined) return null;
    return Math.floor(evalNum(pool.maxRank, progressionVars(unit, rules), 0));
}

/**
 * Validates and applies a purchase: `changes` maps target id (attribute id or skill name) to a
 * positive number of steps. All-or-nothing: on any error the unit is left untouched.
 */
export function spendPoints(unit, rules, poolId, changes = {}) {
    if (!isProgressionActive(rules) || !unit) return { ok: false, errors: ['Progression is not enabled.'] };
    const pool = getPool(rules, poolId);
    if (!pool) return { ok: false, errors: [`Unknown pool "${poolId}".`] };
    if (isCurrencyPool(pool) && !rules.currencyActive) return { ok: false, errors: [`${pool.label} spends earned points, which this system does not use.`] };

    const work = deepClone(unit);
    const p = ensureUnitProgression(work, rules);
    const slot = p.pools[pool.id];
    const level = Math.max(1, Number(work.level) || 1);
    const errors = [];
    const ledgerChanges = {};
    const trained = [];
    let cost = 0;

    for (const [rawTarget, rawSteps] of Object.entries(changes || {})) {
        const steps = Math.floor(Number(rawSteps) || 0);
        if (steps <= 0) continue;

        if (pool.target === 'attributes') {
            const def = attrDef(rules, rawTarget);
            if (!def || !isTargetAllowed(pool, rules, rawTarget)) { errors.push(`${rawTarget} can't be raised with ${pool.label}.`); continue; }
            const id = def.id;
            const before = baseScore(work, rules, id);
            if (pool.maxPerLevel !== null && spentThisLevel(p, pool.id, id, level) + steps > pool.maxPerLevel) {
                errors.push(`${id} can only be raised by ${pool.maxPerLevel} per level.`);
                continue;
            }
            let cur = before;
            for (let i = 0; i < steps; i++) {
                if (def.max !== null && cur + 1 > def.max) { errors.push(`${id} is capped at ${def.max}.`); break; }
                cost += stepCost(pool, work, rules, cur);
                cur += 1;
                work.attributes = { ...(work.attributes || {}), [id]: cur };
            }
            if (cur !== before) ledgerChanges[id] = [before, cur];
        } else {
            if (!isTargetAllowed(pool, rules, rawTarget)) { errors.push(`${rawTarget} can't be raised with ${pool.label}.`); continue; }
            let sk = findSkill(work, rawTarget);
            let name = sk ? (typeof sk === 'string' ? sk : sk.name) : String(rawTarget);
            if (!sk) {
                const known = (rules.skills || []).find(s => s.toLowerCase() === name.toLowerCase());
                if (pool.trainCost === null || !known) { errors.push(`${name} is not a skill this character has.`); continue; }
                name = known;
                cost += pool.trainCost;
                sk = { name, statId: '', bonus: 0, description: `Trained proficiency in ${name}.`, effect: '' };
                work.skills = [...(work.skills || []), sk];
                trained.push(name);
            } else if (typeof sk === 'string') {
                const idx = work.skills.indexOf(sk);
                sk = { name: sk, statId: '', bonus: 0 };
                work.skills[idx] = sk;
            }
            const key = name.toLowerCase();
            if (pool.maxPerLevel !== null && spentThisLevel(p, pool.id, name, level) + steps > pool.maxPerLevel) {
                errors.push(`${name} can only be raised by ${pool.maxPerLevel} per level.`);
                continue;
            }
            const cap = skillRankCap(pool, work, rules);
            const beforeBonus = Number(sk.bonus) || 0;
            let ranks = Number(p.ranks[key]) || 0;
            for (let i = 0; i < steps; i++) {
                if (cap !== null && ranks + 1 > cap) { errors.push(`${name} is capped at ${cap} purchased ranks.`); break; }
                cost += stepCost(pool, work, rules, ranks);
                ranks += 1;
            }
            const gained = ranks - (Number(p.ranks[key]) || 0);
            if (gained > 0) {
                p.ranks[key] = ranks;
                sk.bonus = beforeBonus + gained;
                ledgerChanges[name] = [beforeBonus, sk.bonus];
            }
        }
    }

    if (!errors.length && !Object.keys(ledgerChanges).length) errors.push('Nothing to spend.');
    const balance = poolBalance(work, pool);
    const balanceLabel = isCurrencyPool(pool) ? (rules.currencyLabel || 'IP') : pool.label;
    if (!errors.length && cost > balance) errors.push(`Not enough ${balanceLabel}: need ${cost}, have ${balance}.`);
    if (errors.length) return { ok: false, errors, cost };

    if (isCurrencyPool(pool)) work.xp = balance - cost;
    else slot.unspent -= cost;
    const entry = { level, pool: pool.id, changes: ledgerChanges, cost };
    if (trained.length) entry.trained = trained;
    p.ledger.push(entry);

    Object.assign(unit, work);
    for (const k of Object.keys(unit)) if (!(k in work)) delete unit[k];
    return { ok: true, errors: [], cost, entry, summary: describeLedgerEntry(entry, pool) };
}

export function describeLedgerEntry(entry, pool = null) {
    const isSkill = pool?.target === 'skills';
    const fmt = (n) => (isSkill && n >= 0 ? `+${n}` : String(n));
    const parts = Object.entries(entry?.changes || {}).map(([k, [a, b]]) => `${k} ${fmt(a)}→${fmt(b)}`);
    const trained = entry?.trained?.length ? ` (trained ${entry.trained.join(', ')})` : '';
    return `Raised ${parts.join(', ')}${trained}`;
}

/**
 * Full respec: reverts every ledger purchase (by delta, so GM edits made since are kept) and refunds.
 */
export function respecUnit(unit, rules) {
    if (!isProgressionActive(rules) || !unit) return { ok: false, error: 'Progression is not enabled.' };
    if (!rules.respec) return { ok: false, error: 'Respec is disabled for this system.' };
    const p = ensureUnitProgression(unit, rules);
    if (!p.ledger.length) return { ok: false, error: 'Nothing to refund.' };
    let refunded = 0;
    for (const e of [...p.ledger].reverse()) {
        const pool = getPool(rules, e.pool);
        for (const [k, [a, b]] of Object.entries(e.changes || {})) {
            const d = b - a;
            if (pool?.target === 'skills') {
                const sk = findSkill(unit, k);
                if (sk && typeof sk === 'object') sk.bonus = (Number(sk.bonus) || 0) - d;
            } else if (unit.attributes && unit.attributes[k] !== undefined) {
                unit.attributes[k] = Number(unit.attributes[k]) - d;
            }
        }
        for (const t of e.trained || []) {
            unit.skills = (unit.skills || []).filter(s => !(typeof s === 'object' && String(s.name).toLowerCase() === t.toLowerCase() && (Number(s.bonus) || 0) <= 0));
        }
        const slot = p.pools[e.pool];
        if (isCurrencyPool(pool)) unit.xp = (Number(unit.xp) || 0) + e.cost;
        else if (slot) slot.unspent += e.cost;
        refunded += e.cost;
    }
    p.ledger = [];
    p.ranks = {};
    return { ok: true, refunded };
}

export function totalUnspent(unit, rules) {
    if (!isProgressionActive(rules) || unit?.progression?.systemId !== rules.systemId) return 0;
    return rules.pools.filter(pl => !isCurrencyPool(pl)).reduce((n, pl) => n + (Number(unit.progression.pools?.[pl.id]?.unspent) || 0), 0);
}

/** "2 Attribute Points, 3 Skill Ranks" or '' */
export function unspentSummary(unit, rules) {
    if (!isProgressionActive(rules) || unit?.progression?.systemId !== rules.systemId) return '';
    return rules.pools
        .filter(pl => !isCurrencyPool(pl))
        .map(pl => ({ pl, n: Number(unit.progression.pools?.[pl.id]?.unspent) || 0 }))
        .filter(x => x.n > 0)
        .map(x => `${x.n} ${x.pl.label}`)
        .join(', ');
}

// ── Formula Validation ──────────────────────────────────────────────────────

const FORMULA_FNS = new Set(['min', 'max', 'floor', 'ceil', 'round', 'abs', 'clamp', 'pow']);

/**
 * Checks a progression formula against the system's stats. Returns '' when valid, otherwise a short
 * error. Catches characters the evaluator rejects and unknown names (which would silently count as 0).
 */
export function validateProgressionFormula(expr, attributeIds = [], { allowVal = false, required = true } = {}) {
    const s = String(expr ?? '').trim();
    if (!s) return required ? 'A formula is required.' : '';
    const bad = s.match(/[^A-Za-z0-9_.\s+\-*/%(),]/);
    if (bad) return `Unexpected character "${bad[0]}".`;
    let depth = 0;
    for (const ch of s) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (depth < 0) break;
    }
    if (depth !== 0) return 'Unbalanced parentheses.';
    const ids = new Set(attributeIds.map(String));
    const re = /[A-Za-z_][A-Za-z0-9_.]*/g;
    let m;
    while ((m = re.exec(s))) {
        const name = m[0];
        const after = s.slice(m.index + name.length).trimStart();
        if (after.startsWith('(')) {
            if (!FORMULA_FNS.has(name.toLowerCase())) return `Unknown function "${name}".`;
            continue;
        }
        if (name === 'level') continue;
        if ((name === 'val' || name === 'score' || name === 'rank') && allowVal) continue;
        if (ids.has(name)) continue;
        if (name.startsWith('mod.') && ids.has(name.slice(4))) continue;
        const hint = (name === 'val' || name === 'score' || name === 'rank') ? ' (only allowed in cost)' : '';
        return `Unknown name "${name}"${hint}.`;
    }
    try {
        evaluateFormula(s, {});
    } catch (err) {
        return String(err?.message || 'Invalid formula.');
    }
    return '';
}

/** Validation errors for a whole progression block, keyed `${poolIndex}.${field}`. */
export function validateProgressionConfig(progression, attributeIds = []) {
    const errors = {};
    (progression?.pools || []).forEach((pool, idx) => {
        const check = (field, opts) => {
            const err = validateProgressionFormula(pool[field], attributeIds, opts);
            if (err) errors[`${idx}.${field}`] = err;
        };
        check('perLevel', {});
        check('cost', { allowVal: true });
        if (pool.target === 'skills') check('maxRank', { required: false });
    });
    return errors;
}
