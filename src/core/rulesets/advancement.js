/**
 * Advancement Profiles: how characters grow in a game system.
 * One `advancement` block on the RpgSystemSchema (next to `progression`) decides the mode
 * (XP levels, milestone, skill-based, none), the XP curve, level cap, counting, level-up flow,
 * named tiers, what each level grants (HP / Willpower / resources / proficiency), how XP is
 * earned (Clerk sizes, combat, quests, bench missions, pacing), party XP and skill growth.
 *
 * A schema WITHOUT an `advancement` block uses the "classic" profile, which reproduces the
 * original behaviour exactly: 100 XP, x1.5 per level (rounded), reset each level, confirm, no cap,
 * PC-only XP.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import { evaluateFormula } from '../scripting/declarative-engine.js';
import { progressionVars } from './progression.js';
import { STARTER_CLASSES } from './classes.js';

export const ADVANCEMENT_MODES = ['xp_levels', 'milestone', 'skill_based', 'none'];
export const CURVE_TYPES = ['geometric', 'table', 'formula'];
export const XP_COUNTING = ['reset', 'cumulative'];
export const LEVEL_UP_FLOWS = ['confirm', 'auto'];
export const XP_SIZES = ['minor', 'moderate', 'major', 'milestone'];
export const XP_SIZE_UNITS = ['percent', 'absolute'];
export const PACING_MULTIPLIERS = { slow: 0.5, normal: 1, fast: 1.5 };
export const PARTY_XP_MODES = ['shared', 'split', 'pc_only', 'off'];
export const SKILL_RESOLUTIONS = ['auto', 'confirm', 'roll'];
export const ENEMY_TIERS = ['minion', 'soldier', 'elite', 'boss', 'legendary'];

export const DEFAULT_XP_SIZES = {
    percent: { minor: 10, moderate: 25, major: 50, milestone: 100 },
    absolute: { minor: 1, moderate: 3, major: 5, milestone: 10 },
};
export const DEFAULT_COMBAT_TIERS = {
    percent: { minion: 5, soldier: 10, elite: 20, boss: 40, legendary: 60 },
    absolute: { minion: 1, soldier: 1, elite: 2, boss: 4, legendary: 6 },
};
export const DEFAULT_SKILL_TICKS = { minor: 5, moderate: 12, major: 25 };

const MAX_LEVEL_LOOP = 1000;

function numOr(v, fallback) {
    if (v === null || v === undefined || v === '') return fallback;
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
}

function intOrNull(v) {
    if (v === null || v === undefined || String(v).trim() === '') return null;
    const n = Math.floor(Number(v));
    return Number.isFinite(n) && n > 0 ? n : null;
}

function pick(v, list, fallback) {
    return list.includes(v) ? v : fallback;
}

function str(v, fallback = '') {
    if (v === null || v === undefined) return fallback;
    const s = String(v).trim();
    return s || fallback;
}

function exprStr(v) {
    if (v === null || v === undefined) return '';
    return typeof v === 'number' ? String(v) : String(v).trim();
}

function normalizeSizeMap(raw, defaults) {
    const out = {};
    for (const k of Object.keys(defaults)) out[k] = Math.max(0, numOr(raw?.[k], defaults[k]));
    return out;
}

function normalizeTiers(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
        .map(t => ({
            name: str(t?.name, ''),
            from: Math.max(1, Math.floor(numOr(t?.from, 1))),
            to: Math.max(1, Math.floor(numOr(t?.to, numOr(t?.from, 1)))),
        }))
        .filter(t => t.name)
        .map(t => (t.to < t.from ? { ...t, to: t.from } : t))
        .sort((a, b) => a.from - b.from);
}

function normalizeResourceGrants(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const [k, v] of Object.entries(raw)) {
        const id = String(k).trim();
        const e = exprStr(v);
        if (id && e) out[id] = e;
    }
    return out;
}

/** The profile used by schemas without an `advancement` block (original behaviour). */
export function classicAdvancement() {
    const adv = normalizeAdvancement({
        mode: 'xp_levels',
        curve: { type: 'geometric', base: 100, multiplier: 1.5 },
        counting: 'reset',
        levelUp: 'confirm',
        levelCap: null,
        partyXp: 'off',
        xp: { sources: { clerk: true, combat: false, quests: false, bench: true } },
    });
    adv.classic = true;
    return adv;
}

/**
 * Normalizes a raw advancement block. `null` / missing -> classic profile.
 * Every field has a default so older or partial blocks keep working.
 */
