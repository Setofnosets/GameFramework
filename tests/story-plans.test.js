import { describe, it, expect, vi, beforeEach } from 'vitest';

const stMocks = vi.hoisted(() => ({
    sendDecisionsRequest: vi.fn(),
    sendLlmRequest: vi.fn(),
    meta: {},
    chat: [],
    chatId: 'plans-chat',
    listeners: new Map(),
}));

vi.mock('../src/host/st.js', () => ({
    getContext: () => ({
        chatId: stMocks.chatId,
        chat: stMocks.chat,
        name1: 'Alex',
        chatMetadata: stMocks.meta,
        characters: [{ name: 'Harbor', description: 'A port town.' }],
        characterId: 0,
    }),
    getActiveCharacterIdentity: () => 'char::Harbor.png',
    claimInternalPrompt: () => false,
    extension_settings: {},
    saveSettingsDebounced: vi.fn(),
    saveMetadataDebounced: vi.fn(),
    saveChat: vi.fn(),
    getRequestHeaders: () => ({}),
    event_types: {
        CHAT_COMPLETION_PROMPT_READY: 'chat_completion_prompt_ready',
        MESSAGE_RECEIVED: 'message_received',
        GENERATION_STARTED: 'generation_started',
        GENERATION_ENDED: 'generation_ended',
        MESSAGE_SWIPED: 'message_swiped',
        MESSAGE_SWIPE_DELETED: 'message_swipe_deleted',
        MESSAGE_DELETED: 'message_deleted',
        MESSAGE_EDITED: 'message_edited',
        CHAT_CHANGED: 'chat_changed',
        CHAT_CREATED: 'chat_created',
        CHAT_DELETED: 'chat_deleted',
        GROUP_CHAT_CREATED: 'group_chat_created',
        GROUP_CHAT_DELETED: 'group_chat_deleted',
    },
    eventSource: {
        on: (evt, fn) => stMocks.listeners.set(evt, [...(stMocks.listeners.get(evt) || []), fn]),
        emit: vi.fn(),
    },
    sendDecisionsRequest: stMocks.sendDecisionsRequest,
    sendLlmRequest: stMocks.sendLlmRequest,
    world_names: [],
    worldInfoModule: {},
    chat_metadata: stMocks.meta,
    loadWorldInfo: vi.fn(async () => null),
    saveWorldInfo: vi.fn(async () => true),
    createNewWorldInfo: vi.fn(async () => true),
    createWorldInfoEntry: vi.fn(() => ({})),
    deleteWorldInfo: vi.fn(async () => true),
    ToolManager: { registerFunctionTool: vi.fn(), unregisterFunctionTool: vi.fn() },
    name1: 'Alex',
}));

import { BLUEPRINTS, blueprintModules, createDefaultConfig } from '../src/core/config/blueprints.js';
import { createGameFrameworkRuntime } from '../src/host/lifecycle.js';
import { getSettingsRoot } from '../src/host/storage.js';
import { createLibraryCharacterRecord } from '../src/core/entities/character-library.js';
import { npcsModule } from '../src/modules/npcs.js';
import { buildCompanionMessages } from '../src/modules/companion-protocol.js';
import {
    applyPlanCheck,
    buildPlanCheckRequest,
    buildPlanDraftMessages,
    castableCharacters,
    collectLooseEnds,
    drawPlanKinds,
    hasEnoughLooseEnds,
    judgePlans,
    lastPickedKind,
    PLAN_KINDS,
    planningModule,
    readPlanDraft,
    resolvePlanningConfig,
    quoteMatches,
    ratingTally,
    readPlanRewrite,
    sourceHolds,
} from '../src/modules/planning.js';
import { isPlanLog } from '../src/modules/plan-run.js';

const ALL_ON = { modules: { world: true, notebook: true, npcs: true, factions: true, planning: true } };
const STATE = {
    world: {
        threads: ['Who warned the harbor guard?'],
        seeds: ['A brass key with no lock'],
        cast: { tomas: { name: 'Tomas', agenda: 'Keep the crew busy', secret: '' } },
    },
    notebook: { truths: [{ id: 'T1', truth: 'The mayor owns the warehouse.', revealed: false }, { id: 'T2', truth: 'Old news.', revealed: true }] },
    npcs: { records: {
        tomas: { name: 'Tomas', agenda: 'Keep the crew busy', secrets: ['Owes money to a buyer'], lastSeenSeq: 9 },
        hidden: { name: 'Nils', agenda: 'Leave town', injection: 'off' },
    } },
    factions: { factions: { guard: { name: 'Harbor Guard', goals: 'Close the docks' } } },
};
const MESSAGES = [
    { index: 40, name: 'Alex', isUser: true, text: 'I tell Tomas we were hit.' },
    { index: 41, name: 'Harbor', isUser: false, text: 'Tomas nods. "The raid at the north pier, yes." You had not said where. Old Mirel watches from the bar.' },
];
const ENDS = collectLooseEnds({ config: ALL_ON, state: STATE, messages: MESSAGES });
const PEOPLE = { n_tomas: { name: 'Tomas' } };

const plan = (over = {}) => ({
    kind: 'relationship',
    source: 'M41',
    quote: 'The raid at the north pier, yes.',
    purpose: 'Alex learns that Tomas sells them out and must decide what to do about him.',
    fact: 'Tomas sells the crew\'s plans to a buyer.',
    factFrom: '',
    cast: [{ name: 'Tomas', role: 'the fixer' }, { name: '', role: 'a polite buyer who pays too well' }],
    hints: ['Tomas avoids saying where he was last night.', 'Tomas pays in new coins.'],
    routes: ['Alex looks into the money.', 'Alex meets the buyer.'],
    firstMove: 'The buyer knocks and asks for Tomas by name.',
    mood: 'quiet, sad',
    ...over,
});
const tuned = (planning) => resolvePlanningConfig({ planning });
const judge = (plans, opts = {}) => judgePlans(plans, { looseEnds: ENDS, people: PEOPLE, userName: 'Alex', ...opts });

describe('loose ends', () => {
    it('numbers open records and messages, once each', () => {
        const texts = ENDS.records.map(r => r.text);
        expect(ENDS.records.map(r => r.id)).toEqual(ENDS.records.map((_, i) => `E${i + 1}`));
        expect(texts).toEqual(expect.arrayContaining(['Who warned the harbor guard?', 'A brass key with no lock', 'The mayor owns the warehouse.', 'Owes money to a buyer', 'Close the docks']));
        expect(texts.filter(t => t === 'Keep the crew busy')).toHaveLength(1);
        expect(ENDS.messages.map(m => m.id)).toEqual(['M40', 'M41']);
    });

    it('leaves out revealed truths, NPCs kept out of the story and modules that are off', () => {
        const texts = ENDS.records.map(r => r.text);
        expect(texts).not.toContain('Old news.');
        expect(texts).not.toContain('Leave town');
        const some = collectLooseEnds({ config: { modules: { world: true } }, state: STATE, messages: [] });
        expect(some.records.map(r => r.text)).toEqual(['Who warned the harbor guard?', 'A brass key with no lock', 'Keep the crew busy']);
    });

    it('offers the hints of a plan that never opened to the next one', () => {
        const closed = [{ reason: 'expired', hints: ['Mud on the boots.'] }, { reason: 'done', hints: ['A torn map.'] }];
        const texts = collectLooseEnds({ config: ALL_ON, state: { planning: { closed } } }).records.map(r => r.text);
        expect(texts).toEqual(['Mud on the boots.']);
    });

    it('needs more than an opening message', () => {
        expect(hasEnoughLooseEnds({ records: [], messages: MESSAGES })).toBe(false);
        expect(hasEnoughLooseEnds(ENDS)).toBe(true);
    });
});

