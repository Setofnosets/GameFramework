/**
 * RPG Sheet advancement reducer helpers: XP awards (Clerk sizes, combat victory, quests, bench
 * missions), party XP modes, level-ups for the PC and party members (confirm / auto / milestone),
 * the level table grants, skill-based currency, improve-by-use skill growth, effective level,
 * schema-switch migration and prompt fragments. Used by `rpg-sheet.js`; all logic is driven by the
 * advancement profile in `core/rulesets/advancement.js`.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { STARTER_CLASSES, applyClassProgression } from '../core/rulesets/classes.js';
import { getRuleset } from '../core/rulesets/rulesets.js';
import {
    normalizeAdvancement,
    buildAdvancementRules,
    classicAdvancement,
    isClassicAdvancement,
    earnsXp,
    isCurrencyMode,
    partyEarnsXp,
    hasCharacterLevels,
    skillGrowthByUse,
    parseXpAward,
    resolveXpAmount,
    combatXpForUnit,
    ensureUnitXp,
    addXpToUnit,
    advanceLevelXp,
    applyLevelGrants,
    atLevelCap,
    isLevelUpReady,
    effectiveLevel,
    migrateUnitXp,
    formatLevel,
    formatLevelWithTier,
    xpProgress,
} from '../core/rulesets/advancement.js';
import {
    applySkillTick,
    applyCombatSkillUses,
    improveSkill,
    growthRankCap,
    sumSkillRanks,
    skillGrowthRows,
} from '../core/rulesets/skill-growth.js';

const MAX_AUTO_LEVELS = 200;

function asList(v) {
    if (Array.isArray(v)) return v;
    return v !== undefined && v !== null && v !== false ? [v] : [];
}

function unitsOf(state) {
    return [['pc', state.pc], ...Object.entries(state.party || {})].filter(([, u]) => u);
}

function unitOf(state, key) {
    if (!key || key === 'pc') return state.pc || null;
    return state.party?.[key] || null;
}

function nameOf(key, u) {
    return key === 'pc' ? (u?.name || 'PC') : (u?.name || key);
}

/** The sheet's advancement rules: the snapshot from the last applySchema, else the live schema. */
export function resolveAdvancementRules(state, ctx = {}) {
    if (state?.advancementRules) return normalizeAdvancement(state.advancementRules);
    const schema = ctx.schema || (ctx.config ? getRuleset(ctx.config?.rpg?.rulesetId || state?.rulesetId, ctx.config?.rpg?.customSchemas) : null);
    return schema ? buildAdvancementRules(schema) : classicAdvancement();
}

/**
 * Snapshots a schema's advancement block on the sheet and migrates XP when the profile changed.
 * Schemas without a block leave no snapshot (classic profile, state identical to before).
 */
export function applyAdvancementSchema(state, schema) {
    if (!state?.pc || !schema) return state;
    const prev = state.advancementRules ? normalizeAdvancement(state.advancementRules) : classicAdvancement();
    const next = buildAdvancementRules(schema);
    if (schema.advancement) {
        const snap = { ...next };
        delete snap.classic;
        state.advancementRules = snap;
    } else {
        delete state.advancementRules;
    }
    if (JSON.stringify(prev) === JSON.stringify(next)) return state;
    for (const [key, u] of unitsOf(state)) {
        if (key !== 'pc' && !partyEarnsXp(next) && !partyEarnsXp(prev)) continue;
        migrateUnitXp(u, prev, next);
    }
    return state;
}

// ── XP awards ───────────────────────────────────────────────────────────────

function recipients(state, adv, explicitUnit = '') {
    if (explicitUnit) {
        const u = unitOf(state, explicitUnit);
        if (u && (explicitUnit === 'pc' || partyEarnsXp(adv))) return [[explicitUnit, u]];
        return [];
    }
    if (partyEarnsXp(adv)) return unitsOf(state);
    return state.pc ? [['pc', state.pc]] : [];
}

