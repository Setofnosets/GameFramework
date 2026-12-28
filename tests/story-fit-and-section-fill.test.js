import { describe, it, expect, vi } from 'vitest';

const fakeChat = [];
let llmImpl = async () => '';
const llmCalls = [];

vi.mock('../src/host/st.js', () => ({
    getContext: () => ({
        chatId: 'chat-1',
        chat: fakeChat,
        characterId: 0,
        characters: [{ name: 'Narrator', scenario: 'A frontier mining town on Mars, 2140. Corporate security runs everything.', description: 'The red dust colony of New Tharsis.' }],
    }),
    sendLlmRequest: vi.fn((args) => { llmCalls.push(args); return llmImpl(args); }),
    hydrateCharacterCard: vi.fn(),
    activateSillyTavernPersona: vi.fn(),
    name1: 'Alex',
}));
vi.mock('../src/host/storage.js', () => ({ uploadGzipArchive: vi.fn() }));
vi.mock('../src/host/character-library.js', () => ({ saveCharacterToLibrary: vi.fn(), listLibraryCharacters: () => [], getFormGroupFor: () => null }));

import { createStateStore } from '../src/core/store/store.js';
import { worldModule } from '../src/modules/world.js';
import { npcsModule, createNpcRecord } from '../src/modules/npcs.js';
import { createClerkController } from '../src/host/clerk.js';
import { buildClerkMessages, npcCardGaps } from '../src/modules/clerk-protocol.js';
import { buildCardParseMessages, parseCardParseResponse, mergeCardDraft } from '../src/core/entities/card-import.js';
import { aiSectionSpecForConfig } from '../src/core/entities/card-sections.js';
import { formatStoryContext } from '../src/core/prompt/story-context.js';
import { gatherStoryContext } from '../src/host/story-context.js';
import { adaptLibraryNpcWithAi, buildCharacterDraftFromSource, generateCharacterWithAi, isAiDraft } from '../src/host/character-creator.js';
import { createLibraryCharacterRecord } from '../src/core/entities/character-library.js';

const DIPLOMAT = {
    name: 'Selene',
    description: 'Selene is a calm, sharp-tongued elf serving as ambassador of the Silver Court in Aldermere. She loves old poetry and hates liars.',
};

describe('story context', () => {
    it('includes the main card scenario, story setup and recent messages', () => {
        const t = formatStoryContext({
            storyConfig: { genre: 'sci-fi noir', era: '2140' },
            mainCard: { name: 'Narrator', scenario: 'Mars colony' },
            world: { location: 'Dock 7' },
            recent: [{ name: 'Alex', text: 'I step off the shuttle.' }],
            knownNpcs: [{ name: 'Selene' }, { name: 'Rook', role: 'fixer' }],
            exclude: 'Selene',
        });
        expect(t).toMatch(/sci-fi noir/);
        expect(t).toMatch(/Mars colony/);
        expect(t).toMatch(/Dock 7/);
        expect(t).toMatch(/I step off the shuttle/);
        expect(t).toMatch(/Rook — fixer/);
        expect(t).not.toMatch(/Selene/);
    });

    it('reads the active chat card through the host', () => {
        fakeChat.length = 0;
        fakeChat.push({ is_user: true, name: 'Alex', mes: 'Hello <think>secret</think>there' });
        const t = gatherStoryContext({ getConfig: () => ({}), store: { getState: () => null } });
        expect(t).toMatch(/frontier mining town on Mars/);
        expect(t).toMatch(/Hello there/);
        expect(t).not.toMatch(/secret/);
    });
});

