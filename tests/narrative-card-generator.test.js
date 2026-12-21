import { describe, it, expect, vi, beforeEach } from 'vitest';

const llmCalls = [];
let llmReply = '';

vi.mock('../src/host/st.js', () => ({
    getContext: () => ({ chat: [], characters: [] }),
    sendLlmRequest: vi.fn(async (args) => { llmCalls.push(args); if (llmReply instanceof Error) throw llmReply; return llmReply; }),
    activateSillyTavernPersona: vi.fn(),
    hydrateCharacterCard: vi.fn(async (avatar) => (avatar === 'mara.png' ? CARD : null)),
}));
vi.mock('../src/host/character-library.js', () => ({ saveCharacterToLibrary: vi.fn(), listLibraryCharacters: () => [], getFormGroupFor: () => null }));

import { generateNarrativeCard, applyNarrativeFields, sourceToNarrativeFields, readCardFile } from '../src/host/narrative-card-generator.js';
import { createDefaultConfig } from '../src/core/config/blueprints.js';
import { projectPlayerCard } from '../src/modules/player-card.js';

const CARD = {
    name: 'Mara',
    avatar: 'mara.png',
    description: [
        '{{char}} is a smuggler captain who once betrayed {{user}}.',
        'Species: Half-orc',
        'Age: 34',
        'Gender: Female',
        'Appearance: Scarred jaw, long oilskin coat.',
        'Speech: Gravelly.',
        'Goals: Pay off her ship; find her missing brother.',
    ].join('\n'),
    personality: 'Blunt, loyal to her crew.',
};
const config = () => {
    const cfg = createDefaultConfig('lite_rp');
    cfg.modules.rpgSheet = false;
    return cfg;
};
const prompt = (i = 0) => llmCalls[i].messages.map(m => m.content).join('\n');

beforeEach(() => { llmCalls.length = 0; llmReply = ''; });

describe('narrative card from a character, without AI', () => {
    it('copies a SillyTavern card into the card fields for free', async () => {
        const res = await generateNarrativeCard({ unit: { name: 'Hero' }, config: config(), source: { type: 'st_card', data: CARD }, useAi: false });
        expect(llmCalls).toHaveLength(0);
        expect(res).toMatchObject({ ok: true, aiUsed: false, error: null });
        expect(res.fields).toMatchObject({ name: 'Mara', species: 'Half-orc', gender: 'Female' });
        expect(res.fields.appearance).toMatch(/oilskin coat[\s\S]*Age: 34/);
        expect(res.fields.personality).toMatch(/Speech: Gravelly/);
        expect(res.fields.sections.goals).toHaveLength(2);
        expect(res.fields.bio).toContain('betrayed someone');
    });

    it('loads a lazy card in full first, and reports one that cannot be loaded', async () => {
        const lazy = (avatar) => ({ type: 'st_card', data: { name: 'Mara', avatar, shallow: true } });
        const ok = await generateNarrativeCard({ config: config(), source: lazy('mara.png'), useAi: false });
        expect(ok.fields.species).toBe('Half-orc');
        const bad = await generateNarrativeCard({ config: config(), source: lazy('gone.png'), useAi: false });
        expect(bad.ok).toBe(false);
        expect(bad.error).toMatch(/Could not load/);
    });

    it('reads Library characters with their own sections and meters', () => {
        const f = sourceToNarrativeFields({
            type: 'library',
            data: { name: 'Iven', role: 'Physician', background: 'Fled the court.', sections: { cs_rivals: ['Doctor Sel'] }, customSections: [{ id: 'cs_rivals', label: 'Rivals', type: 'list' }], customPools: { stress: { label: 'Stress', cur: 1, max: 6 } } },
        });
        expect(f.bio).toBe('Role: Physician\nFled the court.');
        const unit = applyNarrativeFields({ name: 'Hero' }, f, { config: config() });
        expect(unit.sections.cs_rivals).toEqual(['Doctor Sel']);
        expect(unit.customSections.map(s => s.id)).toEqual(['cs_rivals']);
        expect(unit.customPools.stress.max).toBe(6);
    });

    it('reads a .json card file and rejects anything else', async () => {
        const file = (obj) => ({ name: 'x.json', type: 'application/json', text: async () => JSON.stringify(obj) });
        expect((await readCardFile(file(CARD))).name).toBe('Mara');
        await expect(readCardFile(file({ foo: 1 }))).rejects.toThrow(/Not a character card/);
    });
});