/**
 * Gives `amountFor(unit)` XP to every recipient (split mode divides it). Handles auto level-ups.
 * Returns the total XP handed out.
 */
function distributeXp(state, adv, amountFor, { unit = '', label = '', reason = '', statRules = null, applied, notes, ctx }) {
    const list = recipients(state, adv, unit);
    if (!list.length) return 0;
    const split = adv.partyXp === 'split' && !unit && list.length > 1;
    const xpLabel = isCurrencyMode(adv) ? adv.currencyLabel : adv.xpLabel;
    let total = 0;
    for (const [key, u] of list) {
        ensureUnitXp(u, adv);
        let n = Math.max(0, Math.round(amountFor(u) || 0));
        if (split) n = Math.floor(n / list.length);
        if (n <= 0) continue;
        const res = addXpToUnit(u, adv, n);
        if (res.capped) {
            notes.push(`${nameOf(key, u)} is at the level cap: no ${xpLabel} gained.`);
            continue;
        }
        if (!res.gained) continue;
        total += res.gained;
        const why = reason ? ` (${String(reason).slice(0, 80)})` : '';
        if (key === 'pc' && !label && isClassicAdvancement(adv)) applied.push(`+${res.gained} XP`);
        else applied.push(`${key === 'pc' && !partyEarnsXp(adv) ? '' : `${nameOf(key, u)}: `}${label ? `${label} ` : ''}+${res.gained} ${xpLabel}${why}`);
        if (res.ready) {
            if (adv.levelUp === 'auto') runAutoLevelUps(state, key, adv, statRules, applied, notes, ctx);
            else notes.push(key === 'pc' ? 'Level-up threshold reached!' : `${nameOf(key, u)} can level up!`);
        }
    }
    return total;
}

/** `rpgSheet.awardXp`: number (legacy), size string, { size|amount, reason, unit }, or a list. */
export function applyXpAwards(state, adv, raw, { ctx = {}, statRules = null, applied, notes }) {
    const fromClerk = ctx?.source === 'clerk';
    for (const item of asList(raw)) {
        const a = parseXpAward(item);
        if (!a) continue;
        if (a.amount !== null && a.amount <= 0) continue;
        if (!earnsXp(adv)) {
            notes.push(adv.mode === 'milestone'
                ? 'XP award ignored (milestone leveling: propose a level-up instead).'
                : 'XP award ignored (this system has no XP).');
            continue;
        }
        if (fromClerk && !adv.xp.sources.clerk) { notes.push('XP award ignored (story XP from the Clerk is off).'); continue; }
        distributeXp(state, adv, (u) => resolveXpAmount(adv, a, u), { unit: a.unit, reason: a.reason, statRules, applied, notes, ctx });
    }
}

/** Combat victory XP, scaled by enemy tiers. */
export function applyCombatXp(state, adv, writeback, { ctx = {}, statRules = null, applied, notes }) {
    if (!writeback || !earnsXp(adv) || !adv.xp.sources.combat) return 0;
    const outcome = String(writeback.outcome || '').toLowerCase();
    if (!['victory', 'won', 'win'].includes(outcome)) return 0;
    return distributeXp(state, adv, (u) => combatXpForUnit(adv, writeback.enemies, u), { label: 'Combat victory', statRules, applied, notes, ctx });
}

/** Quest completion XP (`quest.xpReward` = size or number; default size from the profile). */
export function applyQuestXp(state, adv, quest, { ctx = {}, statRules = null, applied, notes }) {
    if (!quest || quest.xpAwarded || !earnsXp(adv) || !adv.xp.sources.quests) return 0;
    quest.xpAwarded = true;
    const reward = quest.xpReward !== undefined && quest.xpReward !== '' ? quest.xpReward : adv.xp.questDefault;
    const a = parseXpAward(reward) || parseXpAward(adv.xp.questDefault);
    return distributeXp(state, adv, (u) => resolveXpAmount(adv, a, u), { label: `Quest "${String(quest.title || '').slice(0, 40)}"`, statRules, applied, notes, ctx });
}

