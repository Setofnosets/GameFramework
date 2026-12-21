import { describe, it, expect, vi, beforeEach } from 'vitest';

const llmCalls = [];
let llmReply = '';

vi.mock('../src/host/st.js', () => ({
    getContext: () => ({ chat: [], characters: [] }),
    sendLlmRequest: vi.fn(async (args) => { llmCalls.push(args); return llmReply; }),
    activateSillyTavernPersona: vi.fn(),
    hydrateCharacterCard: vi.fn(),
}));
vi.mock('../src/host/storage.js', () => ({ uploadGzipArchive: vi.fn() }));
vi.mock('../src/host/character-library.js', () => ({ saveCharacterToLibrary: vi.fn(), listLibraryCharacters: () => [], getFormGroupFor: () => null }));

import {
    buildCharacterDraftFromSource, commitCharacterDraftToRuntime, completeDraftWithAi, emptyDraftFields, generateCharacterWithAi,
} from '../src/host/character-creator.js';
import {
    characterTrackerId, characterTrackerSpec, inferCharacterTrackers, normalizeCharacterTrackers, readTrackersFromReply,
    trackerValueFromText, trackerValueToText,
} from '../src/modules/character-trackers.js';
import { customTrackersModule, resolveAllTrackers } from '../src/modules/custom-trackers.js';
import { createLibraryCharacterRecord, libraryRecordToSheetUnit, extractCharacterFromSheetUnit } from '../src/core/entities/character-library.js';

const SPEC = { existing: [] };
const HUNGER = { name: 'Blood Hunger', scope: 'permanent', goal: 'Feed', fields: [{ id: 'hunger', label: 'Hunger', type: 'meter', max: 10, value: 3, display: 'orbs', color: 'red' }] };

/** Real customTrackers state behind a minimal runtime. */
function makeRuntime({ on = true, schemas = [] } = {}) {
    const cfg = { modules: { customTrackers: on }, customTrackers: { schemas } };
    let ct = customTrackersModule.empty();
    const edits = [];
    return {
        edits,
        cfg,
        getConfig: () => cfg,
        active: () => resolveAllTrackers(ct, cfg).filter(t => t.status !== 'archived'),
        ct: () => ct,
        edit: (delta) => { ct = customTrackersModule.apply(ct, delta, { config: cfg, source: 'user' }).state; },
        store: {
            getState: (m) => (m === 'customTrackers' ? ct : {}),
            recordUserEdit: (m, e) => {
                edits.push([m, e]);
                if (m === 'customTrackers') ct = customTrackersModule.apply(ct, JSON.parse(JSON.stringify(e.delta)), { config: cfg, source: 'user' }).state;
            },
        },
    };
}

beforeEach(() => { llmCalls.length = 0; llmReply = ''; });