describe('judging drafts', () => {
    it('accepts a sound plan and reads its size from the hints', () => {
        const [p] = judge([plan()]);
        expect(p.rejected).toBe('');
        expect(p.size).toBe('medium');
        expect(p.source).toMatchObject({ id: 'M41', who: 'Harbor' });
        expect(judge([plan({ hints: ['One detail.'] })])[0].size).toBe('small');
    });

    it.each([
        ['a source that is not on the list', { source: 'M99' }, 'does not exist'],
        ['a quote the source does not contain', { quote: 'the queen will burn the harbor down' }, 'quote'],
        ['a two-word quote', { quote: 'the raid' }, 'quote'],
        ['one way in', { routes: ['Alex looks into the money.'] }, 'one way in'],
        ['an unknown kind', { kind: 'betrayal' }, 'Unknown kind'],
        ['no hints', { hints: [] }, 'Incomplete'],
        ['three new people', { cast: [{ role: 'a buyer' }, { role: 'a rival' }, { name: 'The Pale Tide', role: 'a cult' }] }, 'too many new people'],
    ])('rejects %s', (_label, over, reason) => {
        expect(judge([plan(over)])[0].rejected).toContain(reason);
    });

    it('rejects a repeated kind, inside a draft and against the last pick', () => {
        expect(judge([plan(), plan()]).map(p => p.rejected)).toEqual(['', expect.stringContaining('Same kind')]);
        expect(judge([plan()], { lastKind: 'relationship', kinds: ['threat', 'mystery', 'comfort'] })[0].rejected).toContain('last pick');
    });

    it('sorts the cast into known, mentioned and new, and never casts the player', () => {
        const [p] = judge([plan({ cast: [{ name: 'tomas', role: 'fixer' }, { name: 'Old Mirel', role: 'witness' }, { name: 'Viktor Crane', role: 'the buyer' }, { name: 'Alex', role: 'hero' }] })]);
        expect(p.cast).toEqual([
            { name: 'Tomas', role: 'fixer', status: 'known' },
            { name: 'Old Mirel', role: 'witness', status: 'mentioned' },
            { name: 'Viktor Crane', role: 'the buyer', status: 'new' },
        ]);
        const unnamed = judge([plan({ cast: [{ name: 'Viktor Crane', role: 'the buyer' }] })], { settings: tuned({ newcomers: 'role' }) });
        expect(unnamed[0].cast).toEqual([{ name: '', role: 'the buyer', status: 'new' }]);
    });

    it('does not count someone the story shows without a name as new', () => {
        const looseEnds = collectLooseEnds({ messages: [{ index: 7, name: 'Narrator', isUser: false, text: 'A stablehand brings tea. "My husband found you in the road, just off the verge," she says.' }] });
        const cast = [
            { name: 'Rilla', as: 'the stablehand', role: 'who nursed Alex' },
            { name: 'Bram', as: 'My husband', role: 'her husband' },
            { name: 'Mern', as: '', role: 'a horse-trader' },
        ];
        const source = { source: 'M7', quote: 'My husband found you in the road' };
        const [p] = judge([plan({ ...source, cast })], { looseEnds });
        expect(p.rejected).toBe('');
        expect(p.cast).toEqual([
            { name: 'Rilla', role: 'who nursed Alex', status: 'unnamed', as: 'the stablehand' },
            { name: 'Bram', role: 'her husband', status: 'unnamed', as: 'My husband' },
            { name: 'Mern', role: 'a horse-trader', status: 'new' },
        ]);
        // The words have to be in the story, or anybody could be passed off as known.
        const claimed = cast.map(c => ({ ...c, as: 'the bridge-keeper' }));
        const [q] = judge([plan({ ...source, cast: claimed })], { looseEnds });
        expect(q.rejected).toContain('too many new people');
        expect(q.cast[0]).toEqual({ name: 'Rilla', role: 'who nursed Alex', status: 'new' });
        // With new characters off, an unnamed person may take part but gets no invented name.
        const [r] = judge([plan({ ...source, cast: [cast[0]] })], { looseEnds, settings: tuned({ newcomers: 'none' }) });
        expect(r).toMatchObject({ rejected: '', cast: [{ name: '', as: 'the stablehand', status: 'unnamed' }] });
        // A tracker entry counts too, also when a plan calls that person something else.
        expect(judge([plan({ cast: [{ name: 'Rilla', as: 'the stablehand' }] })], { people: { n_1: { name: 'Stablehand' } } })[0].cast[0].status).toBe('unnamed');
    });

    it('does not count someone from the character card as new', () => {
        const cast = [{ name: 'Captain Ilse', role: 'the harbor captain' }];
        const settings = tuned({ newcomers: 'none' });
        expect(judge([plan({ cast })], { settings })[0].rejected).toContain('not in the story yet');
        expect(judge([plan({ cast })], { settings, storyContext: 'Main card (Harbor):\nCaptain Ilse runs the harbor.' })[0]).toMatchObject({ rejected: '', cast: [{ status: 'mentioned' }] });
    });

    it('reads hints with their open question, and marks a hidden record the plan has to hold back', () => {
        const hints = [{ text: 'Tomas pays in new coins.', question: 'where the coins came from', needs: 'Tomas' }, 'Tomas is late.', 'Tomas is late.', { question: 'nothing to see' }];
        const id = (text) => ENDS.records.find(r => r.text === text).id;
        const [p] = judge([plan({ hints, factFrom: id('Owes money to a buyer') })]);
        expect(p.hints).toEqual([hints[0], { text: 'Tomas is late.', question: '', needs: '' }]);
        expect(p.hold).toBe('Owes money to a buyer');
        // The player already knows an open thread, and a message is on the page.
        expect(judge([plan({ factFrom: id('Who warned the harbor guard?') })])[0].hold).toBe('');
        expect(judge([plan({ factFrom: 'M41' })])[0].hold).toBe('');
    });

    it('reads a rewrite, and gives up on one without hints', () => {
        expect(readPlanRewrite('{"fits": false}')).toEqual({ fits: false });
        expect(readPlanRewrite('{"hints": []}')).toBe(null);
        expect(readPlanRewrite('nope')).toBe(null);
        expect(readPlanRewrite('{"hints": ["A"], "routes": ["only one"]}')).toMatchObject({ hints: [{ text: 'A' }], routes: [] });
    });

    it('survives junk from the model', () => {
        expect(judge(null)).toEqual([]);
        expect(judge(['x', null, 5])).toEqual([]);
        expect(judge([{ cast: 'x', hints: 'y', routes: null }])[0].rejected).not.toBe('');
    });

    it('matches quotes loosely, also in scripts without spaces', () => {
        expect(quoteMatches('"The raid, at the north pier" yes', MESSAGES[1].text)).toBe(true);
        expect(quoteMatches('Tomas nods, the raid at a pier', MESSAGES[1].text)).toBe(true);
        expect(quoteMatches('北の桟橋の襲撃', '彼は北の桟橋の襲撃を知っていた。')).toBe(true);
        expect(quoteMatches('', 'text')).toBe(false);
    });
});

