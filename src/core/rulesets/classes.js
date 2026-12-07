/**
 * Structured Class System with deterministic level-up progression milestones,
 * features, passives, stat bonuses, and custom resource pools.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';

export const STARTER_CLASSES = {
    warrior: {
        id: 'warrior',
        name: 'Warrior',
        rulesetId: 'dnd_lite',
        hitDie: 10,
        resourcePools: { stamina: { max: 3, perLevel: 1 } },
        milestones: [
            { level: 1, features: ['Second Wind'], passives: ['relentless'], statBonuses: { maxHp: 10, ac: 1 }, skillIds: ['power_strike'] },
            { level: 3, features: ['Extra Attack (APR 2)'], passives: ['brutal_strike'], statBonuses: { maxHp: 12, attacksPerRound: 2 }, skillIds: ['cleave'] },
            { level: 5, features: ['Indomitable Will'], passives: [], statBonuses: { maxHp: 14, maxWillpower: 10 }, skillIds: ['war_cry'] },
        ],
    },
    arcanist: {
        id: 'arcanist',
        name: 'Arcanist',
        rulesetId: 'dnd_lite',
        hitDie: 6,
        resourcePools: { mana: { max: 10, perLevel: 5 } },
        milestones: [
            { level: 1, features: ['Arcane Focus'], passives: [], statBonuses: { maxHp: 6, spellDc: 13 }, skillIds: ['firebolt', 'frost_cone'] },
            { level: 3, features: ['Empowered Casting'], passives: [], statBonuses: { maxHp: 6, spellDc: 15 }, skillIds: ['lightning_line'] },
            { level: 5, features: ['Arcane Surge'], passives: [], statBonuses: { maxHp: 8, spellDc: 17 }, skillIds: ['fireball'] },
        ],
    },
    rogue: {
        id: 'rogue',
        name: 'Rogue',
        rulesetId: 'dnd_lite',
        hitDie: 8,
        resourcePools: { focus: { max: 3, perLevel: 1 } },
        milestones: [
            { level: 1, features: ['Cunning Footwork'], passives: ['sneak_attack'], statBonuses: { maxHp: 8, ac: 1 }, skillIds: ['backstab'] },
            { level: 3, features: ['Evasion'], passives: ['pack_tactics'], statBonuses: { maxHp: 8, attacksPerRound: 2 }, skillIds: ['smoke_bomb'] },
        ],
    },
    cleric: {
        id: 'cleric',
        name: 'Cleric',
        rulesetId: 'dnd_lite',
        hitDie: 8,
        resourcePools: { faith: { max: 4, perLevel: 2 } },
        milestones: [
            { level: 1, features: ['Channel Grace'], passives: [], statBonuses: { maxHp: 8, spellDc: 13 }, skillIds: ['mend_wounds', 'radiant_lance'] },
            { level: 3, features: ['Sanctuary Aura'], passives: ['regeneration'], statBonuses: { maxHp: 10, maxWillpower: 10 }, skillIds: ['mass_heal'] },
        ],
    },
    netrunner: {
        id: 'netrunner',
        name: 'Netrunner',
        rulesetId: 'scifi_cyberpunk',
        hitDie: 6,
        resourcePools: { ram: { max: 8, perLevel: 2 } },
        milestones: [
            { level: 1, features: ['Quickhack Deck'], passives: [], statBonuses: { maxHp: 8, spellDc: 13 }, skillIds: ['short_circuit'] },
            { level: 3, features: ['Overclock'], passives: [], statBonuses: { maxHp: 8, spellDc: 15 }, skillIds: ['system_shock'] },
        ],
    },
    sword_cultivator: {
        id: 'sword_cultivator',
        name: 'Sword Cultivator',
        rulesetId: 'cultivation_xianxia',
        hitDie: 10,
        resourcePools: { qi: { max: 20, perLevel: 10 } },
        milestones: [
            { level: 1, features: ['Qi Condensation Sword'], passives: ['brutal_strike'], statBonuses: { maxHp: 12 }, skillIds: ['sword_qi_line'] },
            { level: 3, features: ['Foundation Sword Domain'], passives: ['relentless'], statBonuses: { maxHp: 16, attacksPerRound: 2 }, skillIds: ['thousand_blades'] },
        ],
    },
};

/**
 * Deterministically applies all class milestones up to `targetLevel` without duplicating already-granted levels.
 */
export function applyClassProgression(character, classDef, targetLevel) {
    const next = deepClone(character || {});
    if (!classDef) return { character: next, unlocked: [] };

    const lvl = Math.max(1, Number(targetLevel) || next.level || 1);
    next.level = lvl;
    next.classId = classDef.id;
    next.className = classDef.name;
    next.pendingLevelUp = false;

    const granted = new Set(next.grantedMilestones || []);
    const features = new Set(next.features || []);
    const passives = new Set(next.passives || []);
    const skillIds = new Set(next.skillIds || []);
    const unlocked = [];

    for (const m of classDef.milestones || []) {
        const mKey = `${classDef.id}:L${m.level}`;
        if (m.level > lvl || granted.has(mKey)) continue;
        granted.add(mKey);
        for (const f of m.features || []) features.add(f);
        for (const p of m.passives || []) passives.add(p);
        for (const s of m.skillIds || []) skillIds.add(s);

        const sb = m.statBonuses || {};
        if (sb.maxHp) {
            next.maxHp = (next.maxHp || 20) + sb.maxHp;
            next.hp = (next.hp || 20) + sb.maxHp;
        }
        if (sb.maxWillpower) {
            next.maxWillpower = (next.maxWillpower || 20) + sb.maxWillpower;
            next.willpower = (next.willpower || 20) + sb.maxWillpower;
        }
        if (sb.ac) next.ac = (next.ac || 12) + sb.ac;
        if (sb.spellDc) next.spellDc = Math.max(next.spellDc || 12, sb.spellDc);
        if (sb.attacksPerRound) {
            next.attacksPerRound = Math.max(next.attacksPerRound || 1, sb.attacksPerRound);
            if (next.attacksPerRound === 2 && (!next.iterativeBonuses || next.iterativeBonuses.length < 2)) {
                const base = (next.bab || 4);
                next.iterativeBonuses = [base, Math.max(0, base - 5)];
            }
        }
        unlocked.push({ level: m.level, features: m.features || [], passives: m.passives || [] });
    }

    next.grantedMilestones = [...granted];
    next.features = [...features];
    next.passives = [...passives];
    next.skillIds = [...skillIds];
    return { character: next, unlocked };
}
