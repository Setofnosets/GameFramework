/**
 * Schema-Driven Customizable RPG System Engine:
 * - 5 cloneable starter templates (D&D-Lite, Classic JRPG, Narrative Lite, Sci-Fi, Cultivation) + Blank Custom
 * - Arbitrary custom Attributes, 5 Modifier Modes (d20, direct, percentile, none, custom formula)
 * - Combat Role Bindings, Custom Saves, Derived Sheet Formulas (zero-eval), and Toggleable Sheet Sections
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import { evaluateFormula } from '../scripting/declarative-engine.js';
import { normalizeProgression } from './progression.js';
import { serializeAdvancement, proficiencyBonus } from './advancement.js';
import { normalizeCardProfile } from '../entities/card-profiles.js';
import { skillStatId } from './skill-stats.js';

export const DEFAULT_SHEET_SECTIONS = {
    combatLines: true,
    gear: true,
    proficiencies: true,
    saves: true,
    skills: true,
    traits: true,
    abilities: true,
    spells: true,
    hitDice: true,
    statuses: true,
};

export const MODIFIER_MODES = [
    { id: 'd20', label: 'D20 Standard: floor((score - 10) / 2)' },
    { id: 'direct', label: 'Direct Bonus: modifier = score' },
    { id: 'percentile', label: 'Percentile: floor(score / 10)' },
    { id: 'none', label: 'None (Raw Score Only)' },
    { id: 'custom', label: 'Custom Formula (uses `val`)' },
];

export const RULESET_PACKS = {
    dnd_lite: {
        id: 'dnd_lite',
        name: 'D&D / Pathfinder-Lite',
        description: 'Classic 6-attribute fantasy RPG with d20 modifiers, AC, Fort/Ref/Will saves, HD, and shared Spell Slots.',
        modifierMode: 'd20',
        customModifierFormula: '',
        attributes: [
            { id: 'STR', label: 'Strength', default: 14, min: 1, max: 30 },
            { id: 'DEX', label: 'Dexterity', default: 12, min: 1, max: 30 },
            { id: 'CON', label: 'Constitution', default: 14, min: 1, max: 30 },
            { id: 'INT', label: 'Intelligence', default: 10, min: 1, max: 30 },
            { id: 'WIS', label: 'Wisdom', default: 12, min: 1, max: 30 },
            { id: 'CHA', label: 'Charisma', default: 10, min: 1, max: 30 },
        ],
        saves: [
            { id: 'fort', label: 'Fortitude', statId: 'CON' },
            { id: 'ref', label: 'Reflex', statId: 'DEX' },
            { id: 'will', label: 'Will', statId: 'WIS' },
        ],
        roles: { meleeStat: 'STR', rangedStat: 'DEX', defenseStat: 'DEX', casterStat: 'INT', hpStat: 'CON', willpowerStat: 'WIS' },
        skills: ['Athletics', 'Stealth', 'Perception', 'Persuasion', 'Arcana', 'Insight', 'Survival', 'Intimidation'],
        derivedFormulas: { baseAc: '10 + mod.DEX' },
        defenseLabel: 'AC',
        resources: ['HP', 'Willpower', 'Spell Slots'],
        currencyLabel: 'Gold',
        sections: { ...DEFAULT_SHEET_SECTIONS },
        narrationHint: 'Use grounded fantasy RPG mechanics (AC, Fort/Ref/Will saves, Spell Slots, Willpower morale).',
    },
    classic_jrpg: {
        id: 'classic_jrpg',
        name: 'Classic JRPG / Anime RPG',
        description: 'Agility, Charisma, Luck & Vitality-driven RPG with direct stat modifiers, MP, and Crit scaling.',
        modifierMode: 'direct',
        customModifierFormula: '',
        attributes: [
            { id: 'STR', label: 'Strength', default: 6, min: 0, max: 99 },
            { id: 'AGI', label: 'Agility', default: 7, min: 0, max: 99 },
            { id: 'VIT', label: 'Vitality', default: 6, min: 0, max: 99 },
            { id: 'INT', label: 'Intelligence', default: 5, min: 0, max: 99 },
            { id: 'WIS', label: 'Wisdom', default: 5, min: 0, max: 99 },
            { id: 'CHA', label: 'Charisma', default: 6, min: 0, max: 99 },
            { id: 'LUK', label: 'Luck', default: 5, min: 0, max: 99 },
        ],
        saves: [
            { id: 'phys_def', label: 'Phys Def', statId: 'VIT' },
            { id: 'mag_def', label: 'Mag Def', statId: 'WIS' },
            { id: 'evade', label: 'Evade', statId: 'AGI' },
        ],
        roles: { meleeStat: 'STR', rangedStat: 'AGI', defenseStat: 'AGI', casterStat: 'INT', hpStat: 'VIT', willpowerStat: 'WIS' },
        skills: ['Acrobatics', 'Charm', 'Scouting', 'Tactics', 'Arcane', 'Craft'],
        skillStats: { Craft: 'INT', Tactics: 'INT' },
        derivedFormulas: { baseAc: '10 + mod.AGI', critChance: '5 + floor(LUK / 2)' },
        defenseLabel: 'Evade/Def',
        resources: ['HP', 'Willpower', 'MP'],
        currencyLabel: 'Gold',
        sections: { ...DEFAULT_SHEET_SECTIONS, hitDice: false },
        narrationHint: 'Use expressive JRPG mechanics driven by Agility, Charisma, Luck, MP, and signature skills.',
    },
    narrative_lite: {
        id: 'narrative_lite',
        name: 'Narrative / Genre-Agnostic Lite',
        description: 'Streamlined 4-stat system (Might, Agility, Mind, Presence) for story-first campaigns.',
        modifierMode: 'direct',
        customModifierFormula: '',
        attributes: [
            { id: 'MIGHT', label: 'Might', default: 2, min: -2, max: 10 },
            { id: 'AGI', label: 'Agility', default: 2, min: -2, max: 10 },
            { id: 'MIND', label: 'Mind', default: 2, min: -2, max: 10 },
            { id: 'PRES', label: 'Presence', default: 2, min: -2, max: 10 },
        ],
        saves: [
            { id: 'guard', label: 'Guard', statId: 'MIGHT' },
            { id: 'resolve', label: 'Resolve', statId: 'MIND' },
        ],
        roles: { meleeStat: 'MIGHT', rangedStat: 'AGI', defenseStat: 'AGI', casterStat: 'MIND', hpStat: 'MIGHT', willpowerStat: 'PRES' },
        skills: ['Athletics', 'Stealth', 'Investigation', 'Persuasion'],
        derivedFormulas: { baseAc: '10 + mod.AGI' },
        defenseLabel: 'Defense',
        resources: ['HP', 'Willpower', 'Edge'],
        currencyLabel: 'Credits',
        sections: { ...DEFAULT_SHEET_SECTIONS, spells: false, hitDice: false },
        narrationHint: 'Keep mechanics light and story-first using Might, Agility, Mind, and Presence.',
    },
    scifi_cyberpunk: {
        id: 'scifi_cyberpunk',
        name: 'Sci-Fi / Cyberpunk',
        description: 'High-tech attributes (Body, Reflex, Tech, Cool, Int) with Armor, Firewall, and RAM/Energy.',
        modifierMode: 'direct',
        customModifierFormula: '',
        attributes: [
            { id: 'BODY', label: 'Body', default: 5, min: 1, max: 20 },
            { id: 'REF', label: 'Reflex', default: 6, min: 1, max: 20 },
            { id: 'TECH', label: 'Tech', default: 5, min: 1, max: 20 },
            { id: 'COOL', label: 'Cool', default: 5, min: 1, max: 20 },
            { id: 'INT', label: 'Intellect', default: 5, min: 1, max: 20 },
        ],
        saves: [
            { id: 'fort', label: 'Fortitude', statId: 'BODY' },
            { id: 'firewall', label: 'Firewall', statId: 'TECH' },
            { id: 'resolve', label: 'Resolve', statId: 'COOL' },
        ],
        roles: { meleeStat: 'BODY', rangedStat: 'REF', defenseStat: 'REF', casterStat: 'TECH', hpStat: 'BODY', willpowerStat: 'COOL' },
        skills: ['Hacking', 'Firearms', 'Stealth', 'Streetwise', 'Engineering'],
        derivedFormulas: { baseAc: '10 + mod.REF' },
        defenseLabel: 'Armor',
        resources: ['HP', 'Willpower', 'RAM/Energy'],
        currencyLabel: 'Eddies',
        sections: { ...DEFAULT_SHEET_SECTIONS, spells: false, hitDice: false },
        narrationHint: 'Use tactical cyberpunk/sci-fi framing: Armor ratings, cyberware RAM/Energy, and neural Willpower.',
    },
    cultivation_xianxia: {
        id: 'cultivation_xianxia',
        name: 'Cultivation / Xianxia',
        description: 'Realm-based progression with Body, Qi, Soul, Comprehension, Fortune, and Dao Heart.',
        modifierMode: 'direct',
        customModifierFormula: '',
        attributes: [
            { id: 'BODY', label: 'Body', default: 5, min: 1, max: 99 },
            { id: 'QI', label: 'Qi', default: 6, min: 1, max: 99 },
            { id: 'SOUL', label: 'Soul', default: 5, min: 1, max: 99 },
            { id: 'COMP', label: 'Comprehension', default: 5, min: 1, max: 99 },
            { id: 'FORTUNE', label: 'Fortune', default: 4, min: 1, max: 99 },
        ],
        saves: [
            { id: 'body_guard', label: 'Body Guard', statId: 'BODY' },
            { id: 'dao_heart', label: 'Dao Heart', statId: 'SOUL' },
            { id: 'qi_sense', label: 'Qi Sense', statId: 'QI' },
        ],
        roles: { meleeStat: 'BODY', rangedStat: 'QI', defenseStat: 'QI', casterStat: 'COMP', hpStat: 'BODY', willpowerStat: 'SOUL' },
        skills: ['Sword Intent', 'Alchemy', 'Formation', 'Qinggong', 'Meditation'],
        skillStats: { 'Sword Intent': 'BODY', Alchemy: 'COMP', Formation: 'COMP', Qinggong: 'QI', Meditation: 'SOUL' },
        derivedFormulas: { baseAc: '10 + mod.QI' },
        defenseLabel: 'Guard',
        resources: ['HP', 'Dao Heart', 'Qi Pool'],
        currencyLabel: 'Spirit Stones',
        sections: { ...DEFAULT_SHEET_SECTIONS, hitDice: false },
        narrationHint: 'Frame power through cultivation realms, Qi expenditure, sword intent, and Dao Heart stability.',
    },
};

export function computeAttributeModifier(score, mode = 'd20', customFormula = '') {
    const val = Number(score);
    if (!Number.isFinite(val)) return 0;
    if (mode === 'direct') return Math.round(val);
    if (mode === 'percentile') return Math.floor(val / 10);
    if (mode === 'none') return 0;
    if (mode === 'custom' && customFormula?.trim()) {
        return Math.round(evaluateFormula(customFormula, { val, score: val }));
    }
    return Math.floor((val - 10) / 2);
}

/**
 * Computes live attribute modifiers, derived sheet formulas, Base/Total AC,
 * and effective Saves/Skills (combining base + equipment + bounded class bonuses).
 */
