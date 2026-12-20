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
    buildCharacterDraftFromSource,
    buildDeterministicCharacter,
    cardToSheetFields,
    completeDraftWithAi,
    emptyDraftFields,
} from '../src/host/character-creator.js';

const CARD = {
    name: 'Mara',
    avatar: 'mara.png',
    description: [
        'Mara is a smuggler captain who runs contraband through the Shattered Reach.',
        'Species: Half-orc',
        'Age: 34',
        'Gender: Female',
        'Appearance: Tall, scarred jaw, braided black hair, long oilskin coat.',
        'Speech: Gravelly, calls everyone "kid".',
        'Goals: Pay off her ship; find her missing brother.',
    ].join('\n'),
    personality: 'Blunt, loyal to her crew, hates bureaucrats.',
};
const SPEC = { ids: ['goals', 'likes', 'fears'], template: '"goals": [], "likes": [], "fears": []', guide: 'goals = Goals; likes = Likes; fears = Fears', types: { goals: 'list', likes: 'list', fears: 'list' } };

beforeEach(() => { llmCalls.length = 0; llmReply = ''; });

describe('As-Is card import sorts the card into sheet fields', () => {
    it('routes keyed card text to its own fields locally', () => {
        const f = cardToSheetFields(CARD, { sectionIds: SPEC.ids });
        expect(f.species).toBe('Half-orc');
        expect(f.age).toBe('34');
        expect(f.gender).toBe('Female');
        expect(f.appearance).toMatch(/braided black hair/);
        expect(f.voice).toMatch(/Gravelly/);
        expect(f.personality).toMatch(/Blunt/);
        expect(f.sections.goals).toEqual(['Pay off her ship', 'find her missing brother.']);
        expect(f.bio).toMatch(/smuggler captain/);
        expect(f.bio).not.toMatch(/braided/);
    });

    it('As-Is without AI fills the sheet buckets instead of dumping the card into the bio', async () => {
        const d = await buildCharacterDraftFromSource({ sourceType: 'st_card', sourceData: CARD, mode: 'as_is', sectionSpec: SPEC });
        expect(llmCalls).toHaveLength(0);
        expect(d.species).toBe('Half-orc');
        expect(d.appearance).toMatch(/oilskin coat/);
        expect(d.voice).toMatch(/kid/);
        expect(d.sections.goals.length).toBe(2);
        expect(d.bio).not.toMatch(/Appearance:/);
        expect(d.portrait).toContain('mara.png');
    });

    it('As-Is with AI sorting uses the reply for class, abilities and gear but never renames', async () => {
        llmReply = JSON.stringify({
            name: 'Someone Else',
            className: 'Smuggler',
            bio: 'Smuggler captain of the Shattered Reach.',
            attributes: { STR: 14 },
            gear: ['Oilskin coat', 'Cutlass'],
            traits: [{ name: 'Crew Loyalty', description: 'Never abandons her crew.' }],
            abilities: [{ name: 'Hidden Hold', category: 'Utility', description: 'Stashes contraband where no one looks.' }],
            likes: ['Her ship'],
        });
        const d = await buildCharacterDraftFromSource({ sourceType: 'st_card', sourceData: CARD, mode: 'as_is', sortWithAi: true, sectionSpec: SPEC });
        expect(llmCalls).toHaveLength(1);
        const sys = llmCalls[0].messages[0].content;
        expect(sys).toMatch(/AS IS/);
        expect(sys).toMatch(/Do not change, adapt/);
        expect(llmCalls[0].messages[1].content).toMatch(/Shattered Reach/);
        expect(d.name).toBe('Mara');
        expect(d.className).toBe('Smuggler');
        expect(d.gear).toEqual(['Oilskin coat', 'Cutlass']);
        expect(d.abilities[0].name).toBe('Hidden Hold');
        expect(d.traits[0].name).toBe('Crew Loyalty');
        expect(d.attributes.STR).toBe(14);
        expect(d.sections.likes).toEqual(['Her ship']);
        expect(d.sections.goals.length).toBe(2);
        expect(d.appearance).toMatch(/oilskin/);
        expect(d.source).toBe('st_card_sorted');
    });

    it('keeps the local parse when the AI reply is unusable', async () => {
        llmReply = 'not json at all';
        const d = await buildCharacterDraftFromSource({ sourceType: 'st_card', sourceData: CARD, mode: 'as_is', sortWithAi: true, sectionSpec: SPEC });
        expect(d.species).toBe('Half-orc');
        expect(d.source).toBe('st_card_as_is');
    });

    it('sorts a persona description the same way', async () => {
        const d = await buildCharacterDraftFromSource({
            sourceType: 'st_persona',
            sourceData: { name: 'Kit', description: 'Kit is a courier.\nAppearance: Short, green jacket.\nAge: 19' },
            mode: 'as_is',
        });
        expect(d.appearance).toMatch(/green jacket/);
        expect(d.age).toBe('19');
        expect(d.fromStPersona).toBe(true);
    });
});