export function normalizeAdvancement(raw) {
    if (!raw || typeof raw !== 'object') return classicAdvancement();
    const mode = pick(raw.mode, ADVANCEMENT_MODES, 'xp_levels');
    const curveRaw = raw.curve && typeof raw.curve === 'object' ? raw.curve : {};
    const table = (Array.isArray(curveRaw.table) ? curveRaw.table : [])
        .map(n => Math.floor(Number(n)))
        .filter(n => Number.isFinite(n) && n > 0);
    const xpRaw = raw.xp && typeof raw.xp === 'object' ? raw.xp : {};
    const sizeUnit = pick(xpRaw.sizeUnit, XP_SIZE_UNITS, mode === 'skill_based' ? 'absolute' : 'percent');
    const srcRaw = xpRaw.sources && typeof xpRaw.sources === 'object' ? xpRaw.sources : {};
    const bool = (v, d) => (v === undefined || v === null ? d : Boolean(v));
    const sgRaw = raw.skillGrowth && typeof raw.skillGrowth === 'object' ? raw.skillGrowth : {};
    const grantsRaw = raw.grants && typeof raw.grants === 'object' ? raw.grants : {};
    const startLevel = Math.max(1, Math.floor(numOr(raw.startLevel, 1)));
    let levelCap = intOrNull(raw.levelCap);
    if (levelCap !== null && levelCap < startLevel) levelCap = startLevel;

    return {
        mode,
        xpLabel: str(raw.xpLabel, 'XP').slice(0, 24),
        levelLabel: str(raw.levelLabel, 'Lv.').slice(0, 24),
        currencyLabel: str(raw.currencyLabel, 'IP').slice(0, 24),
        startLevel,
        levelCap,
        curve: {
            type: pick(curveRaw.type, CURVE_TYPES, 'geometric'),
            base: Math.max(1, Math.round(numOr(curveRaw.base, 100))),
            multiplier: Math.max(1, numOr(curveRaw.multiplier, 1.5)),
            table,
            formula: exprStr(curveRaw.formula),
        },
        counting: pick(raw.counting, XP_COUNTING, 'reset'),
        levelUp: pick(raw.levelUp, LEVEL_UP_FLOWS, 'confirm'),
        tiers: normalizeTiers(raw.tiers),
        grants: {
            hpPerLevel: exprStr(grantsRaw.hpPerLevel),
            willpowerPerLevel: exprStr(grantsRaw.willpowerPerLevel),
            resourcesPerLevel: normalizeResourceGrants(grantsRaw.resourcesPerLevel),
            profBonus: exprStr(grantsRaw.profBonus),
        },
        xp: {
            sizeUnit,
            sizes: normalizeSizeMap(xpRaw.sizes, DEFAULT_XP_SIZES[sizeUnit]),
            combatTiers: normalizeSizeMap(xpRaw.combatTiers, DEFAULT_COMBAT_TIERS[sizeUnit]),
            pacing: pick(xpRaw.pacing, Object.keys(PACING_MULTIPLIERS), 'normal'),
            questDefault: pick(xpRaw.questDefault, XP_SIZES, 'major'),
            sources: {
                clerk: bool(srcRaw.clerk, true),
                combat: bool(srcRaw.combat, true),
                quests: bool(srcRaw.quests, true),
                bench: bool(srcRaw.bench, true),
            },
        },
        partyXp: pick(raw.partyXp, PARTY_XP_MODES, 'shared'),
        skillGrowth: {
            currency: bool(sgRaw.currency, mode === 'skill_based'),
            byUse: bool(sgRaw.byUse, false),
            speed: Math.max(0.25, Math.min(4, numOr(sgRaw.speed, 1))),
            resolution: pick(sgRaw.resolution, SKILL_RESOLUTIONS, 'confirm'),
            rollScale: Math.max(0, numOr(sgRaw.rollScale, 5)),
            maxRank: exprStr(sgRaw.maxRank),
            tierNames: bool(sgRaw.tierNames, false),
            sizes: normalizeSizeMap(sgRaw.sizes, DEFAULT_SKILL_TICKS),
            combatUse: Math.max(0, numOr(sgRaw.combatUse, 3)),
            combatCap: Math.max(0, numOr(sgRaw.combatCap, 9)),
        },
        effectiveLevel: exprStr(raw.effectiveLevel),
    };
}

/** Data stored on the schema (classic marker dropped). */
export function serializeAdvancement(adv) {
    const out = deepClone(normalizeAdvancement(adv));
    delete out.classic;
    return out;
}

export function isClassicAdvancement(adv) {
    return Boolean(adv?.classic);
}

// ── Mode helpers ────────────────────────────────────────────────────────────

/** True when the system has a character level (XP levels or milestones). */
export function hasCharacterLevels(adv) {
    return adv?.mode === 'xp_levels' || adv?.mode === 'milestone';
}

