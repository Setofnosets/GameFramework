import { describe, it, expect } from 'vitest';
import {
    RULESET_PACKS,
    computeAttributeModifier,
    computeDerivedSheetStats,
    createBlankCustomSchema,
} from '../src/core/rulesets/rulesets.js';
import { rpgSheetModule, applySchemaToSheet, normalizeRichEntry, createDefaultPc } from '../src/modules/rpg-sheet.js';

describe('Schema-Driven Customizable RPG System & Derived Stats', () => {
    it('supports all 5 modifier modes (d20, direct, percentile, none, custom formula)', () => {
        expect(computeAttributeModifier(14, 'd20')).toBe(2);
        expect(computeAttributeModifier(7, 'direct')).toBe(7);
        expect(computeAttributeModifier(65, 'percentile')).toBe(6);
        expect(computeAttributeModifier(18, 'none')).toBe(0);
        expect(computeAttributeModifier(15, 'custom', 'floor(val / 3)')).toBe(5);
    });

    it('computes derived formulas and shapes RPG Sheet projections per active schema', () => {
        const jrpg = RULESET_PACKS.classic_jrpg;
        let st = applySchemaToSheet(rpgSheetModule.empty(), jrpg);
        st.pc.attributes.AGI = 8;
        st.pc.attributes.LUK = 10;

        const derived = computeDerivedSheetStats(st.pc, jrpg, { ac: 3 });
        expect(derived.baseAc).toBe(18);
        expect(derived.totalAc).toBe(21);
        expect(derived.derived.critChance).toBe(10);

        const proj = rpgSheetModule.projectForPrompt(st, { schema: jrpg });
        expect(proj.fullText).toContain('AGI 8 (+8)');
        expect(proj.fullText).toContain('LUK 10 (+10)');
        expect(proj.fullText).not.toContain('HD:'); // hitDice disabled in classic_jrpg

        const blank = createBlankCustomSchema('My Agile System');
        expect(blank.attributes.some(a => a.id === 'AGI')).toBe(true);
    });

    it('normalizes both plain-string and rich entries and provides rich starter PC descriptions/effects', () => {
        const strNorm = normalizeRichEntry('Firebolt', 'Cantrip');
        expect(strNorm).toEqual({ name: 'Firebolt', category: 'Cantrip', description: '', effect: '', meta: '' });

        const objNorm = normalizeRichEntry({
            name: 'Iron Will',
            category: 'Trait',
            description: 'Unbreakable resolve.',
            effect: '+2 Will saves.',
            uses: 1,
            maxUses: 1,
        });
        expect(objNorm.description).toBe('Unbreakable resolve.');
        expect(objNorm.effect).toBe('+2 Will saves.');
        expect(objNorm.meta).toContain('Uses: 1/1');

        const pc = createDefaultPc('Hero', 'warrior', RULESET_PACKS.dnd_lite);
        expect(pc.traits[0].description.length).toBeGreaterThan(5);
        expect(pc.traits[0].effect.length).toBeGreaterThan(5);
        expect(pc.abilities[0].description.length).toBeGreaterThan(5);
        expect(pc.abilities[0].effect.length).toBeGreaterThan(5);
        expect(pc.cantrips[0].effect.length).toBeGreaterThan(5);
    });
});
