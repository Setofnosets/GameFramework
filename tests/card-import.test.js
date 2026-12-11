import { describe, it, expect, vi } from 'vitest';

const llmQueue = [];
const stCharacters = [];
vi.mock('../src/host/st.js', () => ({
    extension_settings: {},
    getContext: () => ({ characters: stCharacters, chat: [{}, {}] }),
    saveSettingsDebounced: () => {},
    getRequestHeaders: () => ({}),
    name1: 'Alex',
    sendLlmRequest: vi.fn(async () => llmQueue.shift() ?? ''),
    hydrateCharacterCard: vi.fn(async () => null),
    uploadLibraryPortraitFile: async () => null,
    world_names: [],
    loadWorldInfo: async () => null,
    saveWorldInfo: async () => {},
    createNewWorldInfo: async () => {},
    createWorldInfoEntry: () => ({}),
}));

vi.mock('../src/host/storage.js', () => {
    const root = {};
    return { getSettingsRoot: () => root };
});

import {
    normalizeStCard,
    splitKeyedSections,
    mapCardKey,
    buildHeuristicDraft,
    selectExampleLines,
    buildCardParseMessages,
    parseCardParseResponse,
    mergeCardDraft,
    extractCardFromPng,
    looksLikeStCard,
    cardBookToLoreEntries,
} from '../src/core/entities/card-import.js';
import { npcsModule, createNpcRecord, exportPortableNpcs, importPortableNpcs } from '../src/modules/npcs.js';
import { createLibraryCharacterRecord, libraryRecordToNpcRecord, extractIdentityFromNpc } from '../src/core/entities/character-library.js';
import {
    parseCardAsIs,
    adaptDraftToStory,
    saveDraftToLibrary,
    draftToNpcInput,
    commitNpcToChat,
    findLibraryEntryForCard,
} from '../src/host/card-importer.js';

const REDRAW = {
    spec: 'chara_card_v3',
    name: 'Redraw',
    avatar: 'Redraw.png',
    description: [
        '[{{char}} is Aurelia Selwind, a supervillain known as Redraw.',
        '',
        'Setting/World: A massive city called Neo Terra in a comic book-style world.',
        '',
        'Gender: Female',
        '',
        'Species: Metahuman + genetically modified with rabbit genes.',
        '',
        'Appearance: Redraw has long white hair and red eyes.',
        'Other attire: A torn hero costume.',
        '',
        'Abilities: Precognitive aim.',
        '',
        'Goals/Motive: Break {{user}}.',
        '',
        'Transformation into Redraw: Captured and converted by the Beast Conversion Program.]',
    ].join('\r\n'),
    personality: '',
    scenario: '',
    first_mes: '*In the sterile corridors...* "Hello, {{user}}."',
    mes_example: '<START>\n{{char}}: "Getting frustrated, darling?" *She smirks.*\n{{user}}: "No."\n\n<START>\n{{char}}: "Admit it~"\n\n<START>\n{{char}}: "Third line."\n\n<START>\n{{char}}: "Fourth line."',
    creator_notes: '<p>Bot 6/8 in my batch.</p>',
    data: {
        name: 'Redraw',
        alternate_greetings: ['*Alt greeting* {{char}} waits.'],
        tags: ['villain'],
        character_book: { entries: [{ keys: ['Clarity'], content: 'Clarity Incorporated rules Neo Terra.', comment: 'Clarity Inc' }, { keys: ['x'], content: '' }] },
    },
};