/** True when the system earns XP points (XP levels, or skill-based currency). */
export function earnsXp(adv) {
    if (!adv) return false;
    if (adv.mode === 'xp_levels') return true;
    return adv.mode === 'skill_based' && Boolean(adv.skillGrowth?.currency);
}

export function isCurrencyMode(adv) {
    return adv?.mode === 'skill_based' && Boolean(adv.skillGrowth?.currency);
}

export function skillGrowthByUse(adv) {
    return Boolean(adv && adv.mode !== 'none' && adv.skillGrowth?.byUse);
}

/** Does the Skills sub-tab have anything to show? */
export function skillGrowthActive(adv, progressionActive = false) {
    return skillGrowthByUse(adv) || (isCurrencyMode(adv) && progressionActive);
}

/** Party members get their own XP and level-up flow. */
export function partyEarnsXp(adv) {
    return earnsXp(adv) && (adv.partyXp === 'shared' || adv.partyXp === 'split');
}

// ── Curves ──────────────────────────────────────────────────────────────────

function evalNum(expr, vars, fallback = 0) {
    const s = exprStr(expr);
    if (!s) return fallback;
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    try {
        const v = evaluateFormula(s, vars);
        return Number.isFinite(v) ? v : fallback;
    } catch {
        return fallback;
    }
}

export function atLevelCap(adv, level) {
    return adv?.levelCap !== null && adv?.levelCap !== undefined && Number(level) >= adv.levelCap;
}

function tableCumulative(adv, level) {
    const start = adv.startLevel || 1;
    const t = adv.curve.table;
    const idx = level - start - 1;
    if (idx < 0) return 0;
    if (idx < t.length) return t[idx];
    const last = t[t.length - 1];
    const prev = t.length > 1 ? t[t.length - 2] : 0;
    const step = Math.max(1, last - prev);
    return last + (idx - t.length + 1) * step;
}

/** XP needed to go from `level` to `level + 1` (the per-level requirement). */
export function requirementForLevel(adv, level) {
    const a = adv || classicAdvancement();
    const start = a.startLevel || 1;
    const lvl = Math.max(start, Math.floor(Number(level) || start));
    const c = a.curve;
    if (c.type === 'table' && c.table.length) {
        return Math.max(1, tableCumulative(a, lvl + 1) - tableCumulative(a, lvl));
    }
    if (c.type === 'formula' && c.formula) {
        return Math.max(1, Math.round(evalNum(c.formula, { level: lvl }, c.base)));
    }
    let r = c.base;
    for (let l = start; l < lvl && l - start < MAX_LEVEL_LOOP; l++) r = Math.round(r * c.multiplier);
    return Math.max(1, r);
}

/** Total XP needed to reach `level` from the starting level. */
export function cumulativeThreshold(adv, level) {
    const a = adv || classicAdvancement();
    const start = a.startLevel || 1;
    const lvl = Math.floor(Number(level) || start);
    if (lvl <= start) return 0;
    if (a.curve.type === 'table' && a.curve.table.length) return tableCumulative(a, lvl);
    let total = 0;
    for (let l = start; l < lvl && l - start < MAX_LEVEL_LOOP; l++) total += requirementForLevel(a, l);
    return total;
}

/** The value stored as `unit.xpToNext` for a level (null at the cap). */
export function nextThreshold(adv, level) {
    if (atLevelCap(adv, level)) return null;
    return adv.counting === 'cumulative' ? cumulativeThreshold(adv, level + 1) : requirementForLevel(adv, level);
}

/** XP progress inside the current level: { cur, need, pct, atCap }. */
export function xpProgress(unit, adv) {
    const level = Math.max(1, Number(unit?.level) || 1);
    const xp = Math.max(0, Number(unit?.xp) || 0);
    if (atLevelCap(adv, level)) return { cur: 0, need: 0, pct: 100, atCap: true };
    if (adv.counting === 'cumulative') {
        const from = cumulativeThreshold(adv, level);
        const to = Number(unit?.xpToNext) || cumulativeThreshold(adv, level + 1);
        const need = Math.max(1, to - from);
        const cur = Math.max(0, xp - from);
        return { cur, need, pct: Math.min(100, Math.round((cur / need) * 100)), atCap: false };
    }
    const need = Math.max(1, Number(unit?.xpToNext) || requirementForLevel(adv, level));
    return { cur: xp, need, pct: Math.min(100, Math.round((xp / need) * 100)), atCap: false };
}