describe('narrative card written by AI', () => {
    it('writes a card from notes and the story, and the narrator then receives it', async () => {
        llmReply = JSON.stringify({ name: 'Iven', gender: 'man', appearance: 'Gaunt, ink-stained hands.', personality: 'Dry, careful.', bio: 'A physician in hiding.', species: 'Human', goals: ['Clear his name'], unknown: 'x' });
        const res = await generateNarrativeCard({ unit: { name: 'Hero' }, config: config(), concept: 'disgraced physician', storyContext: 'A plague city.' });
        expect(res).toMatchObject({ ok: true, aiUsed: true });
        expect(prompt()).toContain('disgraced physician');
        expect(prompt()).toContain('A plague city.');
        const pc = applyNarrativeFields({ name: 'Hero' }, res.fields, { config: config() });
        expect(pc.unknown).toBeUndefined();
        const text = projectPlayerCard({ pc }, { config: config() }).fullText;
        expect(text).toContain('Iven');
        expect(text).toContain('Clear his name');
    });

    it('keeps following the persona name when the AI only repeats it', async () => {
        llmReply = JSON.stringify({ name: 'Dana', bio: 'A courier.' });
        const res = await generateNarrativeCard({ unit: { name: 'Hero' }, config: config(), userName: 'Dana' });
        expect(prompt()).toContain('Character name: Dana');
        expect(applyNarrativeFields({ name: 'Hero' }, res.fields).name).toBe('Hero');
    });

    it('sends the story only when the character should fit into it', async () => {
        llmReply = JSON.stringify({ bio: 'x' });
        const base = { config: config(), source: { type: 'st_card', data: CARD }, storyContext: 'A plague city.' };
        await generateNarrativeCard(base);
        await generateNarrativeCard({ ...base, fitStory: true });
        expect(prompt(0)).not.toContain('A plague city.');
        expect(prompt(0)).toContain('Do not adapt it');
        expect(prompt(1)).toContain('A plague city.');
        expect(prompt(1)).toContain('smuggler captain');
    });

    it('never asks for, or overwrites, what is already filled in', async () => {
        const unit = { name: 'Rook', bio: 'Mine.', sections: { goals: ['Mine too'] } };
        llmReply = JSON.stringify({ name: 'X', bio: 'AI bio', goals: ['AI goal'], personality: 'Wry.' });
        const res = await generateNarrativeCard({ unit, config: config() });
        const shape = prompt().match(/Return ONLY valid JSON: (.*)/)[1];
        expect(shape).not.toMatch(/"name"|"bio"|"goals"/);
        const next = applyNarrativeFields(unit, res.fields);
        expect(next).toMatchObject({ name: 'Rook', bio: 'Mine.', personality: 'Wry.' });
        expect(next.sections.goals).toEqual(['Mine too']);
    });

    it('does not spend a request when nothing is empty', async () => {
        const cfg = config();
        const { resolveSectionLayout } = await import('../src/core/entities/card-sections.js');
        const sections = Object.fromEntries(resolveSectionLayout(cfg).map(e => [e.id, ['x']]));
        const unit = { name: 'Rook', species: 'a', gender: 'b', appearance: 'c', personality: 'd', bio: 'e', sections };
        const res = await generateNarrativeCard({ unit, config: cfg });
        expect(res.error).toMatch(/already filled/);
        expect(llmCalls).toHaveLength(0);
        llmReply = JSON.stringify({ bio: 'New.' });
        expect((await generateNarrativeCard({ unit, config: cfg, keepFilled: false })).ok).toBe(true);
    });

    it('falls back to the local parse when the AI fails, and changes nothing without a source', async () => {
        llmReply = new Error('offline');
        const withSource = await generateNarrativeCard({ config: config(), source: { type: 'st_card', data: CARD } });
        expect(withSource).toMatchObject({ ok: true, aiUsed: false, error: 'offline' });
        expect(withSource.fields.species).toBe('Half-orc');
        expect(await generateNarrativeCard({ config: config() })).toMatchObject({ ok: false, fields: null, error: 'offline' });
    });
});

describe('replacing a filled card', () => {
    const old = { name: 'Rook', species: 'Elf', bio: 'Old bio', sections: { fears: ['Fire'] }, statuses: ['Cursed'], customPools: { stress: { label: 'Stress', cur: 2, max: 6 } }, libraryId: 'lib1' };

    it('never mixes two characters, but leaves statuses and meters alone', () => {
        const next = applyNarrativeFields(old, { name: 'Mara', bio: 'New bio', sections: { goals: ['Ship'] } }, { keepFilled: false, newCharacter: true, config: config() });
        expect(next).toMatchObject({ name: 'Mara', bio: 'New bio', species: '', sections: { goals: ['Ship'] }, statuses: ['Cursed'], libraryId: '' });
        expect(next.customPools.stress.cur).toBe(2);
        expect(old.sections.fears).toEqual(['Fire']);
    });

    it('a rewrite of the same character keeps what the AI left out', () => {
        const next = applyNarrativeFields(old, { bio: 'New bio', sections: {} }, { keepFilled: false, config: config() });
        expect(next).toMatchObject({ name: 'Rook', species: 'Elf', bio: 'New bio', sections: { fears: ['Fire'] }, libraryId: 'lib1' });
    });

    it('does not show the previous character to the AI', async () => {
        llmReply = JSON.stringify({ bio: 'x' });
        await generateNarrativeCard({ unit: old, config: config(), keepFilled: false, source: { type: 'st_card', data: CARD } });
        expect(prompt()).toContain('Character name: Mara');
        expect(prompt()).not.toMatch(/Rook|Old bio/);
    });
});