describe('card-import heuristics', () => {
    it('normalizes V2/V3 cards with data.* fallbacks', () => {
        const n = normalizeStCard({ data: { name: 'X', description: 'd', alternate_greetings: ['a'] } });
        expect(n.name).toBe('X');
        expect(n.description).toBe('d');
        expect(n.alternate_greetings).toEqual(['a']);
    });

    it('maps synonym and compound keys', () => {
        expect(mapCardKey('Gender')).toBe('gender');
        expect(mapCardKey('Goals/Motive')).toBe('agenda');
        expect(mapCardKey('Other attire')).toBe('appearance');
        expect(mapCardKey("{{char}}'s Speech")).toBe('voice');
        expect(mapCardKey('Transformation into Redraw')).toBe(null);
        expect(mapCardKey('Setting/World')).toBe(null);
    });

    it('splits Key: value, headers and W++ sections', () => {
        const { sections } = splitKeyedSections('## Appearance\nTall.\nAge: 30\nCharacter("Bob") Species("Elf" + "Half")');
        const byKey = Object.fromEntries(sections.map(s => [s.key, s]));
        expect(byKey.Appearance.text).toBe('Tall.');
        expect(byKey.Age.field).toBe('age');
        expect(byKey.Species.text).toBe('Elf, Half');
    });

    it('builds a heuristic draft from every card part', () => {
        const h = buildHeuristicDraft(REDRAW, { userName: 'Alex' });
        const f = h.fields;
        expect(f.name).toBe('Redraw');
        expect(f.aliases).toContain('Aurelia Selwind');
        expect(f.role).toBe('supervillain known as Redraw');
        expect(f.sex).toBe('Female');
        expect(f.species).toMatch(/rabbit/);
        expect(f.appearance).toMatch(/white hair/);
        expect(f.appearance).toMatch(/Other attire: A torn hero costume/);
        expect(f.agenda).toBe('Break Alex.');
        expect(f.notes).toMatch(/Abilities: Precognitive aim/);
        expect(f.notes).toMatch(/Transformation into Redraw/);
        expect(f.exampleLines).toHaveLength(3);
        expect(f.exampleLines[0]).toMatch(/frustrated/);
        expect(h.greetings).toHaveLength(2);
        expect(h.creatorNotes).toBe('Bot 6/8 in my batch.');
        expect(h.loreEntries).toHaveLength(1);
        expect(h.missing).toContain('voice');
    });

    it('selects spread-out example lines and trims long ones', () => {
        const ex = '<START>\nA: one\n<START>\nA: two\n<START>\nA: three\n<START>\nA: four\n<START>\nA: ' + 'x'.repeat(500);
        const lines = selectExampleLines(ex, 'A', 3, 50);
        expect(lines).toHaveLength(3);
        expect(lines.every(l => l.length <= 51)).toBe(true);
    });
});

describe('card-import LLM prompt and merge', () => {
    it('includes greetings/examples in the source dump and fit context', () => {
        const msgs = buildCardParseMessages({ card: REDRAW, mode: 'fit', steeringNote: 'Rival of the PC', userName: 'Alex', world: { location: 'Port Vel' }, knownNpcs: [{ name: 'Mara' }] });
        expect(msgs[0].content).toMatch(/FIT INTO STORY/);
        expect(msgs[0].content).toMatch(/Rival of the PC/);
        expect(msgs[0].content).toMatch(/storyHook/);
        expect(msgs[1].content).toMatch(/Greetings/);
        expect(msgs[1].content).toMatch(/Example dialogue/);
        expect(msgs[1].content).toMatch(/Port Vel/);
        expect(msgs[1].content).not.toMatch(/\{\{user\}\}/);
    });

    it('parses responses and never lets empty AI values erase the draft', () => {
        const h = buildHeuristicDraft(REDRAW);
        const llm = parseCardParseResponse('```json\n{"name":"Aurelia","voice":"Mocking, purring.","appearance":"","aliases":["Redraw"],"storyHook":"Hunts the PC."}\n```');
        expect(llm.ok).toBe(true);
        const d = mergeCardDraft(h, llm);
        expect(d.name).toBe('Redraw');
        expect(d.voice).toBe('Mocking, purring.');
        expect(d.appearance).toMatch(/white hair/);
        expect(d.storyHook).toBe('Hunts the PC.');
        expect(d.notes.startsWith('Story hook: Hunts the PC.')).toBe(true);
    });

    it('reports unparseable responses', () => {
        expect(parseCardParseResponse('nope').ok).toBe(false);
    });
});