/** Award callback for bench missions (null = legacy direct PC XP). */
export function benchXpAward(adv, { ctx = {}, statRules = null, applied, notes }) {
    if (isClassicAdvancement(adv)) return null;
    return (amount, state) => {
        if (!state || !earnsXp(adv) || !adv.xp.sources.bench) return;
        distributeXp(state, adv, () => amount, { unit: 'pc', label: 'Bench mission', statRules, applied, notes, ctx });
    };
}

// ── Level-ups ───────────────────────────────────────────────────────────────

/**
 * Raises one unit by one level (or to `opts.level`). PC level-ups apply starter class milestones.
 * Returns true when the level changed.
 */
export function levelUpSheetUnit(state, key, opts = {}, adv, statRules, applied, notes) {
    const u = unitOf(state, key);
    if (!u) return false;
    if (!hasCharacterLevels(adv) && adv.mode !== 'none') {
        notes.push('This system has no character level: grow skills instead.');
        u.pendingLevelUp = false;
        return false;
    }
    const oldLevel = Math.max(1, Number(u.level) || 1);
    const target = Math.max(1, Number(opts.level) || (oldLevel + 1));
    if (atLevelCap(adv, oldLevel) || (adv.levelCap !== null && target > adv.levelCap)) {
        notes.push(`${nameOf(key, u)} is at the level cap (${formatLevel(adv, adv.levelCap)}).`);
        u.pendingLevelUp = false;
        if (adv.mode === 'xp_levels') u.xpToNext = null;
        return false;
    }

    let unit = u;
    if (key === 'pc') {
        const clsId = opts.classId || u.classId || (isClassicAdvancement(adv) ? 'warrior' : '');
        const clsDef = opts.classDef || STARTER_CLASSES[clsId];
        const res = applyClassProgression(u, clsDef, target);
        unit = res.character;
        // Dynamic / custom classes have no starter milestone table: still advance the level.
        if (!clsDef) {
            unit.level = target;
            unit.pendingLevelUp = false;
        }
        state.pc = unit;
    } else {
        unit.level = target;
        unit.pendingLevelUp = false;
    }

    if (adv.mode === 'xp_levels' && (key === 'pc' || partyEarnsXp(adv))) advanceLevelXp(unit, adv, oldLevel);
    else unit.pendingLevelUp = false;
    const grants = applyLevelGrants(unit, adv, statRules, oldLevel, unit.level);

    if (key === 'pc') applied.push(`Leveled up to ${formatLevel(adv, unit.level)} ${unit.className}`);
    else applied.push(`Leveled up ${nameOf(key, unit)} to ${formatLevel(adv, unit.level)}`);
    if (grants.length) applied.push(`${nameOf(key, unit)}: ${grants.join(', ')}`);

    if (key === 'pc' && adv.partyXp === 'pc_only') syncPartyLevels(state, adv, statRules, applied);
    return true;
}

/** pc_only: party members rise with the PC (never above, never lowered). */
function syncPartyLevels(state, adv, statRules, applied) {
    const target = Math.max(1, Number(state.pc?.level) || 1);
    for (const [key, m] of Object.entries(state.party || {})) {
        const from = Math.max(1, Number(m.level) || 1);
        if (from >= target) continue;
        m.level = target;
        m.pendingLevelUp = false;
        const grants = applyLevelGrants(m, adv, statRules, from, target);
        applied.push(`${nameOf(key, m)} rose to ${formatLevel(adv, target)} with the party${grants.length ? ` (${grants.join(', ')})` : ''}`);
    }
}

export function runAutoLevelUps(state, key, adv, statRules, applied, notes, ctx) {
    let guard = 0;
    while (guard++ < MAX_AUTO_LEVELS) {
        const u = unitOf(state, key);
        if (!u || !isLevelUpReady(u, adv)) break;
        if (!levelUpSheetUnit(state, key, {}, adv, statRules, applied, notes)) break;
    }
}