describe('tuning', () => {
    const drawMany = (planning, lastKind = '') => Array.from({ length: 60 }, () => drawPlanKinds(tuned(planning), lastKind));
    const system = (planning, kinds) => buildPlanDraftMessages({ looseEnds: ENDS, userName: 'Alex', settings: tuned(planning), kinds })[0].content;

    it('falls back to the defaults on missing or broken settings', () => {
        expect(resolvePlanningConfig({})).toMatchObject({ boldness: 'balanced', newcomers: 'named', wishes: '' });
        expect(tuned({ boldness: 'x', newcomers: 5, kinds: { threat: 'sometimes', romance: 'often' } })).toMatchObject({ boldness: 'balanced', newcomers: 'named', kinds: { threat: 'normal', romance: 'often' } });
        expect(createDefaultConfig('lite_rp').planning.boldness).toBe('balanced');
    });

    it('draws varied kinds, never one that is off and rarely without one set to often', () => {
        const draws = drawMany({ kinds: { threat: 'never', romance: 'often' } }, 'mystery');
        expect(draws.every(d => d.length === 5 && new Set(d).size === 5)).toBe(true);
        expect(draws.flat()).not.toContain('threat');
        expect(draws.flat()).not.toContain('mystery');
        expect(new Set(draws.flat()).size).toBe(7);
        expect(draws.filter(d => d.includes('romance')).length).toBeGreaterThan(45);
    });

    it('still works with only a few kinds on, and offers none when all are off', () => {
        const only = (...on) => ({ kinds: Object.fromEntries(Object.keys(PLAN_KINDS).map(k => [k, on.includes(k) ? 'normal' : 'never'])) });
        expect(drawPlanKinds(tuned(only('romance', 'secret')), 'romance')).toEqual(['romance', 'secret']);
        expect(drawPlanKinds(tuned(only()))).toEqual([]);
        const twice = judge([plan({ kind: 'secret' }), plan({ kind: 'secret' }), plan({ kind: 'threat' })], { kinds: ['romance', 'secret'], settings: tuned(only('romance', 'secret')) });
        expect(twice.map(p => p.rejected)).toEqual(['', '', 'A kind you turned off']);
        expect(system(only('romance', 'secret'), ['romance', 'secret'])).not.toContain('different kind');
    });

    it('asks for bolder or quieter plans, and for the kinds and wishes the player named', () => {
        expect(system({ boldness: 'bold' })).toContain('All 3 plans are bold');
        expect(system({ boldness: 'balanced' })).toContain('At least 1 of the 3 plans is bold');
        expect(system({ boldness: 'quiet' })).toContain('low-key');
        expect(system({ boldness: 'quiet' })).not.toContain('cult has been');
        expect(system({ kinds: { romance: 'often' } }, ['romance', 'threat', 'comfort'])).toContain('wants to see more of: romance');
        expect(system({ kinds: { romance: 'often' } }, ['mystery', 'threat', 'comfort'])).not.toContain('wants to see more');
        const [, user] = buildPlanDraftMessages({ looseEnds: ENDS, settings: tuned({ wishes: ' a rival for Tomas ' }) });
        expect(user.content).toMatch(/WOULD LIKE TO SEE.*\na rival for Tomas$/);
    });

    it('limits new people by the settings', () => {
        const two = [plan({ cast: [{ name: 'Viktor Crane', role: 'the buyer' }, { name: 'The Pale Tide', role: 'a cult' }] })];
        expect(judge(two)[0].rejected).toBe('');
        expect(judge(two, { settings: tuned({ boldness: 'quiet' }) })[0].rejected).toContain('too many new people');
        expect(judge([plan()], { settings: tuned({ newcomers: 'none' }) })[0].rejected).toContain('not in the story yet');
        expect(system({ newcomers: 'none' })).toContain('only people who are already in the story');
        expect(system({ newcomers: 'role' })).toContain('with an empty name');
        expect(system({ newcomers: 'named' })).toMatch(/is not new: put the words .* give them a name.* fits this world/);
        for (const newcomers of ['role', 'none']) expect(system({ newcomers })).toMatch(/is not new: put the words .* leave the name empty/);
    });
});

describe('rule check', () => {
    const noul = (n) => ({ type: 'noul', noul: n });
    it('asks only about plans that are still standing', () => {
        const judged = judge([plan(), plan({ kind: 'threat', source: 'M99' })]);
        const { questions, state } = buildPlanCheckRequest(judged, { userName: 'Alex' });
        expect(Object.keys(questions)).toEqual(['railroad__p1', 'ends__p1', 'harsh__p1', 'leak__p1']);
        // The ways in say what the player could do, so the check would take them for decisions.
        expect(state.plans.p1.routes).toBeUndefined();
        expect(Object.keys(state.plans)).toEqual(['p1']);
    });

    it('rejects railroading, a harsh first move, and anything it could not check', () => {
        const judged = judge([plan(), plan({ kind: 'threat' }), plan({ kind: 'mystery' })]);
        const out = applyPlanCheck(judged, {
            railroad__p1: noul(0.9), harsh__p1: noul(0),
            railroad__p2: noul(0.1), harsh__p2: noul(0.8),
        });
        expect(out.map(p => p.rejected)).toEqual(['Decides for the player', 'The first move goes too far', 'Could not be checked']);
        const [leaky] = applyPlanCheck(judge([plan()]), { railroad__p1: noul(0), harsh__p1: noul(0), leak__p1: noul(0.9) });
        expect(leaky.rejected).toBe('A hint gives the secret away');
        const [ending] = applyPlanCheck(judge([plan()]), { railroad__p1: noul(0.65), ends__p1: noul(0.8), harsh__p1: noul(0) });
        expect(ending.rejected).toBe('Already decides how it ends');
        const [namesPlayer] = applyPlanCheck(judge([plan()]), { railroad__p1: noul(0.65), ends__p1: noul(0.3), harsh__p1: noul(0), leak__p1: noul(0.4) });
        expect(namesPlayer.rejected).toBe('');
    });
});

describe('characters from the Library', () => {
    const lib = (name, over = {}) => createLibraryCharacterRecord({ id: `c_${name}`, name, personality: 'polite', role: 'merchant', ...over });
    const names = (library, opts = {}) => castableCharacters(library, { state: STATE, userName: 'Alex', rng: () => 0.5, ...opts }).map(c => c.name);

    it('offers only those who could be new here', () => {
        const all = [lib('Corvin Hale'), lib('New Character', { personality: '' }), lib('Tomas'), lib('T.', { aliases: ['Tomas'] }), lib('Alex'), lib('Ines'), lib('Mirel Oake')];
        expect(names(all, { taken: ['c_Ines'], storyText: 'Old Mirel Oake watches.' })).toEqual(['Corvin Hale']);
        expect(names([])).toEqual([]);
        expect(castableCharacters([lib('Corvin Hale', { gender: 'man', age: '40' })])).toEqual([{ id: 'L1', libraryId: 'c_Corvin Hale', name: 'Corvin Hale', age: '40', about: 'man, age 40; merchant; polite' }]);
    });

    it('puts the ones the player asks for first when there are many', () => {
        const many = Array.from({ length: 30 }, (_, i) => lib(`Person${i} Smith`));
        expect(names(many)).toHaveLength(12);
        expect(names(many, { wishes: 'I want person27 to show up' })[0]).toBe('Person27 Smith');
    });

    const library = castableCharacters([lib('Corvin Hale', { age: '40' }), lib('Pip', { age: '15' })], { rng: () => 0.5 });
    const cast = (...people) => [{ name: 'Tomas', role: 'the fixer' }, ...people];

    it('shows them to the planner only when there are some, as strongly as the setting says', () => {
        const text = (opts) => buildPlanDraftMessages({ looseEnds: ENDS, userName: 'Alex', ...opts }).map(m => m.content).join('\n');
        expect(text({})).not.toMatch(/ready-made|"library"/i);
        expect(text({ library })).toContain('[L1] Corvin Hale: age 40; merchant; polite');
        expect(text({ library })).toContain('Do not force it');
        expect(text({ library, settings: tuned({ library: 'prefer' }) })).toContain('at least 1 of the plans');
    });

    it('recognizes them by id or by name, and counts them as new people', () => {
        const by = (c) => judge([plan({ cast: cast(c) })], { library })[0];
        const hale = { name: 'Corvin Hale', role: 'the buyer', status: 'library', libraryId: 'c_Corvin Hale' };
        expect(by({ name: 'Corvin', role: 'the buyer', library: 'L1' }).cast[1]).toEqual(hale);
        expect(by({ name: '', role: 'the buyer', library: '[l1]' }).cast[1]).toEqual(hale);
        expect(by({ name: 'corvin hale', role: 'the buyer' }).cast[1]).toEqual(hale);
        expect(by({ name: 'Osk', role: 'the buyer', library: 'L9' }).cast[1].status).toBe('new');
        // An id that belongs to somebody else than the name says.
        expect(by({ name: 'Corvin Hale', role: 'the buyer', library: 'L2' }).cast[1]).toEqual(hale);
        expect(by({ name: 'Osk', role: 'the buyer', library: 'L1' }).cast[1]).toEqual({ name: 'Osk', role: 'the buyer', status: 'new' });
        const three = cast({ library: 'L1', role: 'a' }, { library: 'L2', role: 'b' }, { name: 'Osk', role: 'c' });
        expect(judge([plan({ cast: three })], { library })[0].rejected).toContain('new people');
    });

    it('never puts someone under age in a love plan', () => {
        const kids = (over) => judge([plan({ cast: cast({ library: 'L2', role: 'an admirer' }), ...over })], { library })[0].rejected;
        expect(kids({ kind: 'romance' })).toContain('under age');
        expect(kids({ kind: 'threat' })).toBe('');
    });

    it('fills in the record the Clerk made, and later only adds what was held back', () => {
        const apply = (state, delta, source = 'clerk') => npcsModule.apply(state, delta, { seq: 1, source, userNames: [], prose: '', config: createDefaultConfig('narrative_adventure') }).state;
        const open = { name: 'Corvin Hale', role: 'wine trader', personality: 'polite', sections: { likes: ['wine'] }, sourceCard: { libraryId: 'c1', mode: 'fit' } };
        const thin = apply(npcsModule.empty(), { create: [{ name: 'Corvin Hale', role: 'stranger', appearance: 'grey coat' }] });
        const one = apply(thin, { adopt: [open] }, 'plan_cast');
        const [rec] = Object.values(one.records);
        expect(Object.values(one.records)).toHaveLength(1);
        expect(rec).toMatchObject({ role: 'wine trader', personality: 'polite', appearance: 'grey coat', agenda: '', secrets: [] });
        rec.role = 'smuggler';
        const full = apply(one, { adopt: [{ ...open, agenda: 'Buy the plans', secrets: ['Works for the mayor'], sections: { likes: ['x'], goals: ['get rich'] } }] }, 'plan_cast');
        expect(Object.values(full.records)[0]).toMatchObject({ role: 'smuggler', agenda: 'Buy the plans', secrets: ['Works for the mayor'], sections: { likes: ['wine'], goals: ['get rich'] } });
        expect(Object.values(apply(npcsModule.empty(), { adopt: [open] }).records)).toHaveLength(0); // the Clerk may not
        expect(Object.values(apply({ ...npcsModule.empty(), ignoredNames: ['corvin hale'] }, { adopt: [open] }, 'plan_cast').records)).toHaveLength(0);
    });
});