describe('card import: sections and fit', () => {
    const spec = aiSectionSpecForConfig({});

    it('asks for card sections on import and parses them', () => {
        const msgs = buildCardParseMessages({ card: DIPLOMAT, mode: 'as_is', sectionSpec: spec });
        expect(msgs[0].content).toMatch(/"likes": \[\]/);
        expect(msgs[0].content).toMatch(/talents = Abilities/);
        const llm = parseCardParseResponse('{"name":"Selene","likes":["old poetry"],"dislikes":"liars; flattery","goals":[]}', { sectionIds: spec.ids, sectionTypes: spec.types });
        expect(llm.fields.sections).toEqual({ likes: ['old poetry'], dislikes: ['liars', 'flattery'] });
        const d = mergeCardDraft({ fields: { name: 'Selene', sections: { fears: ['fire'] } } }, llm);
        expect(d.sections).toEqual({ fears: ['fire'], likes: ['old poetry'], dislikes: ['liars', 'flattery'] });
    });

    it('fit mode forces a rewrite against the current story', () => {
        const msgs = buildCardParseMessages({ card: DIPLOMAT, mode: 'fit', sectionSpec: spec, storyContext: 'Mars mining colony, 2140' });
        expect(msgs[0].content).toMatch(/only setting that exists/);
        expect(msgs[0].content).toMatch(/diplomat at X/);
        expect(msgs[0].content).toMatch(/ALWAYS include storyHook, role, whereToFind, background/);
        expect(msgs[1].content).toMatch(/Mars mining colony, 2140/);
    });

    it('fit mode lets the adapter drop setting-bound fields; as-is never erases', () => {
        const base = { fields: { name: 'Selene', role: 'Ambassador of the Silver Court', agenda: 'Keep the treaty', background: 'Old' } };
        const llm = parseCardParseResponse('{"role":"Corporate liaison","agenda":"","background":"New","storyHook":"Just arrived."}');
        expect(mergeCardDraft(base, llm, { mode: 'fit' })).toMatchObject({ role: 'Corporate liaison', agenda: '', background: 'New' });
        expect(mergeCardDraft(base, llm).agenda).toBe('Keep the treaty');
    });
});

describe('library / creator adapters', () => {
    const rec = createLibraryCharacterRecord({
        name: 'Selene',
        role: 'Ambassador',
        whereToFind: 'Silver Court embassy, Aldermere',
        background: 'Serves as diplomat at Aldermere.',
        agenda: 'Protect the treaty',
        personality: 'Calm',
        secrets: ['Spy for the Court'],
    });
    const spec = aiSectionSpecForConfig({});

    it('Fit Story NPC replaces setting details, adds a hook and fills sections', async () => {
        llmCalls.length = 0;
        llmImpl = async () => JSON.stringify({
            role: 'Union negotiator', whereToFind: 'Dock 7 union hall', background: 'Former Earth envoy.', agenda: '', notes: '',
            innerCircle: [], secrets: [], storyHook: 'Brokering a strike.', likes: ['old poetry'], flaws: 'pride',
        });
        const res = await adaptLibraryNpcWithAi({ record: rec, worldContext: 'Mars colony 2140', sectionSpec: spec });
        expect(res.source).toBe('ai');
        expect(res.npc).toMatchObject({ role: 'Union negotiator', whereToFind: 'Dock 7 union hall', agenda: '', secrets: [], personality: 'Calm', hook: 'Brokering a strike.' });
        expect(res.npc.notes).toMatch(/Story hook: Brokering a strike/);
        expect(res.npc.sections).toEqual({ likes: ['old poetry'], flaws: ['pride'] });
        const sys = llmCalls[0].messages[0].content;
        expect(sys).toMatch(/only setting that exists/);
        expect(sys).toMatch(/"likes": \[\]/);
        expect(llmCalls[0].messages[1].content).toMatch(/Mars colony 2140/);
    });

    it('Fit Story party/PC drafts get sections from the AI', async () => {
        llmImpl = async () => JSON.stringify({ name: 'Selene', className: 'Negotiator', bio: 'Envoy on Mars.', goals: ['end the strike'] });
        const d = await buildCharacterDraftFromSource({ sourceType: 'library', sourceData: rec, mode: 'fit_story', worldContext: 'Mars', sectionSpec: spec });
        expect(d.bio).toBe('Envoy on Mars.');
        expect(d.sections).toEqual({ goals: ['end the strike'] });
    });
});