/** `rpgSheet.levelUp`: { unit?, level?, classId?, classDef? } (one level at a time). */
export function applyLevelUpDelta(state, adv, raw, { statRules = null, applied, notes, ctx }) {
    for (const lu of asList(raw)) {
        const opts = lu && typeof lu === 'object' ? lu : {};
        const key = opts.unit || 'pc';
        levelUpSheetUnit(state, key, opts, adv, statRules, applied, notes);
        if (adv.levelUp === 'auto' && adv.mode === 'xp_levels') runAutoLevelUps(state, key, adv, statRules, applied, notes, ctx);
    }
}

/** Milestone mode: `rpgSheet.proposeLevelUp: { reason, unit? }` marks a level-up as ready. */
export function applyProposedLevelUps(state, adv, raw, { statRules = null, applied, notes, ctx }) {
    for (const p of asList(raw)) {
        const opts = p && typeof p === 'object' ? p : {};
        if (adv.mode !== 'milestone') { notes.push('Level-up proposal ignored (not a milestone system).'); continue; }
        const list = opts.unit
            ? [[opts.unit, unitOf(state, opts.unit)]].filter(([, u]) => u)
            : (adv.partyXp === 'shared' || adv.partyXp === 'split' ? unitsOf(state) : [['pc', state.pc]]);
        for (const [key, u] of list) {
            if (atLevelCap(adv, u.level)) { notes.push(`${nameOf(key, u)} is at the level cap.`); continue; }
            if (adv.levelUp === 'auto') {
                levelUpSheetUnit(state, key, {}, adv, statRules, applied, notes);
            } else if (!u.pendingLevelUp) {
                u.pendingLevelUp = true;
                applied.push(`${nameOf(key, u)}: milestone level-up ready${opts.reason ? ` (${String(opts.reason).slice(0, 80)})` : ''}`);
            }
        }
    }
}

// ── Skill growth ────────────────────────────────────────────────────────────

/** Clerk / player `skillProgress: [{ unit, skill, amount, reason }]`. */
export function applySkillProgress(state, adv, raw, { progRules = null, applied, notes }) {
    const list = asList(raw);
    if (!list.length) return;
    if (!skillGrowthByUse(adv)) { notes.push('Skill progress ignored (improve-by-use is off).'); return; }
    for (const sp of list) {
        if (!sp || typeof sp !== 'object' || !sp.skill) continue;
        const key = sp.unit || 'pc';
        const u = unitOf(state, key);
        if (!u) continue;
        const res = applySkillTick(u, adv, sp.skill, sp.amount ?? 'minor', {
            reason: sp.reason || '',
            rankCap: growthRankCap(u, adv, progRules),
            unitName: nameOf(key, u),
        });
        if (res.delta > 0) applied.push(`${nameOf(key, u)}: ${sp.skill} +${res.delta} (${res.progress}/100)${res.improved ? ' — improved!' : res.ready ? ' — ready to improve' : ''}`);
        else if (res.note) notes.push(res.note);
    }
}

/** Combat skill use ticks: writeback.skillUses = { unitId: { skillName: uses } }. */
export function applyCombatSkillGrowth(state, adv, writeback, { progRules = null, applied }) {
    if (!skillGrowthByUse(adv) || !writeback?.skillUses || typeof writeback.skillUses !== 'object') return;
    for (const [uid, uses] of Object.entries(writeback.skillUses)) {
        const key = uid === 'pc' ? 'pc' : uid;
        const u = unitOf(state, key);
        if (!u) continue;
        const results = applyCombatSkillUses(u, adv, uses, { rankCap: growthRankCap(u, adv, progRules), unitName: nameOf(key, u) });
        for (const r of results) if (r.delta > 0) applied.push(`${nameOf(key, u)}: ${r.skill} +${r.delta} (combat use)`);
    }
}