describe('what a waiting plan grew from', () => {
    const holds = (source, over = {}) => sourceHolds({ source }, { config: ALL_ON, state: STATE, messages: ['I tell Tomas we were hit.'], ...over });

    it('goes once it was resolved, revealed or deleted', () => {
        expect(holds({ type: 'open thread', quote: 'Who warned the harbor guard?' })).toBe(true);
        expect(holds({ type: 'open thread', quote: 'Who warned the guard at the harbor about us?' })).toBe(true);
        expect(holds({ type: 'open thread', quote: 'Where the brass key fits' })).toBe(false);
        expect(holds({ type: 'hidden truth', quote: 'The mayor owns the warehouse.' })).toBe(true);
        expect(holds({ type: 'hidden truth', quote: 'Old news.' })).toBe(false);
        expect(holds({ type: 'secret', who: 'Tomas', quote: 'Owes money' })).toBe(true);
        expect(holds({ type: 'agenda', who: 'Nobody Here', quote: 'x' })).toBe(false);
        expect(holds({ type: 'player', quote: 'we were hit' })).toBe(true);
        expect(holds({ type: 'story', quote: 'The raid at the north pier' })).toBe(false);
    });

    it('is not checked when the list it came from forgets things by itself, or is off', () => {
        for (const type of ['story seed', 'faction goal', 'happened off-screen', 'unexplained detail', undefined]) expect(holds({ type, quote: 'long forgotten' })).toBe(true);
        expect(sourceHolds({}, {})).toBe(true);
        expect(holds({ type: 'open thread', quote: 'gone' }, { config: { modules: {} } })).toBe(true);
        expect(holds({ type: 'hidden truth', quote: 'gone' }, { config: { modules: {} } })).toBe(true);
    });
});

describe('module state', () => {
    const batch = (id, kind, pick = 'p1') => ({ draft: { id, at: 3, pick, plans: [{ id: 'p1', kind, purpose: `${id} purpose` }] } });
    const run = (...deltas) => deltas.reduce((s, d) => planningModule.apply(s, d).state, planningModule.empty());

    it('keeps the newest drafts, rates plans and knows the last picked kind', () => {
        const many = run(...Array.from({ length: 12 }, (_, i) => batch(`d${i}`, 'threat')));
        expect(many.drafts).toHaveLength(10);
        const s = run(batch('a', 'threat'), batch('b', 'comfort', ''), { rate: { draft: 'a', plan: 'p1', rating: 'yes' } }, { rate: { draft: 'b', plan: 'p1', rating: 'no' } });
        expect(ratingTally(s)).toEqual({ yes: 1, rated: 2 });
        expect(lastPickedKind(s)).toBe('threat');
        expect(ratingTally(run(batch('a', 'threat'), { rate: { draft: 'gone', plan: 'p1', rating: 'yes' } }))).toEqual({ yes: 0, rated: 0 });
    });

    it('leaves the last picked kind out of the next draft request', () => {
        const [sys] = buildPlanDraftMessages({ looseEnds: ENDS, userName: 'Alex', kinds: ['mystery', 'comfort', 'secret'] });
        expect(sys.content).not.toContain('threat');
        expect(sys.content).toContain('comfort');
    });

    it('is off in every preset', () => {
        for (const id of Object.keys(BLUEPRINTS)) expect(blueprintModules(id).planning).toBe(false);
    });
});

// ── With the runtime ───────────────────────────────────────────────────────

let rt;
let answers;
const emit = async (evt, ...args) => { for (const fn of stMocks.listeners.get(evt) || []) await fn(...args); };
const drafts = () => rt.store.getState('planning').drafts;
const SECRET = 'Tomas sells the crew';
const jobs = () => rt.clerk.getPromptLog().map(e => e.job);
const reply = (mes) => ({ is_user: false, name: 'Harbor', mes, swipe_id: 0, swipes: [mes] });

function useModel({ plans = [plan(), plan({ kind: 'threat' }), plan({ kind: 'mystery' })], check = {} } = {}) {
    answers = { check };
    stMocks.sendLlmRequest.mockImplementation(async ({ messages }) => {
        const text = messages.map(m => m.content).join('\n');
        if (text.includes('You plan later beats')) return JSON.stringify({ plans });
        if (text.includes('railroad__')) {
            const out = {};
            for (const p of ['p1', 'p2', 'p3']) { out[`railroad__${p}`] = 0.05; out[`harsh__${p}`] = 0.05; }
            return JSON.stringify({ ...out, fit: { type: 'choice', choice: 'p2' }, ...answers.check });
        }
        return '{}';
    });
}
async function generate() {
    await emit('generation_started', 'normal', {}, false);
    await window.gameFrameworkInterceptor([], 0, null, 'normal');
    const data = { chat: [{ role: 'user', content: 'x' }], dryRun: false };
    await emit('chat_completion_prompt_ready', data);
    return data.chat.map(m => m.content).join('\n');
}

beforeEach(() => {
    vi.stubGlobal('window', globalThis.window || {});
    stMocks.listeners.clear();
    stMocks.meta = {};
    stMocks.chatId = 'plans-chat';
    stMocks.chat = [
        reply('The harbor is quiet.'),
        { is_user: true, name: 'Alex', mes: 'I walk in.' }, reply('Tomas waves you over.'),
        { is_user: true, name: 'Alex', mes: 'I tell Tomas we were hit.' },
        reply('<think>plan</think>Tomas nods. "The raid at the north pier, yes." <choices><button>Accuse him</button></choices>'),
        { is_user: true, name: 'Alex', mes: 'I say nothing.' }, reply('NEWEST REPLY'),
    ];
    stMocks.sendLlmRequest.mockReset();
    const cfg = createDefaultConfig('narrative_adventure');
    cfg.modules.planning = true;
    cfg.modules.lorebookAgent = false;
    Object.assign(getSettingsRoot(), { globalConfig: cfg, charConfigs: {}, tabScopes: {} });
    rt = createGameFrameworkRuntime({ uiCallbacks: {} });
    rt.wireEvents();
    useModel({ plans: [plan({ source: 'M4' }), plan({ source: 'M4', kind: 'threat' }), plan({ source: 'M4', kind: 'mystery' })] });
});