export function computeDerivedSheetStats(character = {}, schema = RULESET_PACKS.dnd_lite, equipBonuses = {}, classBonuses = {}) {
    const sc = schema || RULESET_PACKS.dnd_lite;
    const rawAttrs = character.attributes || {};
    const scores = {};
    const modifiers = {};

    for (const def of sc.attributes || []) {
        const id = typeof def === 'string' ? def : def.id;
        const val = rawAttrs[id] !== undefined ? Number(rawAttrs[id]) : Number(def.default ?? 10);
        scores[id] = Number.isFinite(val) ? val : 10;
        modifiers[id] = computeAttributeModifier(scores[id], sc.modifierMode || 'd20', sc.customModifierFormula);
    }

    const formulaVars = { ...scores, mod: modifiers, level: Number(character.level) || 1 };
    formulaVars.prof = proficiencyBonus(sc.advancement, formulaVars.level, formulaVars);
    const derived = {};
    for (const [k, expr] of Object.entries(sc.derivedFormulas || {})) {
        derived[k] = Math.round(evaluateFormula(expr, formulaVars));
    }

    const defStat = sc.roles?.defenseStat;
    const baseAc = derived.baseAc !== undefined
        ? derived.baseAc
        : (10 + (defStat ? (modifiers[defStat] || 0) : 0));
    const totalAc = baseAc + (Number(equipBonuses?.ac) || 0);

    const saves = {};
    const saveBonuses = classBonuses?.saves || {};
    for (const s of sc.saves || []) {
        const id = typeof s === 'string' ? s : s.id;
        const statId = typeof s === 'object' ? s.statId : null;
        const base = character.saves?.[id] !== undefined
            ? Number(character.saves[id])
            : (statId ? (modifiers[statId] || 0) : 0);
        saves[id] = base + (Number(saveBonuses[id]) || 0);
    }

    const skillBonuses = classBonuses?.skills || {};
    const skills = (character.skills || []).map(sk => {
        const name = typeof sk === 'string' ? sk : sk.name;
        const statId = skillStatId(sk, sc);
        const statMod = statId ? (modifiers[statId] || 0) : 0;
        const classB = Number(skillBonuses[name?.toLowerCase()] || 0);
        const base = typeof sk === 'object' ? (Number(sk.bonus) || 0) : 0;
        return {
            name,
            statId,
            bonus: base + classB,
            total: base + statMod + classB,
        };
    });

    return { scores, modifiers, baseAc, totalAc, saves, skills, derived, prof: formulaVars.prof };
}

