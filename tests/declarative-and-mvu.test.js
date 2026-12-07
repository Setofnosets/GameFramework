import { describe, it, expect } from 'vitest';
import {
    validateStatData,
    evaluateFormula,
    applyComputedFormulas,
    evaluateEventPacks,
} from '../src/core/scripting/declarative-engine.js';
import { detectMvuCard, importMvuCardToScript } from '../src/core/scripting/mvu-importer.js';

describe('Tier 1 Declarative Schema, Safe Formulas & EventPacks', () => {
    it('validates/clamps typed stat_data and computes zero-eval derived formulas', () => {
        const schema = {
            con: { type: 'number', default: 12, min: 1, max: 30 },
            affection: { type: 'meter', default: 20, min: 0, max: 100 },
        };
        const validated = validateStatData(schema, { con: 14, affection: 150 });
        expect(validated).toEqual({ con: 14, affection: 100 });

        expect(evaluateFormula('20 + con * 5', validated)).toBe(90);
        expect(evaluateFormula('clamp(floor(con / 3) * 10, 0, 35)', validated)).toBe(35);

        const computed = applyComputedFormulas({ maxHp: '20 + con * 5' }, validated);
        expect(computed.maxHp).toBe(90);
    });

    it('evaluates EventPack when->then rules and enforces once tracking', () => {
        const packs = [
            {
                id: 'close_friend',
                once: true,
                when: [{ path: 'affection', op: '>=', value: 50 }],
                then: {
                    set: { stage: 'Close Friend' },
                    unlockFlag: 'unlocked_shrine',
                    injectEvent: 'Bond deepened!',
                },
            },
        ];

        const r1 = evaluateEventPacks(packs, { affection: 55, stage: 'Stranger' }, []);
        expect(r1.data.stage).toBe('Close Friend');
        expect(r1.data.flags).toContain('unlocked_shrine');
        expect(r1.injections).toEqual(['Bond deepened!']);
        expect(r1.firedEventIds).toEqual(['close_friend']);

        // Second run must NOT re-fire `once: true` rule
        const r2 = evaluateEventPacks(packs, r1.data, r1.firedEventIds);
        expect(r2.newlyFired).toEqual([]);
        expect(r2.injections).toEqual([]);
    });
});

describe('MVU Card Detector & Native Importer', () => {
    it('detects MVU tags and converts stat_data into a zero-dependency GameFramework script', () => {
        const card = {
            name: 'Aria',
            description: 'Uses <UpdateVariable> and stat_data = {"hp": 80, "affection": 35, "gold": 120}',
        };
        const det = detectMvuCard(card);
        expect(det.isMvu).toBe(true);

        const imported = importMvuCardToScript(card);
        expect(imported.language).toBe('declarative');
        expect(imported.schema.hp.default).toBe(80);
        expect(imported.schema.affection.type).toBe('meter');
        expect(imported.hudLayout.tabs[0].widgets.length).toBeGreaterThanOrEqual(3);
    });
});
