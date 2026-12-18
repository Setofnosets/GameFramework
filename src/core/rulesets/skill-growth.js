/**
 * Skill growth by use (modelled on Dynamic Class Mastery):
 * every sheet skill carries progress 0-100 toward its next rank. Earned narrative deeds tick it
 * ("minor" +5 / "moderate" +12 / "major" +25), combat use ticks it a little (per-encounter cap),
 * a speed dial scales everything, and at 100 the skill is ready to improve. Resolution per system:
 * 'auto' (rank up at once), 'confirm' (player presses Improve) or 'roll' (d100 over the current
 * value to gain, rolled on the user side and recorded as a user edit so replays stay deterministic).
 * Ranks gained this way count against the skill-pool rank cap.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { CLASS_MASTERY_TIERS } from '../class-system/constants.js';
import {
    resolveTickAmount,
    scaleTick,
    capNarrativeTick,
    encounterUseTicks,
    pushRecentEvent,
    tickToastText,
} from './mastery-tick.js';
import { evaluateFormula } from '../scripting/declarative-engine.js';
import { getPool, skillRankCap, progressionVars, isProgressionActive } from './progression.js';

const MAX_RECENT = 12;

export function skillKey(name) {
    return String(name || '').trim().toLowerCase();
}

function skillName(s) {
    return typeof s === 'string' ? s : String(s?.name || '');
}

export function findUnitSkill(unit, name) {
    const k = skillKey(name);
    if (!k) return null;
    return (unit?.skills || []).find(s => skillKey(skillName(s)) === k) || null;
}

/** Unit growth block: { skills: { key: { progress, ready, ranks, lastUsed } }, seq, recent: [] }. */
export function ensureSkillGrowth(unit) {
    if (!unit) return null;
    const g = unit.skillGrowth && typeof unit.skillGrowth === 'object' ? unit.skillGrowth : {};
    g.skills = g.skills && typeof g.skills === 'object' ? g.skills : {};
    g.seq = Number(g.seq) || 0;
    g.recent = Array.isArray(g.recent) ? g.recent : [];
    unit.skillGrowth = g;
    return g;
}

function entryFor(g, key) {
    const e = g.skills[key] || (g.skills[key] = { progress: 0, ready: false, ranks: 0, lastUsed: 0 });
    e.progress = Math.max(0, Math.min(100, Math.round(Number(e.progress) || 0)));
    e.ranks = Math.max(0, Math.floor(Number(e.ranks) || 0));
    e.ready = Boolean(e.ready);
    return e;
}

/** Ranks a skill has gained in total (bought with points + grown by use). */
export function totalSkillRanks(unit, name) {
    const k = skillKey(name);
    const bought = Number(unit?.progression?.ranks?.[k]) || 0;
    const grown = Number(unit?.skillGrowth?.skills?.[k]?.ranks) || 0;
    return bought + grown;
}

/** Sum of all ranks over the unit's skills (effective-level variable `totalRanks`). */
export function sumSkillRanks(unit) {
    const keys = new Set([
        ...Object.keys(unit?.progression?.ranks || {}),
        ...Object.keys(unit?.skillGrowth?.skills || {}),
    ]);
    let n = 0;
    for (const k of keys) n += totalSkillRanks(unit, k);
    return n;
}

/**
 * Rank cap for growth: the first skill pool's maxRank (point allocation), else the system's
 * skillGrowth.maxRank formula, else none.
 */
export function growthRankCap(unit, adv, progRules) {
    const pool = (progRules?.pools || []).find(p => p.target === 'skills' && p.maxRank !== null && p.maxRank !== undefined);
    if (pool && isProgressionActive(progRules)) return skillRankCap(getPool(progRules, pool.id), unit, progRules);
    const expr = adv?.skillGrowth?.maxRank;
    if (!expr) return null;
    try {
        const vars = progRules ? progressionVars(unit, progRules) : { level: Number(unit?.level) || 1, mod: {} };
        const v = evaluateFormula(String(expr), vars);
        return Number.isFinite(v) ? Math.floor(v) : null;
    } catch {
        return null;
    }
}