export function getRuleset(id = 'dnd_lite', customPacks = {}) {
    return customPacks?.[id] || RULESET_PACKS[id] || RULESET_PACKS.dnd_lite;
}

export function createBlankCustomSchema(name = 'Custom RPG System') {
    const id = String(name || 'custom').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'custom';
    return {
        id,
        name: String(name || 'Custom RPG System'),
        description: 'Custom user-defined RPG stat sheet.',
        modifierMode: 'direct',
        customModifierFormula: '',
        attributes: [
            { id: 'STR', label: 'Strength', default: 5, min: 0, max: 100 },
            { id: 'AGI', label: 'Agility', default: 5, min: 0, max: 100 },
            { id: 'CHA', label: 'Charisma', default: 5, min: 0, max: 100 },
            { id: 'INT', label: 'Intelligence', default: 5, min: 0, max: 100 },
        ],
        saves: [
            { id: 'fort', label: 'Fortitude', statId: 'STR' },
            { id: 'ref', label: 'Reflex', statId: 'AGI' },
            { id: 'will', label: 'Will', statId: 'CHA' },
        ],
        roles: { meleeStat: 'STR', rangedStat: 'AGI', defenseStat: 'AGI', casterStat: 'INT', hpStat: 'STR', willpowerStat: 'CHA' },
        skills: ['Athletics', 'Stealth', 'Persuasion', 'Perception'],
        derivedFormulas: { baseAc: '10 + mod.AGI' },
        defenseLabel: 'Defense',
        resources: ['HP', 'Willpower'],
        currencyLabel: 'Gold',
        sections: { ...DEFAULT_SHEET_SECTIONS },
        narrationHint: '',
    };
}