export function isLevelUpReady(unit, adv) {
    if (!unit || adv?.mode !== 'xp_levels') return false;
    const level = Math.max(1, Number(unit.level) || 1);
    if (atLevelCap(adv, level)) return false;
    const need = unit.xpToNext ?? nextThreshold(adv, level);
    return need !== null && (Number(unit.xp) || 0) >= need;
}

/** Named tier for a level: { name, from, to, step } or null. */
export function tierForLevel(adv, level) {
    const lvl = Number(level) || 1;
    const t = (adv?.tiers || []).find(x => lvl >= x.from && lvl <= x.to);
    return t ? { ...t, step: lvl - t.from + 1 } : null;
}

/** "Lv.3", "Level 3", "Stage 3 (Core Formation 3)". */
export function formatLevel(adv, level) {
    const label = adv?.levelLabel || 'Lv.';
    const lvl = Number(level) || 1;
    return /[.:#]$/.test(label) ? `${label}${lvl}` : `${label} ${lvl}`;
}

export function formatLevelWithTier(adv, level) {
    const base = formatLevel(adv, level);
    const t = tierForLevel(adv, level);
    return t ? `${base} · ${t.name}${t.to > t.from ? ` ${t.step}` : ''}` : base;
}

// ── XP amounts ──────────────────────────────────────────────────────────────

function pacing(adv) {
    return PACING_MULTIPLIERS[adv?.xp?.pacing] ?? 1;
}

/** Base the percent sizes refer to: the unit's current level requirement (100 without levels). */
function percentBase(unit, adv) {
    if (adv.mode !== 'xp_levels') return 100;
    const level = Math.max(1, Number(unit?.level) || 1);
    if (atLevelCap(adv, level)) return 0;
    return requirementForLevel(adv, level);
}

function sizedAmount(unit, adv, value) {
    const v = Math.max(0, Number(value) || 0);
    if (adv.xp.sizeUnit === 'absolute') return v;
    return (v / 100) * percentBase(unit, adv);
}

/** Parses an award into { size, amount, reason, unit } (amount = legacy number). */
export function parseXpAward(raw) {
    if (raw === null || raw === undefined || raw === false) return null;
    if (typeof raw === 'number') return Number.isFinite(raw) ? { amount: raw, size: '', reason: '', unit: '' } : null;
    if (typeof raw === 'string') {
        const s = raw.trim().toLowerCase();
        if (XP_SIZES.includes(s)) return { size: s, amount: null, reason: '', unit: '' };
        const n = Number(s);
        return Number.isFinite(n) && s !== '' ? { amount: n, size: '', reason: '', unit: '' } : null;
    }
    if (typeof raw === 'object') {
        const size = XP_SIZES.includes(String(raw.size || '').toLowerCase()) ? String(raw.size).toLowerCase() : '';
        const n = Number(raw.amount);
        const amount = !size && Number.isFinite(n) ? n : null;
        if (!size && amount === null) return null;
        return { size, amount, reason: String(raw.reason || '').slice(0, 120), unit: String(raw.unit || '') };
    }
    return null;
}

/** XP a unit receives for an award (sizes are scaled by pacing; legacy numbers are used as-is). */
export function resolveXpAmount(adv, award, unit) {
    const a = typeof award === 'object' && award && ('size' in award || 'amount' in award) && !Array.isArray(award)
        ? award
        : parseXpAward(award);
    if (!a) return 0;
    if (a.size) return Math.max(0, Math.round(sizedAmount(unit, adv, adv.xp.sizes[a.size]) * pacing(adv)));
    return Math.max(0, Math.round(Number(a.amount) || 0));
}

/** Combat victory XP for one unit, scaled by the enemies' tiers (capped at a milestone award). */
export function combatXpForUnit(adv, enemies, unit) {
    const list = Array.isArray(enemies) ? enemies : [];
    let pct = 0;
    for (const e of list) {
        const tier = ENEMY_TIERS.includes(e?.tier) ? e.tier : (e?.isBoss ? 'boss' : 'soldier');
        if (e && e.defeated === false) continue;
        pct += adv.xp.combatTiers[tier] || 0;
    }
    if (!list.length) pct = adv.xp.combatTiers.soldier || 0;
    pct = Math.min(pct, adv.xp.sizes.milestone || pct);
    return Math.max(0, Math.round(sizedAmount(unit, adv, pct) * pacing(adv)));
}

// ── Unit XP state ───────────────────────────────────────────────────────────

/** Gives a unit XP fields for the profile when it has none yet (party members added later). */
export function ensureUnitXp(unit, adv) {
    if (!unit || !earnsXp(adv)) return unit;
    const level = Math.max(1, Number(unit.level) || 1);
    if (unit.xp === undefined || unit.xp === null || !Number.isFinite(Number(unit.xp))) {
        unit.xp = adv.mode === 'xp_levels' && adv.counting === 'cumulative' ? cumulativeThreshold(adv, level) : 0;
    }
    if (adv.mode === 'xp_levels' && unit.xpToNext === undefined) unit.xpToNext = nextThreshold(adv, level);
    if (unit.pendingLevelUp === undefined) unit.pendingLevelUp = false;
    return unit;
}

/**
 * Adds XP (or skill-based currency) to a unit. Returns { gained, ready, capped }.
 * At the level cap XP stops accruing. Level-ups themselves are performed by the caller.
 */
export function addXpToUnit(unit, adv, amount) {
    const n = Math.max(0, Math.round(Number(amount) || 0));
    if (!unit || n <= 0 || !earnsXp(adv)) return { gained: 0, ready: false, capped: false };
    ensureUnitXp(unit, adv);
    if (adv.mode === 'skill_based') {
        unit.xp = (Number(unit.xp) || 0) + n;
        unit.xpEarned = (Number(unit.xpEarned) || 0) + n;
        return { gained: n, ready: false, capped: false };
    }
    const level = Math.max(1, Number(unit.level) || 1);
    if (atLevelCap(adv, level)) {
        unit.xpToNext = null;
        return { gained: 0, ready: false, capped: true };
    }
    unit.xp = (Number(unit.xp) || 0) + n;
    const need = unit.xpToNext ?? nextThreshold(adv, level);
    const ready = need !== null && unit.xp >= need;
    if (ready && !unit.pendingLevelUp) unit.pendingLevelUp = true;
    return { gained: n, ready, capped: false };
}

/**
 * Updates xp / xpToNext after a level-up from `oldLevel` to `unit.level`.
 * Geometric + reset keeps the original rule (subtract the requirement, multiply the stored
 * requirement), so the classic profile reproduces the old numbers exactly.
 */
export function advanceLevelXp(unit, adv, oldLevel) {
    if (!unit || adv.mode !== 'xp_levels') return unit;
    const newLevel = Math.max(1, Number(unit.level) || 1);
    const before = Number(unit.xpToNext) || requirementForLevel(adv, oldLevel);
    if (adv.counting === 'cumulative') {
        unit.xpToNext = nextThreshold(adv, newLevel);
    } else {
        unit.xp = Math.max(0, (Number(unit.xp) || 0) - before);
        unit.xpToNext = adv.curve.type === 'geometric'
            ? Math.round(before * adv.curve.multiplier)
            : requirementForLevel(adv, newLevel);
    }
    if (atLevelCap(adv, newLevel)) {
        unit.xpToNext = null;
        unit.xp = adv.counting === 'cumulative' ? Math.min(Number(unit.xp) || 0, cumulativeThreshold(adv, newLevel)) : 0;
    }
    unit.pendingLevelUp = isLevelUpReady(unit, adv);
    return unit;
}

// ── Level table grants ──────────────────────────────────────────────────────

function hitDieAverage(unit) {
    const cls = STARTER_CLASSES[unit?.classId];
    let size = Number(cls?.hitDie) || 0;
    if (!size) {
        const m = String(unit?.hitDice?.die || '').match(/d(\d+)/i);
        size = m ? Number(m[1]) : 0;
    }
    if (!size) size = 8;
    return { avg: Math.floor(size / 2) + 1, max: size };
}

/** Formula variables for advancement formulas: level, stats, mod.*, hitDie (avg), hitDieMax, prof. */
export function advancementVars(unit, statRules, adv, extra = {}) {
    const base = statRules ? progressionVars(unit, statRules) : { mod: {}, level: Math.max(1, Number(unit?.level) || 1) };
    const hd = hitDieAverage(unit);
    const vars = { ...base, hitDie: hd.avg, hitDieMax: hd.max, ...extra };
    vars.prof = proficiencyBonus(adv, vars.level, vars);
    return vars;
}

/** Proficiency bonus at a level (0 when the system has no profBonus formula). */
export function proficiencyBonus(adv, level, vars = {}) {
    const expr = adv?.grants?.profBonus;
    if (!expr) return 0;
    return Math.round(evalNum(expr, { ...vars, level: Math.max(1, Number(level) || 1) }, 0));
}

/** What reaching `level` grants: { hp, willpower, resources: {id: n} }. */
export function levelGrants(adv, unit, statRules, level) {
    const g = adv?.grants || {};
    const vars = advancementVars(unit, statRules, adv, { level });
    const out = { hp: 0, willpower: 0, resources: {} };
    if (g.hpPerLevel) out.hp = Math.max(0, Math.floor(evalNum(g.hpPerLevel, vars, 0)));
    if (g.willpowerPerLevel) out.willpower = Math.max(0, Math.floor(evalNum(g.willpowerPerLevel, vars, 0)));
    for (const [id, expr] of Object.entries(g.resourcesPerLevel || {})) {
        const n = Math.max(0, Math.floor(evalNum(expr, vars, 0)));
        if (n) out.resources[id] = n;
    }
    return out;
}

/** Applies the level table for every level in (fromLevel, toLevel]. Returns note strings. */
export function applyLevelGrants(unit, adv, statRules, fromLevel, toLevel) {
    const notes = [];
    if (!unit || !adv) return notes;
    for (let lvl = Math.max(1, Number(fromLevel) || 1) + 1; lvl <= toLevel; lvl++) {
        const g = levelGrants(adv, unit, statRules, lvl);
        if (g.hp) {
            unit.maxHp = (Number(unit.maxHp) || 0) + g.hp;
            unit.hp = (Number(unit.hp) || 0) + g.hp;
            notes.push(`+${g.hp} max HP`);
        }
        if (g.willpower) {
            unit.maxWillpower = (Number(unit.maxWillpower) || 0) + g.willpower;
            unit.willpower = (Number(unit.willpower) || 0) + g.willpower;
            notes.push(`+${g.willpower} max Willpower`);
        }
        for (const [id, n] of Object.entries(g.resources)) {
            unit.customPools = unit.customPools && typeof unit.customPools === 'object' ? unit.customPools : {};
            const pool = unit.customPools[id] && typeof unit.customPools[id] === 'object'
                ? unit.customPools[id]
                : (unit.customPools[id] = { label: id, cur: 0, max: 0 });
            pool.max = (Number(pool.max) || 0) + n;
            pool.cur = (Number(pool.cur) || 0) + n;
            notes.push(`+${n} ${pool.label || id}`);
        }
    }
    return notes;
}

/**
 * Level table preview rows (level, XP needed, HP gained, points gained, features unlocked).
 * `poolGrant(level)` and `features(level)` are optional callbacks supplied by the caller.
 */
export function buildLevelTable(adv, { unit = {}, statRules = null, maxRows = 20, poolGrant = null, features = null } = {}) {
    const a = adv || classicAdvancement();
    if (!hasCharacterLevels(a)) return [];
    const start = a.startLevel || 1;
    const last = a.levelCap !== null ? Math.min(a.levelCap, start + maxRows - 1) : start + maxRows - 1;
    const rows = [];
    for (let lvl = start; lvl <= last; lvl++) {
        const sim = { ...unit, level: lvl };
        const g = lvl > start ? levelGrants(a, sim, statRules, lvl) : { hp: 0, willpower: 0, resources: {} };
        rows.push({
            level: lvl,
            label: formatLevelWithTier(a, lvl),
            xpTotal: a.mode === 'xp_levels' ? cumulativeThreshold(a, lvl) : null,
            xpStep: a.mode === 'xp_levels' && lvl > start ? requirementForLevel(a, lvl - 1) : null,
            hp: g.hp,
            willpower: g.willpower,
            resources: g.resources,
            prof: proficiencyBonus(a, lvl, advancementVars(sim, statRules, a, { level: lvl })),
            points: typeof poolGrant === 'function' && lvl > start ? poolGrant(lvl) : '',
            features: typeof features === 'function' ? features(lvl) : '',
            tier: tierForLevel(a, lvl)?.name || '',
        });
    }
    return rows;
}

// ── Effective level (skill-based systems) ───────────────────────────────────

/** Level used by formulas / combat when the system has no character level. Default 1. */
export function effectiveLevel(adv, unit, statRules, extra = {}) {
    const expr = adv?.effectiveLevel;
    if (!expr) return 1;
    const vars = { ...advancementVars(unit, statRules, adv), ...extra };
    return Math.max(1, Math.floor(evalNum(expr, vars, 1)));
}

// ── Migration ───────────────────────────────────────────────────────────────

/**
 * Moves a unit's XP from one profile to another. Never lowers the level; keeps the progress
 * inside the current level; recomputes the next threshold from the current level.
 */
export function migrateUnitXp(unit, fromAdv, toAdv) {
    if (!unit || !toAdv) return unit;
    const from = fromAdv || classicAdvancement();
    const hadXp = unit.xp !== undefined && unit.xp !== null;
    const oldXp = Math.max(0, Number(unit.xp) || 0);
    const progressIn = (adv, lvl) => (adv.mode === 'xp_levels'
        ? (adv.counting === 'cumulative' ? Math.max(0, oldXp - cumulativeThreshold(adv, lvl)) : oldXp)
        : 0);

    if (toAdv.mode === 'skill_based') {
        if (from.mode !== 'skill_based') {
            // The level and level XP are kept aside (skill-based systems have no level) and come back
            // if the system switches to levels again.
            const lvl = Math.max(1, Number(unit.level) || 1);
            unit.levelXpStash = { level: lvl, progress: progressIn(from, lvl), xp: oldXp };
            unit.xp = Math.max(0, Number(unit.currencyStash) || 0);
            delete unit.currencyStash;
        }
        unit.pendingLevelUp = false;
        return unit;
    }

    let progress = 0;
    if (from.mode === 'skill_based') {
        if (oldXp > 0) unit.currencyStash = oldXp;
        if (unit.levelXpStash) {
            const st = unit.levelXpStash;
            unit.level = Math.max(Math.max(1, Number(unit.level) || 1), Number(st.level) || 1);
            progress = Math.max(0, Number(st.progress) || 0);
            delete unit.levelXpStash;
        }
    } else if (hadXp) {
        progress = progressIn(from, Math.max(1, Number(unit.level) || 1));
    }
    const level = Math.max(1, Number(unit.level) || 1);

    if (toAdv.mode === 'xp_levels') {
        unit.xpToNext = nextThreshold(toAdv, level);
        if (atLevelCap(toAdv, level)) {
            unit.xp = toAdv.counting === 'cumulative' ? cumulativeThreshold(toAdv, level) : 0;
        } else {
            unit.xp = toAdv.counting === 'cumulative' ? cumulativeThreshold(toAdv, level) + progress : progress;
        }
        unit.pendingLevelUp = isLevelUpReady(unit, toAdv);
    } else if (toAdv.mode === 'none') {
        unit.pendingLevelUp = false;
    }
    return unit;
}

// ── Presets for the built-in systems ────────────────────────────────────────

const DND_5E_TABLE = [300, 900, 2700, 6500, 14000, 23000, 34000, 48000, 64000, 85000, 100000, 120000, 140000, 165000, 195000, 225000, 265000, 305000, 355000];

const XIANXIA_REALMS = [
    'Qi Condensation', 'Foundation Establishment', 'Core Formation', 'Nascent Soul', 'Soul Formation',
    'Void Refinement', 'Body Integration', 'Mahayana', 'Tribulation Transcendence',
];

export const ADVANCEMENT_PRESETS = {
    dnd_lite: {
        label: 'D&D 5e-style (1-20, XP table)',
        advancement: {
            mode: 'xp_levels', xpLabel: 'XP', levelLabel: 'Level', startLevel: 1, levelCap: 20,
            curve: { type: 'table', table: DND_5E_TABLE }, counting: 'cumulative', levelUp: 'confirm',
            tiers: [
                { name: 'Local Heroes', from: 1, to: 4 }, { name: 'Heroes of the Realm', from: 5, to: 10 },
                { name: 'Masters of the Realm', from: 11, to: 16 }, { name: 'Masters of the World', from: 17, to: 20 },
            ],
            grants: { hpPerLevel: 'max(1, hitDie + mod.CON)', profBonus: '2 + floor((level - 1) / 4)' },
            partyXp: 'shared',
        },
    },
    classic_jrpg: {
        label: 'JRPG (1-99, formula curve, auto level-up)',
        advancement: {
            mode: 'xp_levels', xpLabel: 'EXP', levelLabel: 'Lv.', startLevel: 1, levelCap: 99,
            curve: { type: 'formula', formula: 'round(40 * pow(level, 1.8) + 60)' }, counting: 'reset', levelUp: 'auto',
            grants: { hpPerLevel: '8', willpowerPerLevel: '2' },
            partyXp: 'shared',
        },
    },
    narrative_lite: {
        label: 'Milestone (1-10)',
        advancement: {
            mode: 'milestone', levelLabel: 'Level', startLevel: 1, levelCap: 10, levelUp: 'confirm',
            grants: { hpPerLevel: '4' },
            partyXp: 'shared',
        },
    },
    scifi_cyberpunk: {
        label: 'Skill-based (IP spending + improve by use)',
        advancement: {
            mode: 'skill_based', currencyLabel: 'IP',
            xp: { sizeUnit: 'absolute', sizes: { minor: 1, moderate: 3, major: 5, milestone: 10 } },
            skillGrowth: { currency: true, byUse: true, resolution: 'confirm', speed: 1, maxRank: '8' },
            effectiveLevel: '1 + floor(totalRanks / 4)',
            partyXp: 'shared',
        },
        progressionPools: [
            { id: 'skill', label: 'Skill Upgrades', target: 'skills', source: 'currency', perLevel: '0', cost: 'rank + 1', maxRank: '8', trainCost: 2 },
            { id: 'attr', label: 'Stat Upgrades', target: 'attributes', source: 'currency', perLevel: '0', cost: 'val' },
        ],
    },
    cultivation_xianxia: {
        label: 'Cultivation realms (9 stages per realm)',
        advancement: {
            mode: 'xp_levels', xpLabel: 'Cultivation', levelLabel: 'Stage', startLevel: 1, levelCap: 81,
            curve: { type: 'geometric', base: 100, multiplier: 1.12 }, counting: 'reset', levelUp: 'confirm',
            tiers: XIANXIA_REALMS.map((name, i) => ({ name, from: i * 9 + 1, to: i * 9 + 9 })),
            grants: { hpPerLevel: '5 + mod.BODY', willpowerPerLevel: '1' },
            partyXp: 'shared',
        },
    },
};

/** Normalized preset { advancement, progressionPools? } for a ruleset id, or null. */
export function getAdvancementPreset(rulesetId) {
    const p = ADVANCEMENT_PRESETS[rulesetId];
    if (!p) return null;
    return {
        label: p.label,
        advancement: serializeAdvancement(deepClone(p.advancement)),
        progressionPools: p.progressionPools ? deepClone(p.progressionPools) : null,
    };
}

// ── Snapshot (deterministic replay) ─────────────────────────────────────────

/** Rules for a schema: the normalized block (classic when the schema has none). */
export function buildAdvancementRules(schema) {
    return normalizeAdvancement(schema?.advancement);
}

/** True when the sheet's stored advancement rules differ from the live schema's. */
export function advancementSnapshotOutdated(state, schema) {
    if (!state?.pc || !schema) return false;
    const live = buildAdvancementRules(schema);
    const snap = state.advancementRules || classicAdvancement();
    return JSON.stringify(live) !== JSON.stringify(snap);
}

// ── Validation ──────────────────────────────────────────────────────────────

/** '' when valid, otherwise a short error. Names: level, stats, mod.*, hitDie, hitDieMax, prof (+ extras). */
export function validateAdvancementFormula(expr, attributeIds = [], extraNames = []) {
    const s = exprStr(expr);
    if (!s) return '';
    const bad = s.match(/[^A-Za-z0-9_.\s+\-*/%(),]/);
    if (bad) return `Unexpected character "${bad[0]}".`;
    let depth = 0;
    for (const ch of s) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (depth < 0) return 'Unbalanced parentheses.';
    }
    if (depth !== 0) return 'Unbalanced parentheses.';
    const fns = new Set(['min', 'max', 'floor', 'ceil', 'round', 'abs', 'clamp', 'pow']);
    const ids = new Set(attributeIds.map(String));
    const names = new Set(['level', 'hitDie', 'hitDieMax', 'prof', ...extraNames]);
    const re = /[A-Za-z_][A-Za-z0-9_.]*/g;
    let m;
    while ((m = re.exec(s))) {
        const name = m[0];
        const after = s.slice(m.index + name.length).trimStart();
        if (after.startsWith('(')) {
            if (!fns.has(name.toLowerCase())) return `Unknown function "${name}".`;
            continue;
        }
        if (names.has(name) || ids.has(name)) continue;
        if (name.startsWith('mod.') && ids.has(name.slice(4))) continue;
        return `Unknown name "${name}".`;
    }
    return '';
}

/** Validation errors keyed by field path. */
export function validateAdvancementConfig(adv, attributeIds = []) {
    const errors = {};
    if (!adv) return errors;
    const check = (key, expr, extra) => {
        const err = validateAdvancementFormula(expr, attributeIds, extra);
        if (err) errors[key] = err;
    };
    if (adv.curve?.type === 'formula') {
        if (!exprStr(adv.curve.formula)) errors['curve.formula'] = 'A formula is required.';
        else check('curve.formula', adv.curve.formula, []);
    }
    if (adv.curve?.type === 'table' && !(adv.curve.table || []).length) errors['curve.table'] = 'Add at least one threshold.';
    check('grants.hpPerLevel', adv.grants?.hpPerLevel);
    check('grants.willpowerPerLevel', adv.grants?.willpowerPerLevel);
    check('grants.profBonus', adv.grants?.profBonus);
    for (const [id, expr] of Object.entries(adv.grants?.resourcesPerLevel || {})) check(`grants.resourcesPerLevel.${id}`, expr);
    check('effectiveLevel', adv.effectiveLevel, ['totalRanks', 'pointsEarned']);
    check('skillGrowth.maxRank', adv.skillGrowth?.maxRank);
    return errors;
}