describe('planner', () => {
    it('drafts, checks and picks one plan', async () => {
        expect(await rt.plans.draft()).toEqual({ ok: true, plans: 3, picked: true, cutOff: false });
        const [d] = drafts();
        expect(d.plans.map(p => p.rejected)).toEqual(['', '', '']);
        expect(d.pick).toBe('p2');
        expect(d.at).toBe(5);
    });

    it('reads up to the player\'s last message, without thinking or untaken choices', async () => {
        await rt.plans.draft();
        const sent = stMocks.sendLlmRequest.mock.calls[0][0].messages.map(m => m.content).join('\n');
        expect(sent).toContain('[M5] Alex: I say nothing.');
        expect(sent).toContain('north pier');
        expect(sent).not.toContain('NEWEST REPLY');
        expect(sent).not.toContain('Accuse him');
        expect(sent).not.toContain('<think>');
    });

    it('sends nothing about a plan to the narrator, the Clerk or the companion', async () => {
        const before = await generate();
        await rt.plans.draft();
        stMocks.sendLlmRequest.mockClear();
        stMocks.chat.push({ is_user: true, name: 'Alex', mes: 'I sit down.' });
        const after = await generate();
        stMocks.chat.push(reply('You sit.'));
        await emit('message_received', stMocks.chat.length - 1, 'normal');
        await emit('generation_ended');
        await rt.clerk.waitForPendingClerk();
        const background = JSON.stringify(stMocks.sendLlmRequest.mock.calls);
        const companion = JSON.stringify(buildCompanionMessages({ question: 'What next?', state: rt.store.getAllState(), config: rt.getConfig() }));
        expect(stMocks.sendLlmRequest).toHaveBeenCalled();
        for (const text of [after, background, companion]) {
            expect(text).not.toContain(SECRET);
            expect(text).not.toContain('knocks and asks');
        }
        expect(after).toBe(before);
    });

    it('keeps a draft when the newest reply is swiped, and drops it with the message it hangs on', async () => {
        await rt.plans.draft();
        const last = stMocks.chat.at(-1);
        last.swipes.push('Other'); last.swipe_id = 1; last.mes = 'Other';
        await emit('message_swiped', stMocks.chat.length - 1);
        expect(drafts()).toHaveLength(1);
        stMocks.chat.splice(5);
        await emit('message_deleted', stMocks.chat.length);
        expect(drafts()).toHaveLength(0);
    });

    it('keeps every draft made on the same message, and does not repeat the last kind', async () => {
        await rt.plans.draft();
        expect(drafts()[0].plans[1].kind).toBe('threat');
        await rt.plans.draft();
        expect(drafts()).toHaveLength(2);
        expect(drafts()[1].plans[1].rejected).toContain('last pick');
        expect(drafts()[1].pick).not.toBe('p2');
    });

    it('picks nothing when the check fails or every plan breaks a rule', async () => {
        useModel({ plans: [plan({ source: 'M4' })], check: { railroad__p1: 0.95 } });
        expect(await rt.plans.draft()).toMatchObject({ ok: true, picked: false });
        stMocks.sendLlmRequest.mockImplementation(async ({ messages }) => {
            if (messages[0].content.includes('You plan later beats')) return JSON.stringify({ plans: [plan({ source: 'M4' })] });
            throw new Error('offline');
        });
        expect(await rt.plans.draft()).toMatchObject({ ok: true, picked: false });
        expect(drafts()[1].plans[0].rejected).toBe('Could not be checked');
    });

    it('reports a failed or unreadable answer without storing anything', async () => {
        stMocks.sendLlmRequest.mockResolvedValue('Sorry, I cannot do that.');
        expect((await rt.plans.draft()).error).toContain('could not be read');
        stMocks.sendLlmRequest.mockRejectedValue(new Error('offline'));
        expect((await rt.plans.draft()).error).toContain('offline');
        expect(rt.plans.isBusy()).toBe(false);
        expect(drafts()).toHaveLength(0);
    });

    it('keeps the finished plans of an answer that was cut off', async () => {
        const full = JSON.stringify({ plans: [plan({ source: 'M4' }), plan({ source: 'M4', kind: 'threat' }), plan({ source: 'M4', kind: 'mystery' })] }, null, 2);
        const check = stMocks.sendLlmRequest.getMockImplementation();
        const answerWith = (text) => stMocks.sendLlmRequest.mockImplementation(async (req) => (req.messages[0].content.includes('You plan later beats') ? text : check(req)));
        answerWith(full.slice(0, Math.floor(full.length * 0.9)));
        expect(await rt.plans.draft()).toMatchObject({ ok: true, plans: 2, cutOff: true });
        expect(drafts()[0].plans.map(p => p.kind)).toEqual(readPlanDraft(full).plans.slice(0, 2).map(p => p.kind));

        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        for (const text of [full.slice(0, 200), '', `<think>Maybe ${full}`.slice(0, -5)]) {
            answerWith(text);
            expect((await rt.plans.draft()).error).toContain('stopped before a plan was finished');
        }
        warn.mockRestore();
        expect(drafts()).toHaveLength(1);
    });

    it('follows the settings, and says so when every kind is off', async () => {
        const planning = getSettingsRoot().globalConfig.planning;
        planning.kinds = Object.fromEntries(Object.keys(PLAN_KINDS).map(k => [k, 'never']));
        expect((await rt.plans.draft()).error).toContain('No kind of plan is left');
        expect(stMocks.sendLlmRequest).not.toHaveBeenCalled();
        Object.assign(planning, { kinds: { threat: 'never' }, boldness: 'bold', wishes: 'a storm' });
        expect(await rt.plans.draft()).toMatchObject({ ok: true, plans: 3 });
        const sent = stMocks.sendLlmRequest.mock.calls[0][0].messages.map(m => m.content).join('\n');
        expect(sent).toContain('All 3 plans are bold');
        expect(sent).toContain('a storm');
        expect(drafts()[0].plans[1].rejected).toBe('A kind you turned off');
    });

    it('leaves room for thinking, and uses the usual limit when the model refuses that much', async () => {
        await rt.plans.draft();
        const limits = () => stMocks.sendLlmRequest.mock.calls.map(c => c[0].maxTokens);
        expect(limits()).toEqual([32000, 8000]);

        const answer = stMocks.sendLlmRequest.getMockImplementation();
        stMocks.sendLlmRequest.mockClear();
        stMocks.sendLlmRequest.mockImplementation(async (req) => {
            if (req.maxTokens > 8192) throw new Error('max_tokens is too large');
            return answer(req);
        });
        expect((await rt.plans.draft()).ok).toBe(true);
        expect(limits()).toEqual([32000, 16000, 4000, 8000]);
    });

    it('throws the draft away when the chat changed meanwhile', async () => {
        stMocks.sendLlmRequest.mockImplementation(async () => { stMocks.chatId = 'other-chat'; return JSON.stringify({ plans: [plan({ source: 'M4' })] }); });
        expect(await rt.plans.draft()).toEqual({ ok: false, cancelled: true });
        expect(drafts()).toHaveLength(0);
    });

    it('does nothing while the module is off or the story has not started', async () => {
        getSettingsRoot().globalConfig.modules.planning = false;
        expect((await rt.plans.draft()).ok).toBe(false);
        getSettingsRoot().globalConfig.modules.planning = true;
        stMocks.chat.splice(2);
        expect((await rt.plans.draft()).error).toContain('too few loose ends');
        stMocks.chat.splice(1);
        expect((await rt.plans.draft()).error).toContain('Send a message first');
        expect(stMocks.sendLlmRequest).not.toHaveBeenCalled();
    });

    it('marks its prompts as spoilers in the prompt log', async () => {
        await rt.plans.draft();
        expect(jobs()).toEqual(['plan_check', 'plan_draft']);
        expect(rt.clerk.getPromptLog().every(isPlanLog)).toBe(true);
        expect(isPlanLog({ job: 'clerk_turn (#4)', messages: [{ content: 'state' }] })).toBe(false);
    });
});

