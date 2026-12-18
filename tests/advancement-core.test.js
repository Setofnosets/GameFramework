import { describe, it, expect } from 'vitest';
import {
    normalizeAdvancement,
    classicAdvancement,
    isClassicAdvancement,
    requirementForLevel,
    cumulativeThreshold,
    nextThreshold,
    xpProgress,
    isLevelUpReady,
    addXpToUnit,
    advanceLevelXp,
    resolveXpAmount,
    combatXpForUnit,
    parseXpAward,
    tierForLevel,
    formatLevel,
    formatLevelWithTier,
    levelGrants,
    applyLevelGrants,
    buildLevelTable,
    proficiencyBonus,
    effectiveLevel,
    migrateUnitXp,
    getAdvancementPreset,
    ADVANCEMENT_PRESETS,
    advancementSnapshotOutdated,
    validateAdvancementConfig,
    serializeAdvancement,
} from '../src/core/rulesets/advancement.js';
import { evaluateFormula } from '../src/core/scripting/declarative-engine.js';
import { validateProgressionFormula, buildProgressionRules } from '../src/core/rulesets/progression.js';
import { RULESET_PACKS, computeDerivedSheetStats, normalizeCustomRuleset } from '../src/core/rulesets/rulesets.js';

const preset = (id) => normalizeAdvancement(getAdvancementPreset(id).advancement);

describe('pow() in formulas', () => {
    it('evaluates pow and passes progression validation', () => {
        expect(evaluateFormula('pow(2, 10)', {})).toBe(1024);
        expect(evaluateFormula('round(40 * pow(level, 1.8) + 60)', { level: 1 })).toBe(100);
        expect(validateProgressionFormula('pow(level, 2)', [])).toBe('');
        expect(evaluateFormula('pow(0, -1)', {})).toBe(0);
    });
});

describe('classic profile (no advancement block)', () => {
    it('normalizes a missing block to classic with the original numbers', () => {
        const adv = normalizeAdvancement(undefined);
        expect(isClassicAdvancement(adv)).toBe(true);
        expect(adv.mode).toBe('xp_levels');
        expect(adv.curve).toMatchObject({ type: 'geometric', base: 100, multiplier: 1.5 });
        expect(adv.counting).toBe('reset');
        expect(adv.levelUp).toBe('confirm');
        expect(adv.levelCap).toBeNull();
        expect(adv.partyXp).toBe('off');
        expect(adv.xp.sources).toEqual({ clerk: true, combat: false, quests: false, bench: true });
    });

    it('reproduces 100 x1.5 rounded per level', () => {
        const adv = classicAdvancement();
        expect([1, 2, 3, 4, 5, 6].map(l => requirementForLevel(adv, l))).toEqual([100, 150, 225, 338, 507, 761]);
        expect(nextThreshold(adv, 1)).toBe(100);
    });

    it('level-up subtracts and multiplies the stored requirement exactly like before', () => {
        const adv = classicAdvancement();
        const u = { level: 1, xp: 130, xpToNext: 100 };
        expect(addXpToUnit(u, adv, 0).gained).toBe(0);
        expect(isLevelUpReady(u, adv)).toBe(true);
        u.level = 2;
        advanceLevelXp(u, adv, 1);
        expect(u.xp).toBe(30);
        expect(u.xpToNext).toBe(150);
        expect(u.pendingLevelUp).toBe(false);
        // A stored (edited) requirement keeps being multiplied, as before.
        const v = { level: 4, xp: 0, xpToNext: 100 };
        v.level = 5;
        advanceLevelXp(v, adv, 4);
        expect(v.xpToNext).toBe(150);
    });
});

