import { describe, it, expect } from 'vitest';
import { createSeededRng, rollFormula, resolveCommittedRoll, generateRngQueue, buildDiceDirectives } from '../src/core/dice/dice.js';
import { getRuleset, normalizeCustomRuleset } from '../src/core/rulesets/rulesets.js';
import { STARTER_CLASSES, applyClassProgression } from '../src/core/rulesets/classes.js';
import { classifySkillIntent, registerSkill, createEmptyRegistry, evaluatePassives } from '../src/core/rulesets/skill-registry.js';

describe('Hybrid Anti-Hallucination Dice Engine', () => {
    it('enforces DC commitment before rolling and produces deterministic verdicts', () => {
        const bad = resolveCommittedRoll({ who: 'PC', forAction: 'Climb', dc: undefined });
        expect(bad.ok).toBe(false);

        const rng = createSeededRng(42);
        const res = resolveCommittedRoll({ who: 'PC', forAction: 'Climb', formula: '1d20+4', dc: 12, rng });
        expect(res.ok).toBe(true);
        expect(res.dc).toBe(12);
        expect(['crit_success', 'success', 'fail', 'crit_fail']).toContain(res.verdict);
        expect(res.formatted).toContain('DC 12');
    });

    it('generates pre-rolled RNG queues and 3-level Dice Strictness directives', () => {
        const q = generateRngQueue(createSeededRng(7), { includeD100: true });
        expect(q).toContain('[RNG_QUEUE]');
        expect(q).toContain('d100:');

        expect(buildDiceDirectives({ strictness: 'off' }).staticText).toBe('');
        expect(buildDiceDirectives({ strictness: 'dramatic' }).staticText).toContain('high-stakes dramatic');
        expect(buildDiceDirectives({ strictness: 'full', boardActive: true }).dynamicText).toContain('Combat Board is active');
    });
});

describe('Ruleset Packs, Class Progression & Skill Registry', () => {
    it('applies class level-up milestones without duplicating granted levels', () => {
        const base = { name: 'Aric', level: 1, hp: 20, maxHp: 20, ac: 12, bab: 4 };
        const r1 = applyClassProgression(base, STARTER_CLASSES.warrior, 3);
        expect(r1.character.attacksPerRound).toBe(2);
        expect(r1.character.passives).toContain('relentless');
        expect(r1.character.passives).toContain('brutal_strike');
        const hpAfterL3 = r1.character.maxHp;

        // Re-applying Lv.3 must not double-add maxHp
        const r2 = applyClassProgression(r1.character, STARTER_CLASSES.warrior, 3);
        expect(r2.character.maxHp).toBe(hpAfterL3);
        expect(r2.unlocked).toEqual([]);
    });

    it('classifies skill intent accurately and evaluates built-in passives', () => {
        expect(classifySkillIntent({ name: 'Mending Light', description: 'Restore ally wounds' })).toBe('heal');
        expect(classifySkillIntent({ name: 'Arcane Lock', description: 'Noncombat utility seal' })).toBe('noncombat');
        expect(classifySkillIntent({ name: 'Unknown Mystery', description: 'Bends fate' })).toBe('special');

        const reg = registerSkill(createEmptyRegistry(), { name: 'Ice Lance', damage: '2d6' });
        expect(reg.skills.ice_lance.intent).toBe('attack');

        const hits = evaluatePassives('hit', { passives: ['brutal_strike', 'pack_tactics'] }, { isMelee: true, allyAdjacentToTarget: true });
        expect(hits.length).toBe(2);

        const rs = getRuleset('cultivation_xianxia');
        expect(rs.currencyLabel).toBe('Spirit Stones');
        expect(normalizeCustomRuleset({ name: 'Steampunk' }).id).toBe('steampunk');
    });
});
