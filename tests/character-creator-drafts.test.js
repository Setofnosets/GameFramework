import { describe, it, expect, vi } from 'vitest';

const llmCalls = [];
let llmReply = '';

vi.mock('../src/host/st.js', () => ({
    getContext: () => ({
        chat: [
            { is_user: false, name: 'Narrator', mes: 'The guild hall falls quiet as {{user}} walks in.' },
            { is_user: true, name: 'Alex', mes: 'I show my mercenary papers to the clerk.' },
        ],
        characterId: 0,
        name1: 'Alex',
        characters: [{
            name: 'Narrator',
            description: 'A gritty low-magic frontier.',
            scenario: 'The port city of Vell, plagued by smugglers.',
            personality: 'Terse, grim narrator.',
            first_mes: '{{user}}, a newly hired dock warden, arrives at Vell harbor at dawn.',
        }],
    }),
    sendLlmRequest: vi.fn(async (args) => { llmCalls.push(args); return llmReply; }),
    activateSillyTavernPersona: vi.fn(),
    hydrateCharacterCard: vi.fn(),
}));
vi.mock('../src/host/storage.js', () => ({ uploadGzipArchive: vi.fn() }));
vi.mock('../src/host/character-library.js', () => ({ saveCharacterToLibrary: vi.fn(), listLibraryCharacters: () => [], getFormGroupFor: () => null }));

import { buildDeterministicCharacter, generateCharacterWithAi, buildCharacterDraftFromSource } from '../src/host/character-creator.js';
import { inferClassFromContext, kitForGivenClass } from '../src/core/entities/class-inference.js';
import { gatherStoryContext } from '../src/host/story-context.js';

const SPELLBLADE = ['Arcane Riposte', 'Keen Eye for Traps', 'Battlefield Poise'];
const SPELLBLADE_ABILITIES = ['Runic Slash', 'Aegis Ward', 'Second Wind'];

describe('deterministic draft with a given class', () => {
    it('uses the kit named by the class instead of the Spellblade kit', () => {
        const c = buildDeterministicCharacter({ name: 'Mira', archetype: 'Paladin', genre: 'fantasy' });
        expect(c.className).toBe('Paladin');
        expect(c.traits).toEqual(['Unbroken Oath', 'Radiant Resolve', 'Shield Discipline']);
        expect(c.abilities).toContain('Smite');
        expect(c.bio).not.toMatch(/sellsword/);
    });

    it('gives a class no kit knows its own entries, not the Spellblade ones', () => {
        const c = buildDeterministicCharacter({ name: 'Vex', archetype: 'Necromancer', genre: 'fantasy' });
        expect(c.className).toBe('Necromancer');
        expect(c.traits).not.toEqual(SPELLBLADE);
        expect(c.abilities).not.toEqual(SPELLBLADE_ABILITIES);
        expect(c.traits[0]).toMatch(/Necromancer/);
    });

    it('finds kits from other genres and keeps the Spellblade kit for Spellblades', () => {
        expect(kitForGivenClass({ className: 'Netrunner', genre: 'fantasy' }).abilities).toContain('Backdoor Access');
        expect(buildDeterministicCharacter({ archetype: 'Spellblade' }).traits).toEqual(SPELLBLADE);
    });

    it('scratch drafts carry the concept notes as bio and pick a kit from them', async () => {
        const d = await buildCharacterDraftFromSource({
            sourceType: 'scratch',
            sourceData: { name: 'Pip', species: 'Halfling', archetype: '', bio: 'A nimble thief and pickpocket from the slums.' },
            genre: 'fantasy',
        });
        expect(d.className).toBe('Thief');
        expect(d.traits).toEqual(['Light Fingers', 'Silent Step', 'Street Smarts']);
        expect(d.bio).toMatch(/pickpocket/);
        expect(d.species).toBe('Halfling');
    });

    it('a class word with no kit in the text does not fall back to Spellblade', () => {
        const r = inferClassFromContext({ text: 'She is a necromancer who talks to bones.', genre: 'fantasy' });
        expect(r.className).toBe('Necromancer');
        expect(r.traits).not.toEqual(SPELLBLADE);
        expect(r.traits.length).toBeGreaterThan(0);
    });
});

describe('Generate with AI', () => {
    it('sends the given fields and story context, and keeps the given name, species and class', async () => {
        llmCalls.length = 0;
        llmReply = JSON.stringify({
            name: 'Someone Else', species: 'Orc', className: 'Wizard', bio: 'Harbor warden of Vell.',
            traits: ['Salt-Worn'], abilities: ['Harbor Lockdown'],
        });
        const worldContext = gatherStoryContext({ getConfig: () => ({}), store: { getState: () => null } }, { detailed: true, recentCount: 12, maxChars: 9000 });
        const pc = await generateCharacterWithAi({
            name: 'Brann', species: 'Dwarf', archetype: 'Warden', concept: 'Ex-soldier who hates smugglers.',
            genre: 'fantasy', worldContext,
        });
        const prompt = llmCalls[0].messages.map(m => m.content).join('\n');
        expect(prompt).toMatch(/Name: Brann/);
        expect(prompt).toMatch(/Species \/ Race: Dwarf/);
        expect(prompt).toMatch(/Class \/ Archetype: Warden/);
        expect(prompt).toMatch(/Ex-soldier who hates smugglers/);
        expect(prompt).toMatch(/First message: Alex, a newly hired dock warden/);
        expect(prompt).toMatch(/Personality: Terse, grim narrator/);
        expect(prompt).toMatch(/I show my mercenary papers/);
        expect(pc).toMatchObject({ name: 'Brann', species: 'Dwarf', className: 'Warden', source: 'ai', bio: 'Harbor warden of Vell.' });
        expect(pc.abilities.map(a => (typeof a === 'string' ? a : a.name))).toContain('Harbor Lockdown');
    });

    it('falls back to a draft built from the given fields when the reply is unusable', async () => {
        llmReply = 'not json';
        const pc = await generateCharacterWithAi({ name: 'Brann', species: 'Dwarf', archetype: 'Paladin', genre: 'fantasy' });
        expect(pc).toMatchObject({ name: 'Brann', species: 'Dwarf', className: 'Paladin' });
        expect(pc.abilities).toContain('Smite');
    });
});

describe('story context for the creator', () => {
    it('only adds the card first message when detailed', () => {
        const rt = { getConfig: () => ({}), store: { getState: () => null } };
        expect(gatherStoryContext(rt)).not.toMatch(/First message/);
        expect(gatherStoryContext(rt, { detailed: true })).toMatch(/First message/);
    });
});