describe('curves per preset', () => {
    it('dnd_lite uses the cumulative 5e table with a cap of 20', () => {
        const adv = preset('dnd_lite');
        expect(adv.counting).toBe('cumulative');
        expect(cumulativeThreshold(adv, 1)).toBe(0);
        expect(cumulativeThreshold(adv, 2)).toBe(300);
        expect(cumulativeThreshold(adv, 5)).toBe(6500);
        expect(cumulativeThreshold(adv, 20)).toBe(355000);
        expect(requirementForLevel(adv, 4)).toBe(6500 - 2700);
        expect(nextThreshold(adv, 3)).toBe(2700);
        expect(nextThreshold(adv, 20)).toBeNull();
    });

    it('classic_jrpg uses a formula curve, reset counting, auto level-up, cap 99', () => {
        const adv = preset('classic_jrpg');
        expect(adv.levelUp).toBe('auto');
        expect(adv.levelCap).toBe(99);
        expect(requirementForLevel(adv, 1)).toBe(100);
        expect(requirementForLevel(adv, 10)).toBe(Math.round(40 * Math.pow(10, 1.8) + 60));
        expect(requirementForLevel(adv, 50)).toBeGreaterThan(requirementForLevel(adv, 49));
    });

    it('narrative_lite is milestone 1-10 and skill-based scifi has no level', () => {
        const nar = preset('narrative_lite');
        expect(nar.mode).toBe('milestone');
        expect(nar.levelCap).toBe(10);
        const sci = preset('scifi_cyberpunk');
        expect(sci.mode).toBe('skill_based');
        expect(sci.skillGrowth.currency).toBe(true);
        expect(sci.skillGrowth.byUse).toBe(true);
        expect(sci.currencyLabel).toBe('IP');
        expect(getAdvancementPreset('scifi_cyberpunk').progressionPools.every(p => p.source === 'currency')).toBe(true);
    });

    it('cultivation has 9 named realms of 9 stages', () => {
        const adv = preset('cultivation_xianxia');
        expect(adv.tiers).toHaveLength(9);
        expect(tierForLevel(adv, 1).name).toBe('Qi Condensation');
        expect(tierForLevel(adv, 12)).toMatchObject({ name: 'Foundation Establishment', step: 3 });
        expect(formatLevelWithTier(adv, 12)).toBe('Stage 12 · Foundation Establishment 3');
        expect(formatLevel(classicAdvancement(), 3)).toBe('Lv.3');
    });

    it('table curves extrapolate past the table when there is no cap', () => {
        const adv = normalizeAdvancement({ curve: { type: 'table', table: [100, 300] }, counting: 'cumulative' });
        expect(cumulativeThreshold(adv, 3)).toBe(300);
        expect(cumulativeThreshold(adv, 4)).toBe(500);
        expect(requirementForLevel(adv, 5)).toBe(200);
    });

    it('every preset normalizes and validates cleanly', () => {
        for (const id of Object.keys(ADVANCEMENT_PRESETS)) {
            const adv = preset(id);
            const attrs = RULESET_PACKS[id].attributes.map(a => a.id);
            expect(validateAdvancementConfig(adv, attrs)).toEqual({});
        }
    });
});

describe('caps, counting and multi-level crossing', () => {
    it('cumulative XP crossing several thresholds stays ready one level at a time', () => {
        const adv = preset('dnd_lite');
        const u = { level: 1, xp: 0, xpToNext: nextThreshold(adv, 1) };
        const res = addXpToUnit(u, adv, 3000);
        expect(res.ready).toBe(true);
        expect(u.pendingLevelUp).toBe(true);
        u.level = 2; advanceLevelXp(u, adv, 1);
        expect(u.xp).toBe(3000);
        expect(u.xpToNext).toBe(900);
        expect(u.pendingLevelUp).toBe(true);
        u.level = 3; advanceLevelXp(u, adv, 2);
        expect(u.pendingLevelUp).toBe(true);
        u.level = 4; advanceLevelXp(u, adv, 3);
        expect(u.pendingLevelUp).toBe(false);
        expect(xpProgress(u, adv)).toMatchObject({ cur: 300, need: 3800 });
    });

    it('reset counting carries the overflow', () => {
        const adv = normalizeAdvancement({ curve: { type: 'formula', formula: '100 * level' } });
        const u = { level: 1, xp: 0, xpToNext: 100 };
        addXpToUnit(u, adv, 350);
        u.level = 2; advanceLevelXp(u, adv, 1);
        expect(u).toMatchObject({ xp: 250, xpToNext: 200, pendingLevelUp: true });
        u.level = 3; advanceLevelXp(u, adv, 2);
        expect(u).toMatchObject({ xp: 50, xpToNext: 300, pendingLevelUp: false });
    });

    it('stops XP at the level cap', () => {
        const adv = normalizeAdvancement({ levelCap: 3 });
        const u = { level: 2, xp: 140, xpToNext: 150 };
        addXpToUnit(u, adv, 20);
        u.level = 3; advanceLevelXp(u, adv, 2);
        expect(u.xpToNext).toBeNull();
        expect(u.xp).toBe(0);
        const res = addXpToUnit(u, adv, 500);
        expect(res).toMatchObject({ gained: 0, capped: true });
        expect(isLevelUpReady(u, adv)).toBe(false);
        expect(xpProgress(u, adv).atCap).toBe(true);
    });
});