/** Player `improveSkill: { unit, skill, roll? }` (roll is made on the user side for 'roll' systems). */
export function applyImproveSkill(state, adv, raw, { ctx = {}, progRules = null, applied, notes }) {
    const fromPlayer = !ctx?.source || ctx.source === 'user';
    for (const imp of asList(raw)) {
        if (!imp || typeof imp !== 'object' || !imp.skill) continue;
        if (!fromPlayer) { notes.push('Only the player can improve skills.'); continue; }
        const key = imp.unit || 'pc';
        const u = unitOf(state, key);
        if (!u) continue;
        const res = improveSkill(u, adv, imp.skill, { roll: imp.roll, rankCap: growthRankCap(u, adv, progRules) });
        if (!res.ok) { notes.push(res.error); continue; }
        applied.push(res.improved
            ? `${nameOf(key, u)}: ${res.skill} improved to +${res.bonus}${res.roll !== null && res.target !== null ? ` (rolled ${res.roll} > ${res.target})` : ''}`
            : `${nameOf(key, u)}: ${res.skill} did not improve (rolled ${res.roll}, needed over ${res.target})`);
    }
}

/** Skill-based systems: keep `level` equal to the effective level formula (default 1). */
export function syncEffectiveLevels(state, adv, statRules) {
    if (adv.mode !== 'skill_based') return;
    for (const [, u] of unitsOf(state)) {
        u.level = effectiveLevel(adv, u, statRules, { totalRanks: sumSkillRanks(u), pointsEarned: Number(u.xpEarned) || 0 });
        u.pendingLevelUp = false;
    }
}

/** Party members added under a party-XP profile start with XP fields. */
export function initPartyMemberXp(member, adv) {
    if (member && partyEarnsXp(adv)) ensureUnitXp(member, adv);
    return member;
}

// ── Display / prompt helpers ────────────────────────────────────────────────

/** "Lv.3" (classic), "Level 5 · Heroes of the Realm", '' for systems without a level. */
export function levelTag(unit, adv) {
    if (!adv || adv.mode === 'skill_based') return '';
    const lvl = Number(unit?.level) || 1;
    return isClassicAdvancement(adv) ? `Lv.${lvl}` : formatLevelWithTier(adv, lvl);
}

/** XP / currency summary for a unit: "XP 40/150", "XP 1200 (next at 2700)", "IP 12", "XP MAX". */
export function xpSummary(unit, adv) {
    if (!adv || !unit) return '';
    if (isCurrencyMode(adv)) return `${adv.currencyLabel} ${Math.max(0, Number(unit.xp) || 0)}`;
    if (adv.mode !== 'xp_levels') return '';
    if (atLevelCap(adv, unit.level)) return `${adv.xpLabel} MAX`;
    if (!partyEarnsXp(adv) && unit.xp === undefined) return '';
    const p = xpProgress(unit, adv);
    if (adv.counting === 'cumulative') return `${adv.xpLabel} ${Math.max(0, Number(unit.xp) || 0)} (next at ${unit.xpToNext ?? '—'})`;
    return `${adv.xpLabel} ${p.cur}/${p.need}`;
}

/** Extra prompt text after a unit's vitals line ('' for the classic profile, which is unchanged). */
export function promptAdvancementExtra(unit, adv, progRules = null) {
    if (!adv || isClassicAdvancement(adv)) return '';
    const parts = [];
    const xp = xpSummary(unit, adv);
    if (xp) parts.push(xp);
    let out = parts.length ? ` | ${parts.join(' | ')}` : '';
    if (skillGrowthByUse(adv)) {
        const ready = skillGrowthRows(unit, adv, { rankCap: growthRankCap(unit, adv, progRules) }).filter(r => r.ready).map(r => r.name);
        if (ready.length) out += ` [READY TO IMPROVE: ${ready.slice(0, 4).join(', ')}]`;
    }
    return out;
}

/** True when a unit has a pending level-up the HUD should offer. */
export function canApplyLevelUp(unit, adv) {
    return Boolean(unit?.pendingLevelUp) && hasCharacterLevels(adv) && !atLevelCap(adv, unit.level);
}