describe('Fill the rest of a deterministic draft', () => {
    it('lists the empty fields, a placeholder bio and undescribed entries', () => {
        const d = buildDeterministicCharacter({ name: 'Vex', archetype: 'Paladin' });
        expect(d.bioGenerated).toBe(true);
        const e = emptyDraftFields(d, SPEC);
        expect(e.fields).toEqual(expect.arrayContaining(['appearance', 'personality', 'bio', 'gender']));
        expect(e.sections).toEqual(SPEC.ids);
        expect(e.undescribed).toContain('Smite');
    });

    it('fills only the empty parts and keeps every filled field', async () => {
        const d = { ...buildDeterministicCharacter({ name: 'Vex', archetype: 'Paladin', personality: 'Stern but kind.' }), sections: { goals: ['Restore the temple'] } };
        llmReply = JSON.stringify({
            name: 'Changed', className: 'Rogue', personality: 'Changed too',
            appearance: 'Silver plate, close-cropped hair.',
            bio: 'A temple knight sworn to the old order.',
            gender: 'man',
            likes: ['Dawn prayers'], goals: ['Something else'],
            abilities: [{ name: 'Smite', description: 'Calls down radiant force.', effect: '+1d8 radiant' }, { name: 'New Thing', description: 'x' }],
        });
        const { draft: out, aiUsed } = await completeDraftWithAi(d, { mode: 'fill', sectionSpec: SPEC, worldContext: 'A ruined kingdom.' });
        expect(aiUsed).toBe(true);
        const sys = llmCalls[0].messages[0].content;
        expect(sys).toMatch(/FILLED fields are fixed/);
        expect(sys).not.toMatch(/"personality"/);
        expect(out.name).toBe('Vex');
        expect(out.className).toBe('Paladin');
        expect(out.personality).toBe('Stern but kind.');
        expect(out.appearance).toMatch(/Silver plate/);
        expect(out.bio).toMatch(/temple knight/);
        expect(out.bioGenerated).toBe(false);
        expect(out.gender).toBe('man');
        expect(out.sections.goals).toEqual(['Restore the temple']);
        expect(out.sections.likes).toEqual(['Dawn prayers']);
        expect(out.abilities.find(a => a.name === 'Smite').description).toMatch(/radiant/);
        expect(out.abilities.some(a => a.name === 'New Thing')).toBe(false);
        expect(out.gear).toEqual(d.gear);
        expect(out.attributes).toEqual(d.attributes);
    });

    it('does not call the AI when nothing is empty', async () => {
        const d = { name: 'A', bio: 'b', appearance: 'c', personality: 'd', gender: 'e', age: '1', voice: 'f', traits: [], abilities: [] };
        const r = await completeDraftWithAi(d, { mode: 'fill' });
        expect(r.aiUsed).toBe(false);
        expect(llmCalls).toHaveLength(0);
    });
});