describe('XP sizes, pacing and combat', () => {
    it('maps sizes to a percent of the current requirement and scales by pacing', () => {
        const adv = normalizeAdvancement({});
        const u = { level: 1 };
        expect(resolveXpAmount(adv, { size: 'minor' }, u)).toBe(10);
        expect(resolveXpAmount(adv, 'major', u)).toBe(50);
        expect(resolveXpAmount(adv, { size: 'milestone' }, { level: 2 })).toBe(150);
        expect(resolveXpAmount(adv, 37, u)).toBe(37);
        const fast = normalizeAdvancement({ xp: { pacing: 'fast' } });
        expect(resolveXpAmount(fast, 'moderate', u)).toBe(38);
        const slow = normalizeAdvancement({ xp: { pacing: 'slow' } });
        expect(resolveXpAmount(slow, 'moderate', u)).toBe(13);
    });

    it('supports absolute sizes', () => {
        const adv = normalizeAdvancement({ xp: { sizeUnit: 'absolute', sizes: { minor: 50, moderate: 100, major: 250, milestone: 500 } } });
        expect(resolveXpAmount(adv, 'major', { level: 7 })).toBe(250);
    });

    it('parses awards in every accepted shape', () => {
        expect(parseXpAward(12)).toMatchObject({ amount: 12 });
        expect(parseXpAward('moderate')).toMatchObject({ size: 'moderate' });
        expect(parseXpAward({ size: 'MAJOR', reason: 'Saved the town' })).toMatchObject({ size: 'major', reason: 'Saved the town' });
        expect(parseXpAward({ size: 'huge' })).toBeNull();
        expect(parseXpAward(null)).toBeNull();
    });

    it('scales combat XP by enemy tier and caps at a milestone', () => {
        const adv = normalizeAdvancement({});
        const u = { level: 1 };
        expect(combatXpForUnit(adv, [{ tier: 'minion', defeated: true }, { tier: 'boss', defeated: true }], u)).toBe(45);
        expect(combatXpForUnit(adv, Array.from({ length: 10 }, () => ({ tier: 'legendary', defeated: true })), u)).toBe(100);
        expect(combatXpForUnit(adv, [{ tier: 'elite', defeated: false }], u)).toBe(0);
    });
});

