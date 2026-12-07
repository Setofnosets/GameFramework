import { describe, it, expect } from 'vitest';
import { worldModule } from '../src/modules/world.js';
import { notebookModule, verifyClueInProse } from '../src/modules/notebook.js';
import { bondsModule } from '../src/modules/bonds.js';
import { npcsModule, selectRelevantNpcs } from '../src/modules/npcs.js';
import { customTrackersModule } from '../src/modules/custom-trackers.js';
import { writingCraftModule, scanChatSlop } from '../src/modules/writing-craft.js';

describe('World State Module', () => {
    it('tracks outfits, cast presence, stale eviction, and character merging', () => {
        let st = worldModule.empty();
        st = worldModule.apply(st, {
            time: 'Day 1, 09:00 AM',
            location: 'Old Tavern',
            pc: { outfit: 'Leather coat', carrying: ['Lantern'] },
            scene: { here: ['+Elena Vance'] },
            cast: [{ name: 'Elena Vance', outfit: 'Blue cloak', mood: 'Cautious' }],
        }, { seq: 1 }).state;

        expect(st.pc.outfit).toBe('Leather coat');
        expect(st.cast.elena_vance.outfit).toBe('Blue cloak');

        // Stale eviction after 8 turns unmentioned
        st = worldModule.apply(st, { weather: 'Rainy' }, { seq: 10, config: { world: { staleAfterTurns: 8 } } }).state;
        expect(st.cast.elena_vance.presence).toBe('offscreen');

        // Merge duplicate newcomer
        st = worldModule.apply(st, { scene: { here: ['Elena'] } }, { seq: 11 }).state;
        // 'Elena' resolves to elena_vance via whoIs!
        expect(Object.keys(st.cast).length).toBe(1);
        expect(st.cast.elena_vance.presence).toBe('present');
    });
});

describe("Author's Notebook Module", () => {
    it('verifies clues against actual story prose', () => {
        expect(verifyClueInProse('silver dagger hidden under floorboards', 'She pried up the loose floorboards and saw a glint of a silver dagger.')).toBe(true);
        expect(verifyClueInProse('poisoned goblet in the cellar', 'They talked quietly about the weather.')).toBe(false);

        let st = notebookModule.empty();
        st = notebookModule.apply(st, { addTruths: [{ truth: 'The mayor is a vampire', when: 'blood moon' }] }, { seq: 1 }).state;
        st = notebookModule.apply(st, { addClues: [{ truthId: 'T1', text: 'no reflection in mirror' }] }, { seq: 2, prose: 'He passed the mirror and cast no reflection.' }).state;
        expect(st.truths[0].clues[0].found).toBe(true);
    });
});

describe('Bonds Module', () => {
    it('clamps deltas and enforces unsent-NPC hallucination guard', () => {
        let st = bondsModule.empty();
        st = bondsModule.apply(st, {
            updates: [
                { name: 'Elena', changes: { affection: { delta: 50 }, mood: 'Warm' } },
                { name: 'Marcus', changes: { affection: { delta: 5 } } },
            ],
        }, { seq: 1, config: { bonds: { maxDeltaPerTurn: 15 } } }).state;

        // Default affection 20 + clamped +15 = 35
        expect(st.characters.elena.values.affection).toBe(35);

        // Unsent-NPC guard: only 'elena' was sent this turn, so 'marcus' write is skipped
        const res = bondsModule.apply(st, {
            updates: [{ name: 'Marcus', changes: { affection: { delta: 10 } } }],
        }, { seq: 2, sentBondKeys: ['elena'] });
        expect(res.state.characters.marcus.values.affection).toBe(25);
        expect(res.notes.some(n => n.includes('Skipped unsent NPC'))).toBe(true);
    });
});

describe('Unified 16-Field NPC Registry', () => {
    it('enforces canonLock immutability, withholds imageTags from prose, supports undo & TF-IDF', () => {
        let st = npcsModule.empty();
        st = npcsModule.apply(st, {
            create: [{
                name: 'Lyra Thorne',
                role: 'Alchemist',
                whereToFind: 'Market Quarter apothecary',
                appearance: 'Tall with ink-stained fingers',
                imageTags: '1girl, green_eyes, braided_hair',
                secrets: ['Smuggles moon-salt'],
                canonLock: ['Lost her left ring finger as a child'],
            }],
        }, { seq: 1 }).state;

        // Refuse clerk update to canonLock
        const refused = npcsModule.apply(st, {
            update: [{ name: 'Lyra', field: 'canonLock', op: '~', value: ['Has all fingers'] }],
        }, { seq: 2, source: 'clerk' });
        expect(refused.notes.some(n => n.includes('Refused non-updatable'))).toBe(true);
        expect(refused.state.records.lyra_thorne.canonLock).toEqual(['Lost her left ring finger as a child']);

        // Allowed update to role + undo
        st = npcsModule.apply(st, {
            update: [{ name: 'Lyra', field: 'role', op: '~', value: 'Master Alchemist' }],
        }, { seq: 3, source: 'clerk' }).state;
        expect(st.records.lyra_thorne.role).toBe('Master Alchemist');
        const hid = st.records.lyra_thorne.history[0].id;
        st = npcsModule.apply(st, { undo: { key: 'lyra_thorne', historyId: hid } }, { seq: 4 }).state;
        expect(st.records.lyra_thorne.role).toBe('Alchemist');

        // imageTags must never appear in story prose projection
        const proj = npcsModule.projectForPrompt(st, { recentText: 'Lyra at the apothecary', presentNames: ['Lyra Thorne'] });
        expect(proj.fullText).toContain('Lyra Thorne');
        expect(proj.fullText).not.toContain('green_eyes');

        const picked = selectRelevantNpcs(st.records, 'apothecary Lyra', [], 2);
        expect(picked[0].key).toBe('lyra_thorne');
    });
});

describe('Custom Trackers & Writing Craft', () => {
    it('updates custom trackers and scans chat slop', () => {
        const cfg = { customTrackers: { schemas: [{ id: 'sanity', name: 'Sanity', kind: 'fields', fields: [{ id: 'val', label: 'Level', type: 'meter', min: 0, max: 100 }] }] } };
        let st = customTrackersModule.empty();
        st = customTrackersModule.apply(st, { trackers: { sanity: { val: 120 } } }, { config: cfg }).state;
        expect(st.values.sanity.val).toBe(100);

        const staticText = writingCraftModule.projectStatic({
            enabled: true,
            storyConfig: { pov: 'third person', tone: 'noir' },
            styleId: 'cinematic',
            banListMode: 'short',
            addons: { strictUserAgency: true },
        });
        expect(staticText).toContain('<Story_Config>');
        expect(staticText).toContain('<Banned_Phrases>');

        const slop = scanChatSlop([
            { is_user: false, mes: 'A shiver ran down her spine as she looked away.' },
            { is_user: false, mes: 'Once again a shiver ran down her spine in the dark.' },
        ]);
        expect(slop.length).toBeGreaterThan(0);
    });
});