/** Tier label for a skill rank (reuses the class mastery tier names). */
export function skillTierLabel(ranks, cap = null) {
    const r = Math.max(0, Number(ranks) || 0);
    const idx = cap && cap > 0
        ? Math.min(CLASS_MASTERY_TIERS.length - 1, Math.floor((r / cap) * (CLASS_MASTERY_TIERS.length - 1)))
        : Math.min(CLASS_MASTERY_TIERS.length - 1, r);
    return CLASS_MASTERY_TIERS[idx].label;
}

function raiseSkill(unit, name, g, e) {
    const idx = (unit.skills || []).findIndex(s => skillKey(skillName(s)) === skillKey(name));
    if (idx < 0) return 0;
    let sk = unit.skills[idx];
    if (typeof sk === 'string') {
        sk = { name: sk, statId: '', bonus: 0 };
        unit.skills[idx] = sk;
    }
    sk.bonus = (Number(sk.bonus) || 0) + 1;
    e.ranks += 1;
    return sk.bonus;
}

/**
 * Ticks one skill's progress. Returns { delta, progress, ready, improved, toasts, note }.
 * `source`: 'narrative' (Clerk / player, capped at a major tick) or 'combat' (pre-capped per encounter).
 */
export function applySkillTick(unit, adv, name, amount, { reason = '', source = 'narrative', rankCap = null, unitName = '' } = {}) {
    const out = { delta: 0, progress: 0, ready: false, improved: false, toasts: [], note: '' };
    if (!unit || !adv?.skillGrowth?.byUse) return out;
    const sk = findUnitSkill(unit, name);
    if (!sk) { out.note = `${unitName || unit.name || 'Unit'} has no skill "${name}".`; return out; }
    const label = skillName(sk);
    const key = skillKey(label);
    const g = ensureSkillGrowth(unit);
    const e = entryFor(g, key);
    out.progress = e.progress;
    out.ready = e.ready;
    if (rankCap !== null && totalSkillRanks(unit, key) >= rankCap) { out.note = `${label} is at its rank cap (${rankCap}).`; return out; }
    if (e.ready) { out.note = `${label} is already ready to improve.`; return out; }

    const sizes = adv.skillGrowth.sizes;
    let raw = resolveTickAmount(amount, sizes);
    if (source === 'narrative') raw = capNarrativeTick(raw, true, sizes.major);
    const delta = scaleTick(raw, adv.skillGrowth.speed);
    if (delta <= 0) return out;
    const before = e.progress;
    e.progress = Math.min(100, before + delta);
    g.seq += 1;
    e.lastUsed = g.seq;
    out.delta = e.progress - before;
    const who = unitName || unit.name || '';
    out.toasts.push({ level: 'info', text: tickToastText(`${who ? `${who} — ` : ''}${label}`, out.delta, e.progress, 100, reason) });

    if (e.progress >= 100) {
        if (adv.skillGrowth.resolution === 'auto') {
            const bonus = raiseSkill(unit, label, g, e);
            e.progress = 0;
            e.ready = false;
            out.improved = true;
            out.toasts.push({ level: 'success', text: `${who ? `${who} — ` : ''}${label} improved to +${bonus}!` });
        } else {
            e.ready = true;
            out.toasts.push({ level: 'success', text: `${who ? `${who} — ` : ''}${label} is ready to improve!` });
        }
    }
    pushRecentEvent(g.recent, { skill: label, delta: out.delta, progress: e.progress, source, reason: String(reason || '').slice(0, 120), n: g.seq, improved: out.improved }, MAX_RECENT);
    out.progress = e.progress;
    out.ready = e.ready;
    return out;
}

/** Combat use ticks: { skillName: uses } -> one capped tick per skill. Returns tick results. */
export function applyCombatSkillUses(unit, adv, uses = {}, opts = {}) {
    const results = [];
    if (!adv?.skillGrowth?.byUse || !uses || typeof uses !== 'object') return results;
    for (const [name, count] of Object.entries(uses)) {
        const amount = encounterUseTicks(count, adv.skillGrowth.combatUse, adv.skillGrowth.combatCap);
        if (amount <= 0) continue;
        const res = applySkillTick(unit, adv, name, amount, { ...opts, source: 'combat', reason: opts.reason || 'Used in combat' });
        if (res.delta > 0 || res.note) results.push({ skill: name, ...res });
    }
    return results;
}