describe('character creator direction and regenerate', () => {
    const rec = createLibraryCharacterRecord({ name: 'Selene', role: 'Diplomat', personality: 'Calm' });
    const REPLY = JSON.stringify({ name: 'Selene', className: 'Negotiator', bio: 'Envoy on Mars.', traits: ['Cold Read'] });
    const promptOf = (call) => call.messages.map(m => m.content).join('\n');
    const fit = (extra) => buildCharacterDraftFromSource({ sourceType: 'library', sourceData: rec, mode: 'fit_story', worldContext: 'Mars', ...extra });

    it('passes the direction to Fit into Story, and leaves the line out when blank', async () => {
        llmImpl = async () => REPLY;
        llmCalls.length = 0;
        await fit({ steeringNote: ' She owes the dock union money. ' });
        await fit({ steeringNote: '  ' });
        expect(llmCalls[0].messages[0].content).toContain('- USER DIRECTION (highest priority): She owes the dock union money.');
        expect(promptOf(llmCalls[1])).not.toMatch(/USER DIRECTION|PREVIOUS VERSION/);
    });

    it('passes the direction when a Library character is fitted as an NPC', async () => {
        llmImpl = async () => JSON.stringify({ role: 'Envoy' });
        llmCalls.length = 0;
        await adaptLibraryNpcWithAi({ record: rec, worldContext: 'Mars', steeringNote: 'She is the PC\'s old rival.' });
        await adaptLibraryNpcWithAi({ record: rec, worldContext: 'Mars' });
        expect(llmCalls[0].messages[0].content).toContain('- USER DIRECTION (highest priority): She is the PC\'s old rival.');
        expect(promptOf(llmCalls[1])).not.toMatch(/USER DIRECTION/);
    });

    it('shows the AI the previous version when regenerating', async () => {
        llmImpl = async () => REPLY;
        llmCalls.length = 0;
        const first = await fit();
        await fit({ previousDraft: first });
        await generateCharacterWithAi({ concept: 'A smuggler', previousDraft: first });
        for (const call of llmCalls.slice(1)) {
            expect(promptOf(call)).toMatch(/PREVIOUS VERSION/);
            expect(promptOf(call)).toMatch(/Envoy on Mars/);
        }
    });

    it('tells AI drafts from fallbacks, so a failed regenerate can keep the old draft', async () => {
        llmImpl = async () => REPLY;
        expect(isAiDraft(await fit())).toBe(true);
        expect(isAiDraft(await generateCharacterWithAi({}))).toBe(true);
        const card = { sourceType: 'st_card', sourceData: DIPLOMAT, mode: 'as_is', sortWithAi: true };
        expect(isAiDraft(await buildCharacterDraftFromSource(card))).toBe(true);
        llmImpl = async () => { throw new Error('offline'); };
        expect(isAiDraft(await fit())).toBe(false);
        expect(isAiDraft(await generateCharacterWithAi({}))).toBe(false);
        expect(isAiDraft(await buildCharacterDraftFromSource(card))).toBe(false);
    });
});

describe('Clerk fills empty sections', () => {
    const state = {
        npcs: { records: { mira: createNpcRecord({ name: 'Mira', sections: { likes: ['iron'] } }), tov: createNpcRecord({ name: 'Tov' }) } },
        world: { cast: { mira: { name: 'Mira', presence: 'present' }, tov: { name: 'Tov', presence: 'offscreen' } } },
    };

    it('lists empty sections of on-screen NPCs for the turn Clerk', () => {
        const gaps = npcCardGaps({}, state.npcs, state.world);
        expect(gaps).toHaveLength(1);
        expect(gaps[0].name).toBe('Mira');
        expect(gaps[0].emptySections).toContain('goals');
        expect(gaps[0].emptySections).not.toContain('likes');
        const msgs = buildClerkMessages({ config: { modules: { npcs: true, world: true } }, state });
        expect(msgs.map(m => m.content).join('\n')).toMatch(/npcCardGaps/);
    });

    it('dossier refresh asks for and stores the empty sections', async () => {
        fakeChat.length = 0;
        fakeChat.push({ is_user: true, mes: 'Hi' }, { is_user: false, mes: 'Mira grins.', swipe_id: 0, swipes: ['Mira grins.'], swipe_info: [{}] });
        const meta = {};
        const store = createStateStore({
            adapter: { getChat: () => fakeChat, getMeta: () => meta, saveMeta: () => {}, saveChat: () => {} },
            modules: { world: worldModule, npcs: npcsModule },
        });
        store.recordUserEdit('npcs', { delta: { create: [{ name: 'Mira', background: 'A smith who fears fire.' }] } });
        const clerk = createClerkController({ store, getConfig: () => ({ workers: {} }), onStateChanged: () => {} });
        llmCalls.length = 0;
        llmImpl = async () => JSON.stringify({ update: [{ field: 'fears', op: '~', value: ['fire'] }, { field: 'talents', op: '~', value: ['smithing'] }] });
        const res = await clerk.refreshNpcDossier('mira');
        expect(res.ok).toBe(true);
        expect(llmCalls[0].messages[0].content).toMatch(/EMPTY: goals, likes/);
        expect(store.getState('npcs').records.mira.sections).toEqual({ fears: ['fire'], talents: ['smithing'] });
    });
});
