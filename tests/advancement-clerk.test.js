import { describe, it, expect } from 'vitest';
import { buildClerkMessages } from '../src/modules/clerk-protocol.js';
import { RULESET_PACKS, normalizeCustomRuleset } from '../src/core/rulesets/rulesets.js';
import { getAdvancementPreset } from '../src/core/rulesets/advancement.js';

function cfgFor(advancement) {
    const schema = normalizeCustomRuleset({ ...RULESET_PACKS.dnd_lite, name: 'Clerk Test', advancement });
    return { modules: { rpgSheet: true }, rpg: { rulesetId: schema.id, customSchemas: { [schema.id]: schema } } };
}

const sys = (config) => buildClerkMessages({ config, state: {} })[0].content;

describe('Clerk XP rubric per advancement mode', () => {
    it('classic systems ask for a size instead of a number', () => {
        const text = sys({ modules: { rpgSheet: true } });
        expect(text).toContain('"awardXp": { "size": "minor|moderate|major|milestone"');
        expect(text).not.toContain('"awardXp": 0');
        expect(text).toMatch(/XP Rubric \(Earned-Only\)/);
        expect(text).not.toContain('proposeLevelUp');
        expect(text).not.toContain('skillProgress');
    });

    it('mentions automatic combat/quest XP and party sharing for full profiles', () => {
        const text = sys(cfgFor(getAdvancementPreset('dnd_lite').advancement));
        expect(text).toMatch(/granted automatically/);
        expect(text).toMatch(/xpReward/);
        expect(text).toMatch(/shared by the whole party/);
    });

    it('milestone systems get proposeLevelUp and no awardXp', () => {
        const text = sys(cfgFor(getAdvancementPreset('narrative_lite').advancement));
        expect(text).toContain('"proposeLevelUp"');
        expect(text).not.toContain('"awardXp"');
        expect(text).toMatch(/Milestone leveling/);
    });

    it('skill-based systems award currency and skill progress', () => {
        const text = sys(cfgFor(getAdvancementPreset('scifi_cyberpunk').advancement));
        expect(text).toContain('"awardXp"');
        expect(text).toContain('"skillProgress"');
        expect(text).toMatch(/IP Rubric/);
        expect(text).toMatch(/Skill Growth Rubric/);
        expect(text).toMatch(/no character levels/);
    });

    it('none systems never send XP', () => {
        const text = sys(cfgFor({ mode: 'none' }));
        expect(text).not.toContain('"awardXp"');
        expect(text).toMatch(/no XP or levels/);
    });
});