describe('a running plan', () => {
    const HINT = 'Tomas pays in new coins.';
    const HINT_2 = 'A stranger waits outside.';
    const story = (over = {}) => plan({
        source: 'M4',
        want: 'Tomas wants out.',
        hints: [{ text: HINT, question: 'where the coins came from', needs: '' }, { text: HINT_2, question: 'who the stranger is', needs: '' }],
        ...over,
    });
    let verdicts; // what the checks answer, by question
    let clerk; // the Clerk's report
    let requests; // texts sent to background models
    const run = () => rt.store.getState('planning').run;
    const planning = () => rt.store.getState('planning');
    const asked = (key) => requests.filter(t => t.includes(`"${key}"`)).length;
    const planCalls = (text) => requests.filter(t => t.includes(text)).length;
    const idle = async () => { for (let i = 0; i < 5; i++) { await rt.clerk.waitForPendingClerk(); await new Promise(r => setTimeout(r, 0)); } };

    function useStory({ decisions = true, plans = [story()] } = {}) {
        verdicts = {};
        clerk = {};
        requests = [];
        const cfg = getSettingsRoot().globalConfig;
        cfg.decisions = { ...cfg.decisions, enabled: decisions, mode: 'hybrid', apiKey: '', tasks: {} };
        stMocks.sendLlmRequest.mockImplementation(async ({ messages }) => {
            const text = messages.map(m => m.content).join('\n');
            requests.push(text);
            if (text.includes('You plan later beats')) return JSON.stringify({ plans: typeof plans === 'function' ? plans() : plans });
            if (text.includes('You keep a plan')) return JSON.stringify({ hints: [{ text: 'A new hint.' }], routes: ['a', 'b'] });
            if (text.includes('railroad__')) return JSON.stringify({ railroad__p1: 0.05, harsh__p1: 0.05, leak__p1: 0.05 });
            if (text.includes('structured Decision Engine')) return JSON.stringify({ answers: verdicts });
            return JSON.stringify(clerk);
        });
    }
    /** What the narrator gets when a reply is generated. */
    async function prompt(type = 'normal') {
        await emit('generation_started', type, {}, false);
        await window.gameFrameworkInterceptor([], 0, null, type);
        const data = { chat: [{ role: 'user', content: 'x' }], dryRun: false };
        await emit('chat_completion_prompt_ready', data);
        return data.chat.map(m => m.content).join('\n');
    }
    async function answer(mes, type = 'normal') {
        if (type === 'normal') stMocks.chat.push(reply(mes));
        else if (type === 'continue') stMocks.chat.at(-1).mes += mes;
        else stMocks.chat.at(-1).mes = mes;
        await emit('message_received', stMocks.chat.length - 1, type);
        await emit('generation_ended');
        await idle();
    }
    async function turn(mine, theirs, { before = {}, after = {}, report = {} } = {}) {
        stMocks.chat.push({ is_user: true, name: 'Alex', mes: mine });
        verdicts = before;
        const text = await prompt();
        verdicts = after;
        clerk = report;
        await answer(theirs);
        return text;
    }
    /** ST moves to the new swipe first, then generates it. */
    async function swipe(theirs, { before = {}, after = {} } = {}) {
        const last = stMocks.chat.at(-1);
        last.swipes = [...last.swipes, ''];
        last.swipe_id = last.swipes.length - 1;
        last.mes = '';
        await emit('message_swiped', stMocks.chat.length - 1);
        verdicts = before;
        const text = await prompt('swipe');
        verdicts = after;
        last.swipes[last.swipe_id] = theirs;
        await answer(theirs, 'swipe');
        return text;
    }
    const shown = { after: { plan__shown: 0.95, plan__broken: 0.05 } };

    it('drafts by itself, starts after the next reply, and plays through to the end', async () => {
        useStory();
        expect(await turn('Hello.', 'He nods.')).not.toContain(HINT);
        expect(drafts()).toHaveLength(1);
        expect(run()).toBe(null);
        await turn('I wait.', 'Rain falls.');
        expect(run().phase).toBe('hinting');

        const first = await turn('I order a drink.', 'Tomas pays with shiny coins.', shown);
        expect(first).toContain(HINT);
        for (const hidden of [SECRET, HINT_2, 'Tomas wants out', 'knocks and asks']) expect(first).not.toContain(hidden);

        const second = await turn('Nice coins, Tomas. Where from?', 'He freezes.', { before: { plan__route: 0.9, plan__reaction: { type: 'choice', choice: 'follows' } } });
        expect(second).toContain(SECRET);
        expect(run().phase).toBe('open');
        expect(asked('plan__resolved')).toBe(0);
        await turn('Tell me.', 'He tells you.', { after: { plan__resolved: 0.9 } });
        expect(planning()).toMatchObject({ run: null, rest: 5, closed: [{ reason: 'done' }] });
        expect(await turn('I leave.', 'The door shuts.')).not.toContain('<Story_Note>');
        expect(planCalls('You plan later beats')).toBe(1);
    });

    /** A plan that has just started. */
    async function begin(opts) {
        useStory(opts);
        await rt.plans.draft();
        rt.plans.use(drafts()[0].id, 'p1');
        requests.length = 0;
    }

    it('makes the first move once, at a natural break, and lets the player end it', async () => {
        const MOVE = 'The buyer knocks and asks for Tomas by name.';
        await begin({ plans: [story({ hints: [{ text: HINT, question: 'where the coins came from', needs: '' }] })] });
        await turn('I sit.', 'New coins on the bar.', shown);
        for (let i = 0; i < 6; i++) expect(await turn('I talk to Mirel.', 'She talks.', { before: { plan__route: 0.05, plan__pause: 0.95, plan__busy: 0.05 } })).not.toContain(MOVE);
        expect(asked('plan__pause')).toBe(0);
        expect(await turn('I haggle with Mirel.', 'She haggles.', { before: { plan__pause: 0.9, plan__busy: 0.8 } })).not.toContain(MOVE);
        const text = await turn('I rest until evening.', 'Someone knocks: a man, asking for Tomas.', { before: { plan__pause: 0.9, plan__busy: 0.05 }, ...shown });
        expect(text).toContain(MOVE);
        expect(text).not.toContain(SECRET);
        expect(run().phase).toBe('offered');

        // A swipe takes the visitor back and lets the new reply bring them.
        expect(await swipe('Rain falls.', { after: { plan__shown: 0.1 } })).toContain(MOVE);
        expect(run()).toMatchObject({ phase: 'ready', moveTries: 1 });
        stMocks.chat.at(-1).swipe_id = 0;
        await emit('message_swiped', stMocks.chat.length - 1);
        expect(run().phase).toBe('offered');

        const goodbye = await turn('"He is not here." I shut the door.', 'Steps fade away.', { before: { plan__reaction: { type: 'choice', choice: 'away' } } });
        expect(goodbye).toContain(`Alex turned this away: ${MOVE}`);
        expect(planning()).toMatchObject({ run: null, closed: [{ reason: 'refused' }] });
        expect(rt.store.getState('notebook').truths).toHaveLength(0);
        expect(await turn('I wait.', 'Night comes.', { before: { plan__pause: 0.95, plan__busy: 0.05 } })).toContain('Nobody comes back about it');
        await turn('I sleep.', 'Morning comes.');
        expect(await turn('I get up.', 'Gulls cry.')).not.toContain('<Story_Note>');
    });

    it('forgets a hint with the reply that was swiped away, and offers it again', async () => {
        await begin();
        await turn('I sit.', 'New coins on the bar.', shown);
        expect(run().hints[0].state).toBe('shown');
        const again = await swipe('Nothing special.', { after: { plan__shown: 0.1 } });
        expect(again).toContain(HINT);
        expect(run()).toMatchObject({ tries: 1, replies: 1 });
        expect(run().hints[0].state).toBe('');
        stMocks.chat.at(-1).swipe_id = 0;
        await emit('message_swiped', stMocks.chat.length - 1);
        expect(run().hints[0].state).toBe('shown');
    });

    it('keeps what it read into the player\'s message when the reply is swiped, and asks anew after an edit', async () => {
        await begin();
        await turn('I sit.', 'New coins.', shown);
        await turn('Where are those from?', 'He shrugs.', { before: { plan__route: 0.9 } });
        expect(asked('plan__route')).toBe(1);
        expect(await swipe('He looks away.')).toContain(SECRET);
        expect(asked('plan__route')).toBe(1);

        stMocks.chat.at(-2).mes = 'I yawn.';
        expect(await swipe('He smiles.', { before: { plan__route: 0.05 } })).not.toContain(SECRET);
        expect(asked('plan__route')).toBe(2);
        expect(run().phase).toBe('hinting');
        expect(rt.store.getState('notebook').truths).toHaveLength(0);
    });

    it('makes an invented fact a hidden truth once it opens, so the story keeps it afterwards', async () => {
        await begin();
        await turn('I sit.', 'New coins.', shown);
        await turn('Where are those from?', 'He shrugs.', { before: { plan__route: 0.9 } });
        expect(rt.store.getState('notebook').truths.map(t => t.truth)).toEqual([expect.stringContaining(SECRET)]);
        const text = await turn('Well?', 'He sighs.');
        expect(text.split(SECRET)).toHaveLength(2);
        rt.plans.drop();
        expect(await turn('Fine.', 'He leaves.')).toContain(SECRET);
    });

    it('counts a continued reply once, and never tells an impersonation or a quiet prompt', async () => {
        await begin();
        expect(await prompt('impersonate')).not.toContain('<Story_Note>');
        await turn('I sit.', 'He sits', { after: { plan__shown: 0.1 } });
        expect(run()).toMatchObject({ replies: 1, tries: 1 });
        verdicts = {};
        await prompt('continue');
        await answer(' and pays with new coins.', 'continue');
        expect(run()).toMatchObject({ replies: 1, tries: 1 });
        await window.gameFrameworkInterceptor([], 0, null, 'quiet');
        const data = { chat: [{ role: 'user', content: 'Summarize.' }], dryRun: false };
        await emit('chat_completion_prompt_ready', data);
        expect(JSON.stringify(data)).not.toContain('Story_Note');
    });

    it('runs on the Clerk alone, noticing the player one reply later', async () => {
        await begin({ decisions: false });
        expect(await turn('I sit.', 'New coins.', { report: { storyNote: { shown: true } } })).toContain(HINT);
        expect(run().hints[0].state).toBe('shown');
        const text = await turn('Where are those from?', 'He dodges.', { report: { storyNote: { route: true, turnedAway: false, answered: false } } });
        expect(text).toContain('where the coins came from');
        expect(text).not.toContain(SECRET);
        expect(run().phase).toBe('open');
        expect(requests.filter(t => t.includes('State Clerk')).every(t => !t.includes('Tomas wants out'))).toBe(true);
        expect(await turn('Tell me.', 'He does.')).toContain(SECRET);
    });

    it('starts the next plan on the newest reply when the Clerk is slower than the player', async () => {
        useStory();
        await rt.plans.draft();
        const usual = stMocks.sendLlmRequest.getMockImplementation();
        const waiting = [];
        stMocks.sendLlmRequest.mockImplementation(async (req) => {
            if (req.messages.some(m => m.content.includes('State Clerk'))) await new Promise(r => waiting.push(r));
            return usual(req);
        });
        const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0)); };
        getSettingsRoot().globalConfig.workers.sendGuardTimeoutMs = 1; // sending does not wait for it long (at least a second)
        const until = (check) => vi.waitFor(() => expect(check()).toBeTruthy());
        for (const text of ['Rain.', 'More rain.']) {
            stMocks.chat.push({ is_user: true, name: 'Alex', mes: 'I wait.' });
            await prompt();
            stMocks.chat.push(reply(text));
            await emit('message_received', stMocks.chat.length - 1, 'normal');
            await settle();
        }
        await until(() => waiting.length);
        expect(run()).toBe(null);
        waiting.shift()();
        await until(run);
        const started = rt.store.getActiveEntries('planning').find(e => e.source === 'plan_start');
        expect(started.uid).toBe(stMocks.chat.at(-1).extra.gf_uid);
        await until(() => waiting.length);
        waiting.shift()();
        await idle();
    });

    it('obeys the player\'s controls, also across swipes', async () => {
        await begin();
        rt.plans.setPaused(true);
        expect(await turn('I sit.', 'He sits.')).not.toContain('<Story_Note>');
        expect(run().replies).toBe(0);
        rt.plans.setPaused(false);
        expect(await turn('I wait.', 'He waits.')).toContain(HINT);
        rt.plans.drop({ avoidKind: true });
        expect(await swipe('He hums.')).not.toContain('<Story_Note>');
        expect(planning()).toMatchObject({ run: null, avoid: ['relationship'], closed: [{ reason: 'dropped' }] });
        for (let i = 0; i < 4; i++) await turn(`Turn ${i}`, 'Rain.');
        expect(planning().rest).toBe(1);
        expect(planCalls('You plan later beats')).toBe(0);
        await turn('More.', 'Rain.');
        const request = requests.find(t => t.includes('You plan later beats'));
        expect(request.match(/"kind": "([^"]+)"/)[1].split('|')).not.toContain('relationship');
        rt.plans.allowAllKinds();
        expect(planning().avoid).toEqual([]);
        expect(drafts().at(-1)).toMatchObject({ pick: '', plans: [{ rejected: 'A kind you turned off' }] });
    });

    it('does not try again on every reply when drafting fails or gives nothing good', async () => {
        useStory({ plans: [story({ source: 'M99' })] });
        const drafted = () => planCalls('You plan later beats');
        for (let i = 0; i < 5; i++) await turn(`Turn ${i}`, 'Rain.');
        expect(drafted()).toBe(1);
        await turn('Later', 'Rain.');
        expect(drafted()).toBe(2);

        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        useStory({ plans: () => { throw new Error('offline'); } });
        for (let i = 0; i < 8; i++) await turn(`Turn ${i}`, 'Rain.');
        expect(drafted()).toBe(3); // one failed job: the call and its two retries
        warn.mockRestore();
    });

    it('keeps the good plans it did not pick, and starts one when the first is over', async () => {
        useStory({ plans: [story(), story({ kind: 'threat', purpose: 'Someone wants the pier.', hints: [{ text: HINT_2, question: 'who', needs: '' }] })] });
        const usual = stMocks.sendLlmRequest.getMockImplementation();
        stMocks.sendLlmRequest.mockImplementation(async (req) => (req.messages.some(m => m.content.includes('railroad__')) ? JSON.stringify({ railroad__p1: 0.05, harsh__p1: 0.05, railroad__p2: 0.05, harsh__p2: 0.05, fit: { type: 'choice', choice: 'p1' } }) : usual(req)));
        await rt.plans.draft();
        expect(rt.plans.waiting().map(w => w.plan.id)).toEqual(['p1', 'p2']);
        await turn('I wait.', 'Rain.');
        expect(run().plan).toBe('p1');
        expect(rt.plans.waiting().map(w => w.plan.id)).toEqual(['p2']);
        rt.plans.drop();
        for (let i = 0; i < 5; i++) await turn(`Turn ${i}`, 'Rain.');
        expect(run().plan).toBe('p2');
        expect(planCalls('You plan later beats')).toBe(1);
        expect(await turn('I wait.', 'Rain.')).toContain(HINT_2);
        expect(rt.plans.waiting()).toEqual([]);
    });

    /** A draft that waited while the story went on without it. */
    async function waitLong() {
        useStory();
        await rt.plans.draft();
        rt.plans.setPaused(true);
        for (let i = 0; i < 11; i++) await turn(`Turn ${i}`, 'Rain.');
        rt.plans.setPaused(false);
        requests.length = 0;
    }

    it('fits a plan that waited long to the story before it starts', async () => {
        await waitLong();
        await turn('On.', 'Rain.');
        expect(planCalls('You keep a plan')).toBe(1);
        expect(run()).toMatchObject({ plan: 'p1', age: 0, hints: [{ text: 'A new hint.' }], routes: ['a', 'b'] });
        expect(await turn('On.', 'Rain.')).toContain('A new hint.');
        // Swiping the reply it started on puts it back in line.
        stMocks.chat.splice(-2);
        await emit('message_deleted', stMocks.chat.length);
        await swipe('Snow.');
        expect(planCalls('You keep a plan')).toBe(2);
    });

    it('lets a waiting plan go when the story has moved past it, and drafts new ones', async () => {
        await waitLong();
        const usual = stMocks.sendLlmRequest.getMockImplementation();
        stMocks.sendLlmRequest.mockImplementation(async (req) => (req.messages.some(m => m.content.includes('You keep a plan')) ? '{"fits": false}' : usual(req)));
        await turn('On.', 'Rain.');
        expect(run()).toBe(null);
        expect(drafts()[0].plans[0].gone).toBe(true);
        expect(rt.plans.waiting()).toEqual([]);
        await turn('On.', 'Rain.');
        expect(drafts()).toHaveLength(2);
    });

    it('starts nothing the player ruled out while it was being prepared', async () => {
        await waitLong();
        const usual = stMocks.sendLlmRequest.getMockImplementation();
        stMocks.sendLlmRequest.mockImplementation(async (req) => {
            if (req.messages.some(m => m.content.includes('You keep a plan'))) rt.plans.rate(drafts()[0].id, 'p1', 'no');
            return usual(req);
        });
        await turn('On.', 'Rain.');
        expect(run()).toBe(null);
    });

    describe('with a character from the Library', () => {
        const HALE = 'Corvin Hale tastes the wine and leaves it.';
        const withHale = () => story({ cast: [{ name: 'Tomas', role: 'the fixer' }, { name: 'Corvin Hale', role: 'the buyer', library: 'L1' }], hints: [{ text: HALE, question: 'why he came', needs: 'Corvin Hale' }] });
        const FITTED = { storyHook: 'Buys plans at the pier.', role: 'wine trader', whereToFind: 'the pier', background: 'Sold wine up the coast.', agenda: 'Buy the crew\'s plans', notes: 'Always overpays.', innerCircle: [], secrets: ['Works for the mayor'], goals: ['Own the pier'] };
        const npc = () => Object.values(rt.store.getState('npcs').records).find(r => r.name === 'Corvin Hale');
        let fit;

        beforeEach(() => {
            const root = getSettingsRoot();
            root.globalConfig.modules.npcs = true;
            root.portableNpcLibrary = [createLibraryCharacterRecord({ id: 'c1', name: 'Corvin Hale', age: '40', personality: 'polite', appearance: 'Tall, grey coat', role: 'starship broker' })];
            fit = () => JSON.stringify(FITTED);
            useStory({ plans: [withHale(), story({ kind: 'threat' })] });
            const usual = stMocks.sendLlmRequest.getMockImplementation();
            stMocks.sendLlmRequest.mockImplementation(async (req) => (req.messages[0].content.includes('Card Importer') ? (requests.push(req.messages.map(m => m.content).join('\n')), fit(req)) : usual(req)));
        });

        it('fits them into the story, shows them, and opens their file with the plan', async () => {
            await rt.plans.draft();
            expect(requests[0]).toContain('[L1] Corvin Hale');
            await turn('I wait.', 'Rain.');
            expect(requests.find(t => t.includes('Card Importer'))).toContain('the buyer');
            expect(run().cast[1]).toMatchObject({ status: 'library', card: { role: 'wine trader', notes: 'Always overpays.', hook: 'Buys plans at the pier.' } });
            expect(npc()).toBeUndefined();

            const text = await turn('I drink.', 'Corvin Hale tastes the wine.', shown);
            expect(text).toContain(HALE);
            expect(text).toContain('About Corvin Hale: wine trader. Looks: Tall, grey coat. Manner: polite.');
            for (const hidden of ['Works for the mayor', 'Own the pier', 'Buy the crew', 'Buys plans']) expect(text).not.toContain(hidden);
            expect(npc()).toMatchObject({ role: 'wine trader', agenda: '', secrets: [], sourceCard: { libraryId: 'c1', mode: 'fit' } });
            expect(JSON.stringify(npc())).not.toMatch(/mayor|Own the pier|Buy the crew|Buys plans/);

            // A swipe takes the hint and the person back. A stranger without a name gets no record yet.
            await swipe('A tall man tastes the wine.', shown);
            expect(npc()).toBeUndefined();
            stMocks.chat.at(-1).swipe_id = 0;
            await emit('message_swiped', stMocks.chat.length - 1);
            expect(npc()).toBeTruthy();

            await turn('Why are you here, Corvin?', 'He smiles.', { before: { plan__route: 0.9, plan__reaction: { type: 'choice', choice: 'follows' } } });
            expect(run().phase).toBe('open');
            expect(npc()).toMatchObject({ agenda: 'Buy the crew\'s plans', secrets: ['Works for the mayor'], hook: 'Buys plans at the pier.', sections: { goals: ['Own the pier'] } });
            // They are in the story now, so no later plan brings them in again.
            expect(rt.plans.castableCount()).toBe(0);
        });

        it('carries on with a name and a role when they cannot be fitted or are gone', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            fit = () => { throw new Error('offline'); };
            await rt.plans.draft();
            await turn('I wait.', 'Rain.');
            expect(requests.filter(t => t.includes('Card Importer'))).toHaveLength(2);
            expect(run().cast[1]).toEqual({ name: 'Corvin Hale', role: 'the buyer', status: 'new' });
            warn.mockRestore();

            getSettingsRoot().portableNpcLibrary = [];
            requests.length = 0;
            rt.plans.use(drafts()[0].id, 'p1');
            await idle();
            expect(requests).toEqual([]);
            expect(run().cast[1].status).toBe('new');
        });

        it('prepares a plan the player chose, and lets a later choice win', async () => {
            await rt.plans.draft();
            const { id } = drafts()[0];
            const waiting = [];
            fit = () => new Promise(r => waiting.push(() => r(JSON.stringify(FITTED))));
            const settle = () => new Promise(r => setTimeout(r, 0));
            rt.plans.use(id, 'p1');
            expect(rt.plans.isPreparing()).toBe(true);
            expect(run()).toBe(null);
            waiting.shift()();
            await settle();
            expect(rt.plans.isPreparing()).toBe(false);
            expect(run()).toMatchObject({ plan: 'p1', chosen: true });
            expect(run().cast[1].card).toBeTruthy();

            rt.plans.use(id, 'p1');
            planning().drafts[0].plans[1].rejected = '';
            rt.plans.use(id, 'p2');
            expect(run().plan).toBe('p2');
            waiting.shift()();
            await settle();
            expect(run().plan).toBe('p2');
        });

        it('leaves the Library alone when the settings say so', async () => {
            const cfg = getSettingsRoot().globalConfig;
            for (const planning of [{ library: 'never' }, { newcomers: 'role' }]) {
                cfg.planning = { ...cfg.planning, library: 'maybe', newcomers: 'named', ...planning };
                requests.length = 0;
                await rt.plans.draft();
                expect(requests[0]).not.toContain('READY-MADE');
            }
        });
    });

    it('lets the narrator judge who is there while World State has nobody on record', async () => {
        getSettingsRoot().globalConfig.modules.world = true;
        await begin({ plans: [story({ hints: [{ text: HINT, question: 'q', needs: 'Tomas' }] })] });
        expect(await turn('I sit.', 'He nods.')).toContain(HINT);
    });

    it('adjusts a plan whose hints do not suit the scene', async () => {
        getSettingsRoot().globalConfig.modules.world = true;
        await begin({ plans: [story({ hints: [{ text: HINT, question: 'q', needs: 'Tomas' }] })] });
        rt.store.recordUserEdit('world', { delta: { cast: { Tomas: { presence: 'offscreen' } } } });
        expect(Object.values(rt.store.getState('world').cast)).toMatchObject([{ name: 'Tomas', presence: 'offscreen' }]);
        for (let i = 0; i < 5; i++) expect(await turn(`Turn ${i}`, 'An empty street.')).not.toContain(HINT);
        expect(planCalls('You keep a plan')).toBe(1);
        expect(run()).toMatchObject({ rewrites: 1, routes: ['a', 'b'], idle: 0 });
        expect(await turn('On.', 'Rain.')).toContain('A new hint.');
    });

    it('keeps its bookkeeping and prompts out of sight', async () => {
        await begin();
        await turn('I sit.', 'New coins.', shown);
        const entries = rt.store.getActiveEntries('planning').filter(e => e.source.startsWith('plan_'));
        expect(entries.length).toBeGreaterThan(1);
        expect(JSON.stringify(entries.map(e => e.summary))).not.toMatch(/coins|Tomas|relationship/);
        const log = rt.clerk.getPromptLog();
        expect(log.filter(e => JSON.stringify(e.messages).includes(HINT)).every(isPlanLog)).toBe(true);
        expect(log.some(e => e.job === 'decisions_post_turn' && isPlanLog(e))).toBe(true);
        await turn('Hm.', 'Rain.');
        const xray = rt.computeDryRunXray();
        expect(xray.spoiler).toContain('where the coins came from');
        expect(xray.dynamicText.replace(xray.spoiler, '')).not.toContain('coins');
    });

    it('works in a chat that only has drafts from before plans could run', async () => {
        useStory();
        const root = rt.store.getRoot();
        root.checkpoint.modules.planning = { drafts: [{ id: 'old', at: 5, pick: 'p1', plans: [{ ...story(), id: 'p1', size: 'small', hints: ['An old hint.'], rejected: '' }] }] };
        rt.store.invalidateCache();
        await turn('Hello.', 'He nods.');
        expect(run().draft).toBe('old');
        expect(await turn('I sit.', 'Rain.')).toContain('An old hint.');
    });
});
