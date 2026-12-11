import { describe, it, expect, vi } from 'vitest';

let llmImpl = async () => '';
const llmCalls = [];

vi.mock('../src/host/st.js', () => ({
    getContext: () => ({ chatId: 'chat-1', chat: [], characterId: 0, characters: [] }),
    sendLlmRequest: vi.fn((args) => { llmCalls.push(args); return llmImpl(args); }),
    hydrateCharacterCard: vi.fn(),
    activateSillyTavernPersona: vi.fn(),
    name1: 'Alex',
}));
vi.mock('../src/host/storage.js', () => ({ uploadGzipArchive: vi.fn() }));
vi.mock('../src/host/character-library.js', () => ({ saveCharacterToLibrary: vi.fn(), listLibraryCharacters: () => [], getFormGroupFor: () => null }));

import { looksLikeDescription, normalizeAbilityEntry, sortAbilityList, readAbilitiesFromReply } from '../src/core/entities/ability-entries.js';
import { buildCharacterDraftFromSource, generateCharacterWithAi } from '../src/host/character-creator.js';
import { createLibraryCharacterRecord } from '../src/core/entities/character-library.js';
import { aiSectionSpecForConfig } from '../src/core/entities/card-sections.js';
import { buildClerkMessages } from '../src/modules/clerk-protocol.js';

const TRAIT_LIKE = [
    'recites blessings and rites that calm or reassure listeners',
    "reads a room's mood and the intentions of those in it",
    'knowledge of spirits, shrines and island folklore',
    'nimble and light-footed, good at slipping through crowds',
    'Reads and writes temple script and common tongue',
    "Silver tongue when preaching or negotiating on faith's behalf",
];

describe('ability entries', () => {
    it('tells descriptions apart from ability names', () => {
        for (const t of TRAIT_LIKE) expect(looksLikeDescription(t)).toBe(true);
        for (const n of ['Second Wind', 'Fox-Fire Ward', "Temple Priestess's Instinct", 'Breach & Clear', 'Call in a Favor', 'EMP Burst']) {
            expect(looksLikeDescription(n)).toBe(false);
        }
    });

    it('normalizes strings and objects into rich entries', () => {
        expect(normalizeAbilityEntry('Fox-Fire Ward: a ring of pale flame wards off spirits')).toEqual({
            name: 'Fox-Fire Ward', category: 'Active', description: 'a ring of pale flame wards off spirits', effect: '',
        });
        expect(normalizeAbilityEntry({ name: 'Blessing of the Tailed One', category: 'passive', description: 'd', effect: '+1 WIS saves', maxUses: '2' }))
            .toEqual({ name: 'Blessing of the Tailed One', category: 'Passive', description: 'd', effect: '+1 WIS saves', maxUses: 2, uses: 2 });
        expect(normalizeAbilityEntry({ description: 'no name' })).toBeNull();
        expect(normalizeAbilityEntry('')).toBeNull();
    });

    it('keeps real abilities and sets descriptions aside', () => {
        const { abilities, misfiled } = sortAbilityList([
            ...TRAIT_LIKE,
            { name: 'Fox-Fire Ward', category: 'Active', description: 'Pale flames ring you.', effect: 'Action: allies within 10 ft gain +2 AC for 2 rounds (1/rest).' },
            'Fox-Fire Ward',
            // A long name that the model clearly meant as an ability is kept.
            { name: 'calming rite of the shrine', description: 'Soothes a crowd.', effect: '' },
        ]);
        expect(abilities.map(a => a.name)).toEqual(['Fox-Fire Ward', 'calming rite of the shrine']);
        expect(misfiled).toEqual(TRAIT_LIKE);
    });

    it('routes descriptions to the talents section when it exists, else to traits', () => {
        const u = { abilities: [TRAIT_LIKE[0], { name: 'Second Wind', description: 'x', effect: 'y' }], traits: ['Light-Footed'] };
        const withSec = readAbilitiesFromReply(u, { talentsSection: true });
        expect(withSec.abilities.map(a => a.name)).toEqual(['Second Wind']);
        expect(withSec.traits).toEqual([{ name: 'Light-Footed', category: 'Trait', description: '', effect: '' }]);
        expect(withSec.talents).toEqual([TRAIT_LIKE[0]]);
        const noSec = readAbilitiesFromReply(u, { talentsSection: false });
        expect(noSec.talents).toEqual([]);
        expect(noSec.traits.map(t => t.name)).toEqual(['Light-Footed', TRAIT_LIKE[0]]);
        expect(readAbilitiesFromReply({ abilities: TRAIT_LIKE }).abilities).toBeNull();
    });
});

describe('creator prompts and parsing', () => {
    const spec = aiSectionSpecForConfig({});
    const rec = createLibraryCharacterRecord({ name: 'Kiyori', background: 'A fox spirit priestess.' });

    it('Fit Story asks for named ability objects and keeps rich entries', async () => {
        llmCalls.length = 0;
        llmImpl = async () => JSON.stringify({
            name: 'Kiyori', className: 'Shrine Priestess', bio: 'Keeper of the island shrine.',
            traits: [{ name: 'Light-Footed', description: 'Slips through crowds.', effect: '+1 Stealth in crowds' }],
            abilities: [
                { name: 'Fox-Fire Ward', category: 'Active', description: 'Pale flames ring you.', effect: 'Action: +2 AC to allies within 10 ft for 2 rounds.', maxUses: 1 },
                "reads a room's mood and the intentions of those in it",
            ],
            talents: ['temple script'],
        });
        const d = await buildCharacterDraftFromSource({ sourceType: 'library', sourceData: rec, mode: 'fit_story', worldContext: 'Island', sectionSpec: spec });
        expect(d.abilities).toEqual([{ name: 'Fox-Fire Ward', category: 'Active', description: 'Pale flames ring you.', effect: 'Action: +2 AC to allies within 10 ft for 2 rounds.', maxUses: 1, uses: 1 }]);
        expect(d.traits[0]).toMatchObject({ name: 'Light-Footed', effect: '+1 Stealth in crowds' });
        expect(d.sections.talents).toEqual(['temple script', "reads a room's mood and the intentions of those in it"]);
        const sys = llmCalls[0].messages[0].content;
        expect(sys).toMatch(/"abilities": \[\{ "name"/);
        expect(sys).toMatch(/NAMED abilities/);
    });

    it('the generator no longer stringifies ability objects', async () => {
        llmImpl = async () => JSON.stringify({ name: 'Kiyori', className: 'Priestess', abilities: [{ name: 'Spirit Lantern', description: 'Lights the way for lost souls.' }] });
        const d = await generateCharacterWithAi({ name: 'Kiyori', sectionSpec: spec });
        expect(d.abilities).toEqual([{ name: 'Spirit Lantern', category: 'Active', description: 'Lights the way for lost souls.', effect: '' }]);
        expect(JSON.stringify(d.abilities)).not.toMatch(/object Object/);
    });

    it('the turn Clerk is told abilities are named and replace the list', () => {
        const msgs = buildClerkMessages({ config: { modules: { rpgSheet: true } }, state: {} });
        expect(msgs.map(m => m.content).join('\n')).toMatch(/rpgSheet\.pc\.abilities replaces the whole list/);
    });
});
