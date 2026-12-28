/**
 * The shared skill check: one place that turns "who + skill" into a bonus from the RPG sheet, used by
 * dice rolls, narrative branches and CYOA choices. The AI names the skill, never the number.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { whoIs, nameWords } from '../entities/names.js';
import { isBlockOn, resolveCardProfile } from '../entities/card-profiles.js';
import { computeAttributeModifier, computeDerivedSheetStats, getRuleset } from './rulesets.js';
import { defaultSkillStat } from './skill-stats.js';

/** Difficulty levels the decisions model picks from; index → DC. */
export const DIFFICULTY_LEVELS = [
    { dc: 5, label: 'Trivial: almost anyone manages it' },
    { dc: 10, label: 'Easy: most people manage it with some care' },
    { dc: 15, label: 'Moderate: a real challenge, even odds for someone trained' },
    { dc: 20, label: 'Hard: demands an expert or a clear advantage' },
    { dc: 25, label: 'Very hard: even an expert usually fails' },
    { dc: 30, label: 'Nearly impossible: only the greatest could do it' },
];
export const DEFAULT_DC = 15;
export const DIFFICULTY_GUIDE = '5 trivial, 10 easy, 15 moderate, 20 hard, 25 very hard, 30 nearly impossible';

const signed = (n) => `${n >= 0 ? '+' : ''}${n}`;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const norm = (s) => String(s || '').trim().toLowerCase();

function schemaOf(state, config) {
    return getRuleset(config?.rpg?.rulesetId || state?.rpgSheet?.rulesetId, config?.rpg?.customSchemas);
}

/** The PC or companion called `who`; null for anyone without a sheet. */
export function findSheetUnit({ who = '', state = {}, userName = '' } = {}) {
    const rpg = state?.rpgSheet;
    if (!rpg?.pc) return null;
    const aliases = [userName, 'PC', 'Player', 'You', 'User', '{{user}}'].filter(Boolean);
    if (!nameWords(who) || whoIs({ pc: { name: rpg.pc.name || userName || 'PC', aliases } }, who)) return rpg.pc;
    const key = whoIs(rpg.party, who, { nickname: true });
    return key ? rpg.party[key] : null;
}

/** The unit's skills with their sheet totals; empty when the sheet is off or the card hides skills. */
export function listRollableSkills({ unit = null, state = {}, config = {} } = {}) {
    const u = unit || state?.rpgSheet?.pc;
    if (!config?.modules?.rpgSheet || !u) return [];
    const schema = schemaOf(state, config);
    if (!isBlockOn(resolveCardProfile(schema, u), 'skills', 'inject')) return [];
    return computeDerivedSheetStats(u, schema, {}, u.classBonuses || {}).skills
        .filter(s => s.name)
        .map(s => ({ name: s.name, bonus: s.total }));
}

/**
 * Keeps big bonuses rollable on a d20. Up to +10 counts in full; above that, the ruleset's best
 * attribute is worth +20, so a stat of 60 out of 99 still leaves room for the die.
 */
export function effectiveBonus(bonus, schema) {
    const n = Math.round(Number(bonus) || 0);
    if (n <= 10) return n;
    const mode = schema?.modifierMode || 'd20';
    const top = mode === 'percentile' ? 100 : Math.max(20, ...(schema?.attributes || [])
        .map(a => computeAttributeModifier(a?.max ?? 20, mode, schema?.customModifierFormula)));
    return 10 + Math.round((n - 10) * (10 / (top - 10)));
}

/**
 * Looks a check up on the sheet. `skill` may be a skill, an attribute or a save; a ruleset skill the
 * unit never trained falls back to its attribute. Returns null when there is nothing to look up.
 */
export function resolveSkillCheck({ who = 'PC', skill = '', state = {}, config = {}, userName = '' } = {}) {
    const wanted = norm(skill).replace(/[[\]]/g, '').replace(/\s*[+-]\s*\d+$/, '').trim();
    if (!wanted || wanted === 'none') return null;
    const unit = findSheetUnit({ who, state, userName });
    if (!unit || !listRollableSkills({ unit, state, config }).length) return null;
    const schema = schemaOf(state, config);
    const d = computeDerivedSheetStats(unit, schema, {}, unit.classBonuses || {});

    const make = (name, bonus) => {
        const effective = effectiveBonus(bonus, schema);
        const label = `${name} ${signed(bonus)}`;
        return { name, bonus, effective, label: effective === bonus ? label : `${label}, counts as ${signed(effective)}` };
    };
    const own = d.skills.find(s => norm(s.name) === wanted);
    if (own) return make(own.name, own.total);
    const attr = (schema.attributes || []).find(a => norm(a.id) === wanted || norm(a.label) === wanted);
    if (attr) return make(attr.label || attr.id, d.modifiers[attr.id] || 0);
    const save = (schema.saves || []).find(s => norm(s.id) === wanted || norm(s.label) === wanted);
    if (save) return make(`${save.label || save.id} save`, d.saves[save.id] || 0);
    const stat = defaultSkillStat(wanted, schema);
    if (stat) return make(`${String(skill).trim()} (untrained)`, d.modifiers[stat] || 0);
    return null;
}

/** Splits "Talk the guard down [Persuasion]" when the tag is one of `skills`; otherwise leaves it alone. */
export function splitChoiceSkill(text, skills = []) {
    const m = String(text || '').match(/^([\s\S]*?)\s*\[([^\]]+)\]\s*$/);
    const hit = m && m[1].trim()
        ? skills.find(s => norm(s.name) === norm(m[2]).replace(/\s*[+-]\s*\d+$/, ''))
        : null;
    return hit ? { text: m[1].trim(), skill: hit } : { text: String(text || ''), skill: null };
}

/** Chance of beating `dc` on 1d20 + bonus. A natural 1 always fails and a natural 20 always succeeds. */
export function d20Chance(bonus, dc) {
    return clamp((21 + bonus - dc) / 20, 0.05, 0.95);
}

/** The question that lets the decisions model judge how hard the task is, apart from who tries it. */
export function difficultyQuestion() {
    return {
        type: 'score',
        instructions: 'How hard is this action in this exact situation? Count the opposition, hazards, preparation and leverage. Do not count the character\'s own skill: it is added separately.',
        criteria: DIFFICULTY_LEVELS.map(l => l.label),
    };
}

/** DC from the model's answer; null when it didn't give one. */
export function readDifficulty(answer) {
    if (answer?.type !== 'score' || !Number.isFinite(answer.score)) return null;
    return Math.round(5 + 5 * clamp(answer.score, 0, DIFFICULTY_LEVELS.length - 1));
}

/**
 * How far the check tilts narrative branches, on the scale of the branch bias. The size is chosen so
 * that, between a success and a failure the model finds equally likely, the odds match the d20.
 */
export function checkBranchShift(check, dc) {
    if (!check) return 0;
    const p = d20Chance(check.effective, dc);
    return Number((-Math.log(p / (1 - p)) / (0.65 * 3)).toFixed(4));
}

/** Swaps the flat part of a typed formula for the sheet's bonus: "1d20+12" → "1d20". */
export function stripFlatBonus(formula) {
    const terms = String(formula || '1d20').replace(/\s+/g, '').match(/[+-]?[^+-]+/g) || [];
    return terms.filter(t => /d/i.test(t)).join('').replace(/^\+/, '') || '1d20';
}