describe('level table grants and proficiency', () => {
    const schema = RULESET_PACKS.dnd_lite;
    const statRules = buildProgressionRules(schema);

    it('grants hit die average + CON per level and a 5e proficiency bonus', () => {
        const adv = preset('dnd_lite');
        const u = { level: 1, classId: 'warrior', attributes: { CON: 14 }, hp: 20, maxHp: 20 };
        expect(levelGrants(adv, u, statRules, 2).hp).toBe(6 + 2);
        const notes = applyLevelGrants(u, adv, statRules, 1, 3);
        expect(u.maxHp).toBe(36);
        expect(notes).toEqual(['+8 max HP', '+8 max HP']);
        expect([1, 4, 5, 9, 13, 17].map(l => proficiencyBonus(adv, l))).toEqual([2, 2, 3, 4, 5, 6]);
    });

    it('exposes prof to derived formulas', () => {
        const sc = { ...schema, advancement: getAdvancementPreset('dnd_lite').advancement, derivedFormulas: { baseAc: '10 + mod.DEX', spellDc: '8 + prof + mod.INT' } };
        const d = computeDerivedSheetStats({ level: 5, attributes: { DEX: 12, INT: 16 } }, sc);
        expect(d.prof).toBe(3);
        expect(d.derived.spellDc).toBe(14);
    });

    it('grants custom resources per level', () => {
        const adv = normalizeAdvancement({ grants: { resourcesPerLevel: { qi: '10' } } });
        const u = { level: 1, customPools: {} };
        applyLevelGrants(u, adv, null, 1, 2);
        expect(u.customPools.qi).toMatchObject({ cur: 10, max: 10 });
    });

    it('builds a level table preview', () => {
        const adv = preset('dnd_lite');
        const rows = buildLevelTable(adv, { unit: { classId: 'warrior', attributes: { CON: 14 } }, statRules, maxRows: 30 });
        expect(rows).toHaveLength(20);
        expect(rows[0]).toMatchObject({ level: 1, xpTotal: 0, hp: 0, prof: 2, tier: 'Local Heroes' });
        expect(rows[4]).toMatchObject({ level: 5, xpTotal: 6500, hp: 8, prof: 3 });
        expect(buildLevelTable(preset('scifi_cyberpunk'))).toEqual([]);
    });
});

describe('effective level and migration', () => {
    it('defaults the effective level to 1 and evaluates a formula', () => {
        expect(effectiveLevel(normalizeAdvancement({ mode: 'skill_based' }), { level: 7 })).toBe(1);
        const adv = preset('scifi_cyberpunk');
        expect(effectiveLevel(adv, {}, null, { totalRanks: 9 })).toBe(3);
    });

    it('switching profile recomputes the threshold and never lowers the level', () => {
        const classic = classicAdvancement();
        const dnd = preset('dnd_lite');
        const u = { level: 4, xp: 120, xpToNext: 338 };
        migrateUnitXp(u, classic, dnd);
        expect(u.level).toBe(4);
        expect(u.xp).toBe(2700 + 120);
        expect(u.xpToNext).toBe(6500);
        migrateUnitXp(u, dnd, classic);
        expect(u.level).toBe(4);
        expect(u.xp).toBe(120);
        expect(u.xpToNext).toBe(338);
    });

    it('keeps a level above a new cap and stops XP there', () => {
        const capped = normalizeAdvancement({ levelCap: 3 });
        const u = { level: 6, xp: 40, xpToNext: 761 };
        migrateUnitXp(u, classicAdvancement(), capped);
        expect(u.level).toBe(6);
        expect(u.xpToNext).toBeNull();
        expect(u.xp).toBe(0);
    });

    it('stashes level XP when entering skill-based and restores it when leaving', () => {
        const sci = preset('scifi_cyberpunk');
        const u = { level: 3, xp: 80, xpToNext: 225 };
        migrateUnitXp(u, classicAdvancement(), sci);
        expect(u.xp).toBe(0);
        expect(u.levelXpStash).toMatchObject({ xp: 80 });
        u.xp = 12;
        migrateUnitXp(u, sci, classicAdvancement());
        expect(u.xp).toBe(80);
        expect(u.xpToNext).toBe(225);
        expect(u.levelXpStash).toBeUndefined();
    });

    it('detects outdated snapshots only when the profile really changed', () => {
        const state = { pc: {} };
        expect(advancementSnapshotOutdated(state, RULESET_PACKS.dnd_lite)).toBe(false);
        const custom = normalizeCustomRuleset({ name: 'X', advancement: { mode: 'milestone' } });
        expect(custom.advancement.mode).toBe('milestone');
        expect(advancementSnapshotOutdated(state, custom)).toBe(true);
        expect(advancementSnapshotOutdated({ pc: {}, advancementRules: serializeAdvancement(custom.advancement) }, custom)).toBe(false);
    });

    it('validates formulas', () => {
        const errs = validateAdvancementConfig(normalizeAdvancement({ curve: { type: 'formula', formula: 'level * bogus' }, grants: { hpPerLevel: 'hitDie + mod.CON' } }), ['CON']);
        expect(errs['curve.formula']).toMatch(/bogus/);
        expect(errs['grants.hpPerLevel']).toBeUndefined();
    });
});
