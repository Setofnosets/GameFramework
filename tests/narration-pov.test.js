import { describe, it, expect } from 'vitest';
import {
    writingCraftModule,
    normalizePov,
    buildPovDirective,
    buildPovReminder,
    detectPovDrift,
    buildThinkingCapNudge,
} from '../src/modules/writing-craft.js';
import { composePromptZones } from '../src/core/prompt/composer.js';

const THIRD_PERSON_REPLY = 'Kael pushed the tavern door open and stepped inside. The barkeep glanced up at Kael, '
    + 'wiping a mug with a stained rag. Kael scanned the room for the courier he had been told to meet.';
const SECOND_PERSON_REPLY = 'You push the tavern door open and step inside. The barkeep glances up at you, '
    + 'wiping a mug with a stained rag. "Looking for someone, Kael?" he asks as you scan the room for the courier.';

describe('Narration POV lock', () => {
    it('normalizes free-form POV strings', () => {
        expect(normalizePov('Second Person').mode).toBe('second');
        expect(normalizePov('2nd person, present tense').mode).toBe('second');
        expect(normalizePov('first-person').mode).toBe('first');
        expect(normalizePov('third-person limited')).toMatchObject({ mode: 'third', variant: 'limited' });
        expect(normalizePov('omniscient').mode).toBe('third');
        expect(normalizePov('epistolary letters').mode).toBe('custom');
        expect(normalizePov('').mode).toBe('');
    });

    it('builds a hard POV rule and moves pov out of Story_Config', () => {
        const text = writingCraftModule.projectStatic(
            { enabled: true, storyConfig: { pov: 'Second Person', tone: 'noir' } },
            { userName: 'Kael' },
        );
        expect(text).toContain('<Narration_POV mode="second person">');
        expect(text).toContain('HARD RULE');
        expect(text).toContain('Kael');
        expect(text).not.toMatch(/- pov:/);
        expect(text).toContain('- tone: noir');
        expect(buildPovDirective('')).toBe('');
    });

    it('detects drift from second person into third person', () => {
        expect(detectPovDrift(THIRD_PERSON_REPLY, 'second person', { userName: 'Kael' }).drifted).toBe(true);
        expect(detectPovDrift(SECOND_PERSON_REPLY, 'second person', { userName: 'Kael' }).drifted).toBe(false);
        expect(detectPovDrift('Short.', 'second person', { userName: 'Kael' }).drifted).toBe(false);
    });

    it('detects drift from third person into second person', () => {
        expect(detectPovDrift(SECOND_PERSON_REPLY, 'third person', { userName: 'Kael' }).drifted).toBe(true);
        expect(detectPovDrift(THIRD_PERSON_REPLY, 'third person', { userName: 'Kael' }).drifted).toBe(false);
    });

    it('escalates the reminder after drift', () => {
        const calm = buildPovReminder('second person', { userName: 'Kael' });
        expect(calm).toContain('<POV_Lock>');
        expect(calm).not.toContain('slipped');
        const drift = detectPovDrift(THIRD_PERSON_REPLY, 'second person', { userName: 'Kael' });
        expect(buildPovReminder('second person', { userName: 'Kael', drift })).toContain('slipped into third person');
    });

    it('adds a POV check to the Thinking Cap', () => {
        const nudge = buildThinkingCapNudge({ writingCraft: { enabled: true, addons: { thinkingCap: true }, storyConfig: { pov: 'second person' } } });
        expect(nudge).toContain('second person');
    });

    it('composer places the POV lock last in the dynamic zone and reports drift', () => {
        const config = {
            modules: { writingCraft: true },
            writingCraft: { enabled: true, storyConfig: { pov: 'Second Person' }, addons: { thinkingCap: true } },
        };
        const composed = composePromptZones({
            config,
            modules: { writingCraft: writingCraftModule },
            userName: 'Kael',
            lastNarratorText: THIRD_PERSON_REPLY,
        });
        expect(composed.staticText).toContain('<Narration_POV');
        expect(composed.dynamicText).toContain('<Thinking_Cap>');
        expect(composed.dynamicText.trim().endsWith('</POV_Lock>')).toBe(true);
        expect(composed.povDrift.drifted).toBe(true);
        expect(composed.xray.breakdown.find(b => b.id === 'pov_lock').reason).toMatch(/Drift correction/);
    });

    it('composer sends nothing about POV when Writing Craft is off', () => {
        const composed = composePromptZones({
            config: { modules: { writingCraft: false }, writingCraft: { enabled: true, storyConfig: { pov: 'second person' } } },
            modules: { writingCraft: writingCraftModule },
        });
        expect(composed.staticText).not.toContain('Narration_POV');
        expect(composed.dynamicText).not.toContain('POV_Lock');
    });
});