describe('card files', () => {
    function pngWithText(keyword, text) {
        const sig = [137, 80, 78, 71, 13, 10, 26, 10];
        const chunk = (type, data) => {
            const len = data.length;
            return [len >>> 24, (len >>> 16) & 255, (len >>> 8) & 255, len & 255, ...Buffer.from(type, 'latin1'), ...data, 0, 0, 0, 0];
        };
        const payload = [...Buffer.from(keyword, 'latin1'), 0, ...Buffer.from(text, 'latin1')];
        return new Uint8Array([...sig, ...chunk('IHDR', new Array(13).fill(0)), ...chunk('tEXt', payload), ...chunk('IEND', [])]);
    }

    it('extracts chara / ccv3 JSON from PNG tEXt chunks (ccv3 preferred, UTF-8 safe)', () => {
        const v2 = Buffer.from(JSON.stringify({ name: 'Old' }), 'utf-8').toString('base64');
        expect(extractCardFromPng(pngWithText('chara', v2)).name).toBe('Old');
        const v3 = Buffer.from(JSON.stringify({ spec: 'chara_card_v3', data: { name: 'Vaiva Petrauskaitė' } }), 'utf-8').toString('base64');
        const both = pngWithText('ccv3', v3);
        expect(extractCardFromPng(both).data.name).toBe('Vaiva Petrauskaitė');
        expect(extractCardFromPng(new Uint8Array([1, 2, 3]))).toBe(null);
    });

    it('detects ST cards vs other JSON', () => {
        expect(looksLikeStCard(REDRAW)).toBe(true);
        expect(looksLikeStCard({ format: 'gameframework-npcs-v1', npcs: [] })).toBe(false);
    });

    it('drops empty character_book entries', () => {
        expect(cardBookToLoreEntries(REDRAW.data.character_book)).toEqual([
            expect.objectContaining({ title: 'Clarity Inc', keys: ['Clarity'] }),
        ]);
    });
});

describe('NPC record extensions', () => {
    it('keeps species, notes, example lines and source through export/import', () => {
        const rec = createNpcRecord({ name: 'Redraw', species: 'Metahuman', notes: 'n', exampleLines: ['"Hi"'], sourceCard: { avatar: 'Redraw.png', mode: 'fit' } });
        const json = exportPortableNpcs({ redraw: rec });
        const back = importPortableNpcs(json, { mode: 'replace' });
        const r = Object.values(back.records)[0];
        expect(r.species).toBe('Metahuman');
        expect(r.exampleLines).toEqual(['"Hi"']);
        expect(r.sourceCard).toMatchObject({ avatar: 'Redraw.png', mode: 'fit' });
    });

    it('injects example lines only while the NPC is on screen', () => {
        const state = { records: { r: createNpcRecord({ name: 'Redraw', role: 'villain', exampleLines: ['"Darling~"'] }) } };
        const off = npcsModule.projectForPrompt(state, { recentText: 'Redraw appears', presentNames: [] });
        expect(off.fullText).not.toMatch(/Example lines/);
        const on = npcsModule.projectForPrompt(state, { recentText: '', presentNames: ['Redraw'] });
        expect(on.fullText).toMatch(/Example lines:\n- "Darling~"/);
    });

    it('round-trips new fields between Library and NPC records', () => {
        const lib = createLibraryCharacterRecord({ name: 'R', species: 'S', notes: 'N', exampleLines: ['a'], sourceCard: { avatar: 'R.png', name: 'R' }, sourceText: 'raw' });
        expect(lib.sourceText).toBe('raw');
        const npc = libraryRecordToNpcRecord(lib);
        expect(npc).toMatchObject({ species: 'S', notes: 'N', exampleLines: ['a'] });
        expect(npc.sourceCard.libraryId).toBe(lib.id);
        expect(extractIdentityFromNpc(npc)).toMatchObject({ notes: 'N', exampleLines: ['a'] });
    });
});