export function normalizeCustomRuleset(raw = {}) {
    const base = createBlankCustomSchema(raw.name || 'Custom Ruleset');
    const id = String(raw.id || raw.name || 'custom').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'custom';
    const attrs = Array.isArray(raw.attributes) && raw.attributes.length
        ? raw.attributes.map(a => typeof a === 'string'
            ? { id: a.toUpperCase(), label: a, default: 10, min: 0, max: 100 }
            : { id: String(a.id || a.label || 'STAT').toUpperCase(), label: String(a.label || a.id), default: Number(a.default ?? 10), min: Number(a.min ?? 0), max: Number(a.max ?? 100) })
        : base.attributes;

    const saves = Array.isArray(raw.saves) && raw.saves.length
        ? raw.saves.map(s => typeof s === 'string'
            ? { id: s.toLowerCase(), label: s, statId: attrs[0]?.id || '' }
            : { id: String(s.id || s.label).toLowerCase(), label: String(s.label || s.id), statId: String(s.statId || '') })
        : base.saves;

    return {
        ...base,
        ...deepClone(raw),
        id,
        name: String(raw.name || base.name),
        attributes: attrs,
        saves,
        sections: { ...DEFAULT_SHEET_SECTIONS, ...(raw.sections || {}) },
        ...(raw.progression ? { progression: normalizeProgression(raw.progression) } : {}),
        ...(raw.advancement ? { advancement: serializeAdvancement(raw.advancement) } : {}),
        ...(raw.cardProfile ? { cardProfile: normalizeCardProfile(raw.cardProfile) } : {}),
    };
}
