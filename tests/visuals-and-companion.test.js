import { describe, it, expect } from 'vitest';
import {
    timeLightingCue,
    composePortraitPrompt,
    composeScenePrompt,
    shouldAutoGenerateVisual,
} from '../src/core/visuals/image-prompt.js';
import { buildCompanionMessages, parseCompanionResponse } from '../src/modules/companion-protocol.js';

describe('Outfit-Aware Visuals & Fingerprint Deduplication', () => {
    it('composes outfit-aware portrait and scene prompts with time lighting cues', () => {
        expect(timeLightingCue('Day 1, 07:30 AM')).toContain('morning');
        expect(timeLightingCue('Day 1, 11:00 PM')).toContain('nighttime');

        const p1 = composePortraitPrompt({
            npc: { name: 'Seraphina', imageTags: '1girl, pink_hair, amber_eyes' },
            castEntry: { name: 'Seraphina', outfit: 'black sundress', mood: 'warm smile' },
            world: { location: 'Glade Courtyard', weather: 'clear', time: 'Day 1, 08:00 AM' },
        });
        expect(p1.prompt).toContain('pink_hair');
        expect(p1.prompt).toContain('wearing black sundress');
        expect(p1.prompt).toContain('Glade Courtyard');

        const s1 = composeScenePrompt({
            world: { location: 'Glade Courtyard', time: 'Day 1, 08:00 AM', cast: { s: { name: 'Seraphina', presence: 'present', outfit: 'black sundress' } } },
        });
        expect(s1.prompt).toContain('Seraphina (black sundress)');

        // Deduplicates identical fingerprints
        expect(shouldAutoGenerateVisual({ triggerMode: 'on_change', lastFingerprint: p1.fingerprint, nextFingerprint: p1.fingerprint })).toBe(false);
        expect(shouldAutoGenerateVisual({ triggerMode: 'on_change', lastFingerprint: 'old', nextFingerprint: p1.fingerprint })).toBe(true);
    });
});

describe('Adventure Companion Protocol', () => {
    it('builds OOC state-aware messages and parses JSON actions or prose fallback', () => {
        const msgs = buildCompanionMessages({ question: 'Give me 50 gold', state: { economy: { currency: { gold: 10 } } } });
        expect(msgs.length).toBe(3);

        const parsed = parseCompanionResponse('{"reply": "Sure, click below to add 50 gold.", "actions": [{"type": "adjustCurrency", "label": "+50 Gold", "payload": {"gold": 50}}]}');
        expect(parsed.actions.length).toBe(1);
        expect(parsed.actions[0].label).toBe('+50 Gold');

        const fallback = parseCompanionResponse('Plain text OOC advice without JSON.');
        expect(fallback.reply).toContain('Plain text OOC advice');
        expect(fallback.actions).toEqual([]);
    });
});