describe('proposing character trackers', () => {
    it('AI generation asks for trackers only when they are wanted, and reads start values', async () => {
        llmReply = JSON.stringify({ name: 'Vlad', className: 'Knight', trackers: [HUNGER, { name: 'HP', fields: [{ label: 'HP', type: 'meter' }] }] });
        const off = await generateCharacterWithAi({ name: 'Vlad' });
        expect(off.trackers).toBeUndefined();
        expect(llmCalls[0].messages[0].content).not.toMatch(/"trackers"/);

        const pc = await generateCharacterWithAi({ name: 'Vlad', trackerSpec: SPEC });
        expect(llmCalls[1].messages[0].content).toMatch(/"trackers"/);
        expect(pc.trackers).toHaveLength(1);
        expect(pc.trackers[0]).toMatchObject({ name: 'Blood Hunger', values: { hunger: 3 }, fields: [{ id: 'hunger', max: 10, display: 'orbs' }] });
    });

    it('an empty AI list means none apply; a missing list falls back to the text match', async () => {
        llmReply = JSON.stringify({ trackers: [] });
        expect((await generateCharacterWithAi({ concept: 'A vampire duelist', trackerSpec: SPEC })).trackers).toEqual([]);
        llmReply = JSON.stringify({ className: 'Duelist' });
        expect((await generateCharacterWithAi({ concept: 'A vampire duelist', trackerSpec: SPEC })).trackers.map(t => t.name)).toEqual(['Blood Hunger']);
    });

    it('matches plain words offline and leaves ordinary characters alone', async () => {
        const names = (bio) => inferCharacterTrackers({ bio }, SPEC).map(t => t.name);
        expect(names('She was cursed by a hag.')).toEqual(['Curse']);
        expect(names('He is a werewolf hiding in town.')).toEqual(['The Beast']);
        expect(names('A monk who channels ki.')).toEqual(['Ki']);
        expect(names('A baker who cursed at the weather and loves the kitchen.')).toEqual([]);
        const d = await buildCharacterDraftFromSource({ sourceData: { name: 'Bo', bio: 'A baker.' }, trackerSpec: SPEC });
        expect(d.trackers).toBeUndefined();
        expect(emptyDraftFields(d, null, SPEC).trackers).toBe(true);
        expect(emptyDraftFields(d).trackers).toBe(false);
        expect(emptyDraftFields({ ...d, trackers: [] }, null, SPEC).trackers).toBe(false);
    });

    it('As-Is sorting and Fit into Story read trackers too', async () => {
        llmReply = JSON.stringify({ className: 'Knight', trackers: [HUNGER] });
        const card = { name: 'Vlad', description: 'Vlad is a knight.' };
        for (const opts of [{ mode: 'as_is', sortWithAi: true }, { mode: 'fit_story' }]) {
            const d = await buildCharacterDraftFromSource({ sourceType: 'st_card', sourceData: card, trackerSpec: SPEC, ...opts });
            expect(d.trackers.map(t => t.name)).toEqual(['Blood Hunger']);
        }
    });

    it('Fill the rest asks for trackers when nothing else is empty', async () => {
        llmReply = JSON.stringify({ trackers: [HUNGER] });
        const full = { name: 'V', gender: 'x', age: '1', appearance: 'x', personality: 'x', voice: 'x', bio: 'x', traits: [], abilities: [] };
        expect((await completeDraftWithAi(full)).aiUsed).toBe(false);
        const r = await completeDraftWithAi(full, { trackerSpec: SPEC });
        expect(r.draft.trackers).toHaveLength(1);
        expect(r.draft.bio).toBe('x');
        const shape = llmCalls[0].messages[0].content.split('Return ONLY valid JSON: ')[1];
        expect(shape).toMatch(/^\{ "trackers"/);
    });

    it('fills in a campaign tracker that already covers it instead of making a second one', () => {
        const spec = { existing: [{ id: 'sanity', name: 'Sanity', kind: 'fields', scope: 'permanent', fields: [{ id: 'level', label: 'Level', type: 'meter', min: 0, max: 100 }] }] };
        const r = readTrackersFromReply({ trackers: [{ id: 'sanity', values: { level: 400, bogus: 1 } }] }, spec);
        expect(r).toMatchObject([{ existingId: 'sanity', values: { level: 100 } }]);
        expect(readTrackersFromReply({ trackers: [{ name: 'sanity', fields: [{ id: 'other', value: 1 }] }] }, spec)).toEqual([]);
    });

    it('keeps names and fields in any script apart', () => {
        const [t] = normalizeCharacterTrackers([{ name: '渇き', fields: [{ label: '血', type: 'number', value: 2 }, { label: '力', type: 'number', value: 5 }] }]);
        expect(t.values).toEqual({ 血: 2, 力: 5 });
        expect(characterTrackerId('Vlad', '渇き')).not.toBe(characterTrackerId('Vlad', '呪い'));
    });

    it('round-trips editable values', () => {
        const f = { id: 'c', type: 'checklist' };
        const v = [{ label: 'Find seal', done: true }, { label: 'Break it', done: false }];
        expect(trackerValueFromText(f, trackerValueToText(f, v))).toEqual(v);
        expect(trackerValueFromText({ type: 'meter', min: 0, max: 5 }, '9')).toBe(5);
    });
});

describe('seeding trackers when the draft is applied', () => {
    const draft = (name, trackers) => ({ name, cantrips: [], spellSlots: {}, trackers: normalizeCharacterTrackers(trackers) });

    it('adds them with start values, owned by the character', async () => {
        const rt = makeRuntime();
        await commitCharacterDraftToRuntime(rt, draft('Vlad', [HUNGER]));
        const [t] = rt.active();
        expect(t).toMatchObject({ name: 'Blood Hunger', owner: 'Vlad', ownerRole: 'pc', origin: 'manual' });
        expect(rt.ct().values[t.id]).toEqual({ hunger: 3 });
        expect(customTrackersModule.projectForPrompt(rt.ct(), { config: rt.cfg }).fullText).toMatch(/\[Blood Hunger \(Vlad\)\]: Hunger: 3\/10/);
    });

    it('does nothing when the module or the option is off, or there are no trackers', async () => {
        for (const [rt, d, opts] of [
            [makeRuntime({ on: false }), draft('Vlad', [HUNGER]), {}],
            [makeRuntime(), draft('Vlad', [HUNGER]), { seedTrackers: false }],
            [makeRuntime(), draft('Bo', []), {}],
        ]) {
            await commitCharacterDraftToRuntime(rt, d, opts);
            expect(rt.edits.some(([m]) => m === 'customTrackers')).toBe(false);
        }
    });

    it('a new PC archives the old PC trackers but not locked, party or campaign ones, and coming back revives them', async () => {
        const rt = makeRuntime({ schemas: [{ id: 'doom', name: 'Doom', kind: 'text' }] });
        await commitCharacterDraftToRuntime(rt, draft('Mira', [HUNGER]), { target: 'party' });
        await commitCharacterDraftToRuntime(rt, draft('Vlad', [HUNGER, { ...HUNGER, name: 'Oath' }]));
        rt.edit({ toggleLock: characterTrackerId('Vlad', 'Oath') });
        expect(rt.active()).toHaveLength(4);
        await commitCharacterDraftToRuntime(rt, draft('Bo', []));
        expect(rt.active().map(t => t.id).sort()).toEqual(['char_mira_blood_hunger', 'char_vlad_oath', 'doom']);
        await commitCharacterDraftToRuntime(rt, draft('Vlad', [{ ...HUNGER, fields: [{ ...HUNGER.fields[0], value: 7 }] }]));
        expect(rt.active().map(t => t.id)).toContain('char_vlad_blood_hunger');
        expect(rt.ct().values.char_vlad_blood_hunger).toEqual({ hunger: 7 });
    });

    it('sets start values on an existing campaign tracker', async () => {
        const rt = makeRuntime({ schemas: [{ id: 'sanity', name: 'Sanity', fields: [{ id: 'level', label: 'Level', type: 'meter', max: 100 }] }] });
        const trackers = readTrackersFromReply({ trackers: [{ id: 'sanity', values: { level: 40 } }] }, characterTrackerSpec(rt.ct(), rt.cfg));
        await commitCharacterDraftToRuntime(rt, { name: 'Bo', cantrips: [], spellSlots: {}, trackers });
        expect(rt.active()).toHaveLength(1);
        expect(rt.ct().values.sanity).toEqual({ level: 40 });
    });

    it('trackers are saved with a library character and come back in the draft', async () => {
        const rec = extractCharacterFromSheetUnit(draft('Vlad', [HUNGER]));
        const again = createLibraryCharacterRecord(JSON.parse(JSON.stringify(rec)));
        expect(libraryRecordToSheetUnit(again).trackers[0].values).toEqual({ hunger: 3 });
        llmReply = JSON.stringify({ trackers: [] });
        const d = await buildCharacterDraftFromSource({ sourceType: 'library', sourceData: again, mode: 'fit_story', trackerSpec: SPEC });
        expect(d.trackers.map(t => t.name)).toEqual(['Blood Hunger']);
        expect(createLibraryCharacterRecord({ name: 'Bo' })).not.toHaveProperty('trackers');
    });
});