describe('card-importer host flow', () => {
    function fakeRuntime() {
        let npcs = npcsModule.empty();
        return {
            getConfig: () => ({ workers: { overrides: { cardParser: 'cheap' } } }),
            store: {
                getState: (m) => (m === 'npcs' ? npcs : m === 'world' ? { location: 'Port Vel' } : {}),
                recordUserEdit: (_module, { delta }) => {
                    npcs = npcsModule.apply(npcs, delta, { source: 'user', seq: 1 }).state;
                    return { id: 'e' };
                },
            },
        };
    }

    it('parses as-is with AI, saves to Library, and adds to the chat', async () => {
        const st = await import('../src/host/st.js');
        llmQueue.push('{"voice":"Teasing and cruel.","age":"26"}');
        const rt = fakeRuntime();
        const res = await parseCardAsIs(rt, REDRAW, { useAi: true });
        expect(res.aiUsed).toBe(true);
        expect(st.sendLlmRequest).toHaveBeenLastCalledWith(expect.objectContaining({ profileId: 'cheap' }));
        expect(res.draft.voice).toBe('Teasing and cruel.');

        const lib = await saveDraftToLibrary(REDRAW, res.draft);
        expect(lib.portrait).toBe('/characters/Redraw.png');
        expect(lib.sourceText).toMatch(/## mes_example/);
        expect(findLibraryEntryForCard(REDRAW).id).toBe(lib.id);

        const out = commitNpcToChat(rt, draftToNpcInput(res.draft, lib, 'as_is'));
        expect(out.conflict).toBe(false);
        const rec = rt.store.getState('npcs').records[out.key];
        expect(rec).toMatchObject({ name: 'Redraw', age: '26', voice: 'Teasing and cruel.' });
        expect(rec.sourceCard).toMatchObject({ avatar: 'Redraw.png', mode: 'as_is', libraryId: lib.id });

        // Re-import conflicts until overwrite is confirmed; history and campaign state survive.
        const again = commitNpcToChat(rt, draftToNpcInput({ ...res.draft, voice: 'New' }, lib));
        expect(again.conflict).toBe(true);
        rt.store.getState('npcs').records[out.key].readOnPc = 'Distrusts the PC';
        const ow = commitNpcToChat(rt, draftToNpcInput({ ...res.draft, voice: 'New' }, lib), { overwrite: true });
        expect(ow.overwritten).toBe(true);
        const after = rt.store.getState('npcs').records[out.key];
        expect(after.voice).toBe('New');
        expect(after.readOnPc).toBe('Distrusts the PC');
    });

    it('falls back to the local parse when the AI response is unusable', async () => {
        llmQueue.push('garbage');
        const res = await parseCardAsIs(fakeRuntime(), REDRAW, { useAi: true });
        expect(res.aiUsed).toBe(false);
        expect(res.aiError).toBeTruthy();
        expect(res.draft.sex).toBe('Female');
    });

    it('adapts a Library draft to the story without touching the base', async () => {
        llmQueue.push('{"whereToFind":"Port Vel docks","storyHook":"Arrived chasing a bounty."}');
        const base = buildHeuristicDraft(REDRAW).fields;
        const fit = await adaptDraftToStory(fakeRuntime(), { rawCard: REDRAW, baseDraft: base, steeringNote: 'bounty hunter' });
        expect(fit.draft.whereToFind).toBe('Port Vel docks');
        expect(fit.storyHook).toBe('Arrived chasing a bounty.');
        expect(base.whereToFind).toBe('');
    });
});

describe('file cards without an ST avatar', () => {
    it('treats avatar "none" as missing and matches earlier file imports by content fingerprint', async () => {
        const a = { name: 'Claire', avatar: 'none', description: 'Gender: Female' };
        const b = { name: 'Vaiva', avatar: 'none', description: 'Gender: Female' };
        const a2 = { name: 'Claire', avatar: 'none', description: 'Claire is Claire Lachesis, a superhero.' };
        expect(normalizeStCard(a).avatar).toBe('');
        const libA = await saveDraftToLibrary(a, buildHeuristicDraft(a).fields);
        expect(libA.sourceCard).toEqual({ avatar: '', name: 'Claire', fingerprint: normalizeStCard(a).fingerprint });
        // Same name, different card (another form): must not collide.
        expect(findLibraryEntryForCard(a2)).toBe(null);
        expect(buildHeuristicDraft(a2).fields.name).toBe('Claire Lachesis');
        expect(buildHeuristicDraft(a2).fields.aliases).toContain('Claire');
        expect(libA.portrait).toBe('');
        expect(findLibraryEntryForCard(b)).toBe(null);
        expect(findLibraryEntryForCard(a).id).toBe(libA.id);
        const again = await saveDraftToLibrary(a, { ...buildHeuristicDraft(a).fields, role: 'COO' });
        expect(again.id).toBe(libA.id);
    });
});