/** Value a 'roll' resolution must beat on d100: the skill bonus x rollScale, kept within 0..99. */
export function improveRollTarget(unit, adv, name) {
    const sk = findUnitSkill(unit, name);
    const bonus = Number(typeof sk === 'object' ? sk?.bonus : 0) || 0;
    return Math.max(0, Math.min(99, Math.round(bonus * (adv?.skillGrowth?.rollScale ?? 5))));
}

/**
 * Resolves a ready skill: confirm/auto raise it by one rank; roll needs `roll` (1-100) above the
 * target to gain. Progress resets either way. Returns { ok, improved, error, bonus, roll, target }.
 */
export function improveSkill(unit, adv, name, { roll = null, rankCap = null } = {}) {
    if (!unit || !adv?.skillGrowth?.byUse) return { ok: false, error: 'Skill growth by use is off.' };
    const sk = findUnitSkill(unit, name);
    if (!sk) return { ok: false, error: `No skill "${name}".` };
    const label = skillName(sk);
    const key = skillKey(label);
    const g = ensureSkillGrowth(unit);
    const e = entryFor(g, key);
    if (!e.ready) return { ok: false, error: `${label} is not ready to improve.` };
    if (rankCap !== null && totalSkillRanks(unit, key) >= rankCap) {
        e.ready = false;
        e.progress = 0;
        return { ok: false, error: `${label} is at its rank cap (${rankCap}).` };
    }
    let improved = true;
    let target = null;
    const r = roll === null || roll === undefined ? null : Math.floor(Number(roll));
    if (adv.skillGrowth.resolution === 'roll') {
        if (!Number.isFinite(r) || r < 1 || r > 100) return { ok: false, error: 'A d100 roll (1-100) is required.' };
        target = improveRollTarget(unit, adv, label);
        improved = r > target;
    }
    e.ready = false;
    e.progress = 0;
    g.seq += 1;
    e.lastUsed = g.seq;
    const bonus = improved ? raiseSkill(unit, label, g, e) : (Number(typeof sk === 'object' ? sk.bonus : 0) || 0);
    pushRecentEvent(g.recent, { skill: label, delta: 0, progress: 0, source: 'improve', reason: improved ? 'Improved' : `Roll ${r} vs ${target}: no gain`, n: g.seq, improved }, MAX_RECENT);
    return { ok: true, improved, bonus, roll: r, target, skill: label };
}

/**
 * Rows for the Skills sub-tab: ready first, then recently used, then by name.
 */
export function skillGrowthRows(unit, adv, { rankCap = null } = {}) {
    const g = unit?.skillGrowth?.skills || {};
    const rows = (unit?.skills || []).map(s => {
        const name = skillName(s);
        const key = skillKey(name);
        const e = g[key] || {};
        const ranks = totalSkillRanks(unit, key);
        return {
            name,
            key,
            bonus: Number(typeof s === 'object' ? s.bonus : 0) || 0,
            ranks,
            progress: Math.max(0, Math.min(100, Number(e.progress) || 0)),
            ready: Boolean(e.ready),
            lastUsed: Number(e.lastUsed) || 0,
            atCap: rankCap !== null && ranks >= rankCap,
            tier: adv?.skillGrowth?.tierNames ? skillTierLabel(ranks, rankCap) : '',
        };
    }).filter(r => r.name);
    rows.sort((a, b) => (Number(b.ready) - Number(a.ready)) || (b.lastUsed - a.lastUsed) || a.name.localeCompare(b.name));
    return rows;
}

/** Growth info for one skill chip: { progress, ready } (null when growth is off or untouched). */
export function skillChipGrowth(unit, adv, name) {
    if (!adv?.skillGrowth?.byUse) return null;
    const e = unit?.skillGrowth?.skills?.[skillKey(name)];
    return { progress: Math.max(0, Math.min(100, Number(e?.progress) || 0)), ready: Boolean(e?.ready) };
}
