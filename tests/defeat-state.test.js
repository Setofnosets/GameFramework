import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const stMocks = vi.hoisted(() => ({
    sendDecisionsRequest: vi.fn(),
    sendLlmRequest: vi.fn(),
    executeSlashCommandsWithOptions: vi.fn(async () => ({ pipe: '/img/scene.png' })),
    meta: {},
    card: {},
    chat: [],
    tools: new Map(),
    chatId: 'settings-imp-chat',
    world_names: [],
    deleteWorldInfo: vi.fn(async () => true),
    loadWorldInfo: vi.fn(async () => null),
    saveWorldInfo: vi.fn(async () => true),
    createNewWorldInfo: vi.fn(async () => true),
    createWorldInfoEntry: vi.fn(() => ({})),
    listeners: new Map(),
    loadSelectedLorebookEntries: vi.fn(async () => []),
}));

vi.mock('../src/host/st.js', () => ({
    getContext: () => ({
        chatId: stMocks.chatId,
        chat: stMocks.chat,
        name1: 'Alex',
        chatMetadata: stMocks.meta,
        characters: [{ name: 'HeroCard', ...stMocks.card }],
        characterId: 0,
        executeSlashCommandsWithOptions: stMocks.executeSlashCommandsWithOptions,
    }),
    getActiveCharacterIdentity: () => 'char::HeroCard.png',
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
        on: (evt, fn) => {
            const arr = stMocks.listeners.get(evt) || [];
            arr.push(fn);
            stMocks.listeners.set(evt, arr);
        },
        emit: async (evt, ...args) => {
            for (const fn of stMocks.listeners.get(evt) || []) {
                await fn(...args);
            }
        },
    },
    sendDecisionsRequest: stMocks.sendDecisionsRequest,
    sendLlmRequest: stMocks.sendLlmRequest,
    world_names: stMocks.world_names,
    worldInfoModule: {},
    chat_metadata: stMocks.meta,
    loadWorldInfo: stMocks.loadWorldInfo,
    saveWorldInfo: stMocks.saveWorldInfo,
    createNewWorldInfo: stMocks.createNewWorldInfo,
    createWorldInfoEntry: stMocks.createWorldInfoEntry,
    deleteWorldInfo: stMocks.deleteWorldInfo,
    ToolManager: {
        registerFunctionTool: (t) => stMocks.tools.set(t.name, t),
        unregisterFunctionTool: (n) => stMocks.tools.delete(n),
    },
    name1: 'Alex',
}));

import { createDefaultConfig } from '../src/core/config/blueprints.js';
import { createGameFrameworkRuntime } from '../src/host/lifecycle.js';
import { getSettingsRoot } from '../src/host/storage.js';
import { defeatModule, drawOutcome, fallbackOutcomes, isPartyDown, normalizeOutcomes, pickableOutcomes, stakesHint } from '../src/modules/defeat.js';

const user = (mes) => ({ is_user: true, mes });
const reply = (mes) => ({ is_user: false, mes, swipe_id: 0, swipes: [mes] });
const MENU = { outcomes: [
    { label: 'Captured', description: 'Taken to the cells.' },
    { label: 'Robbed', description: 'The purse is gone.', enabled: false },
] };
let cfg;
let rt;

function startRuntime() {
    stMocks.listeners.clear();
    const toasts = [];
    rt = createGameFrameworkRuntime({ uiCallbacks: { onToasts: (t) => toasts.push(...t) } });
    rt.wireEvents();
    rt.toasts = toasts;
    return rt;
}
const emit = async (evt, ...args) => { for (const fn of stMocks.listeners.get(evt) || []) await fn(...args); };
const defeat = () => rt.store.getState('defeat');

/** Interceptor + prompt event, as ST runs one generation. Returns the prompt text. */
async function generate(type = 'normal') {
    await emit('generation_started', type, {}, false);
    await window.gameFrameworkInterceptor([], 0, null, type);
    const data = { chat: [{ role: 'user', content: 'x' }], dryRun: false };
    await emit('chat_completion_prompt_ready', data);
    return data.chat.map(m => m.content).join('\n');
}
async function finishReply() {
    await emit('message_received', stMocks.chat.length - 1, 'normal');
    await emit('generation_ended');
    await rt.clerk.waitForPendingClerk();
}
async function turn(userText, replyText) {
    stMocks.chat.push(user(userText));
    const prompt = await generate();
    stMocks.chat.push(reply(replyText));
    await finishReply();
    return prompt;
}
/** ST: swiping past the last swipe selects the new, still empty one before generating. */
async function swipeTo(text) {
    const msg = stMocks.chat.at(-1);
    msg.swipe_id += 1;
    await emit('message_swiped', stMocks.chat.length - 1);
    const prompt = await generate('swipe');
    msg.mes = text;
    await finishReply();
    return prompt;
}
const setHp = (hp) => rt.store.recordUserEdit('rpgSheet', { delta: { pc: { hp } }, summary: 'hp' });

beforeEach(() => {
    vi.stubGlobal('window', globalThis.window || {});
    stMocks.sendDecisionsRequest.mockReset();
    stMocks.sendLlmRequest.mockReset();
    stMocks.sendLlmRequest.mockResolvedValue('{}');
    stMocks.chat.length = 0;
    stMocks.tools.clear();
    for (const k of Object.keys(stMocks.meta)) delete stMocks.meta[k];
    stMocks.card = {};
    cfg = createDefaultConfig('full_rpg');
    cfg.combat.architect = false;
    cfg.workers.autoRunClerk = false;
    cfg.modules.lorebookAgent = false;
    cfg.decisions.enabled = false;
    const root = getSettingsRoot();
    root.globalConfig = cfg;
    root.charConfigs = {};
    root.tabScopes = {};
    startRuntime();
    stMocks.chat.push(reply('Greeting.'));
    rt.defeat.saveMenu(MENU.outcomes);
});

describe('Defeat module', () => {
    const run = (...deltas) => deltas.reduce((s, d) => defeatModule.apply(s, d).state, defeatModule.empty());
    const start = { start: { key: 'a', trigger: 'hp' } };
    const outcome = { outcome: { label: 'Captured' }, forKey: 'a' };

    it('moves from decided to aftermath to released', () => {
        expect(run(start, outcome)).toMatchObject({ active: true, phase: 'decided', outcome: { label: 'Captured' } });
        expect(run(start, outcome, { shown: true }).phase).toBe('aftermath');
        expect(run(start, outcome, { tick: true }, { tick: true }, { tick: true }).phase).toBe('aftermath');
        expect(run(start, { shown: true }, { release: { reason: 'Escaped' } })).toMatchObject({ active: false, muted: 2, lastEnded: { reason: 'Escaped' } });
    });

    it('ends the aftermath at the reply limit, and never with 0', () => {
        const ticks = (max) => Array.from({ length: 5 }, () => ({ tick: true, maxAftermath: max }));
        expect(run(start, { shown: true }, ...ticks(5)).active).toBe(false);
        expect(run(start, { shown: true }, ...ticks(0)).active).toBe(true);
    });

    it('holds a final outcome as an ended story', () => {
        const s = run(start, { outcome: { label: 'Death', final: true }, forKey: 'a' }, { shown: true }, ...Array.from({ length: 20 }, () => ({ tick: true, maxAftermath: 12 })));
        expect(s).toMatchObject({ active: true, phase: 'ended' });
    });

    it('ignores a late outcome for another defeat, and a second pick', () => {
        expect(run(start, { ...outcome, forKey: 'b' }).outcome).toBe(null);
        expect(run(start, outcome, { outcome: { label: 'Robbed' }, forKey: 'a' }).outcome.label).toBe('Captured');
    });

    it('needs every party member down, and does not count fleeing', () => {
        expect(isPartyDown({ pc: { hp: 0 } })).toBe(true);
        expect(isPartyDown({ pc: { hp: 0 }, party: { a: { hp: 4 } } })).toBe(false);
        expect(isPartyDown({ pc: { hp: 5, statuses: [{ name: 'Fled' }] } })).toBe(false);
        expect(isPartyDown({ pc: {} })).toBe(false);
    });

    it('matches built-in outcomes to the tone, and never draws a zero-weight one', () => {
        expect(fallbackOutcomes('cozy comedy').some(o => o.final)).toBe(false);
        expect(fallbackOutcomes('grimdark').some(o => o.final)).toBe(true);
        const list = normalizeOutcomes([{ label: 'A' }, { label: 'B' }]);
        for (const r of [0, 0.5, 0.999]) expect(drawOutcome(list, { probabilities: { a: 0, b: 1 } }, () => r).id).toBe('b');
        expect(drawOutcome([], null)).toBe(null);
    });

    it('lets the scene decide, except next to a list the player edited', () => {
        const ids = (source) => pickableOutcomes({ menu: { source, outcomes: normalizeOutcomes([{ label: 'A' }, { label: 'B' }]) } }).map(o => o.id);
        expect(ids('ai')).toEqual(['a', 'b', 'scene']);
        expect(ids('tone')).toEqual(['a', 'b', 'scene']);
        expect(ids('user')).toEqual(['a', 'b']);
    });

    it('reads a tone from whole words, not from words inside other words', () => {
        const labels = (t) => fallbackOutcomes(t).map(o => o.label);
        expect(labels('a necromancer in an unforgiving land')).toEqual(labels(''));
        expect(labels('pilgrims on the road')).toEqual(labels(''));
    });
});

describe('Defeat in a running chat', () => {
    it('starts at 0 HP with an allowed outcome and holds the narrator to it', async () => {
        setHp(0);
        const prompt = await turn('I fall.', 'Darkness.');
        expect(prompt).toContain('DEFEAT IS CANON');
        expect(prompt).toContain('Captured. Taken to the cells.');
        expect(prompt).toContain('no choice may be an instant escape');
        expect(stMocks.tools.has('StartTacticalCombat')).toBe(false);
        expect(rt.toasts.at(-1)).toMatchObject({ actionLabel: 'Cancel' });
    });

    it('does not come back after a cancel while the party is still down, but does the next time', async () => {
        setHp(0);
        await turn('I fall.', 'Darkness.');
        rt.toasts.at(-1).onAction();
        expect(await turn('I get up.', 'Ok.')).not.toContain('Defeat_State');
        setHp(10);
        await turn('Better.', 'Yes.');
        setHp(0);
        expect(await turn('Again.', 'No.')).toContain('DEFEAT IS CANON');
    });

    it('a lost board fight survives swipes and uses the stakes agreed before it', async () => {
        await turn('Hi', 'Hello.');
        await stMocks.tools.get('StartTacticalCombat').action({ enemies: ['Ogre'], ifDefeated: 'The bridge is lost.' });
        rt.finishCombat('surrender');
        expect(defeat()).toMatchObject({ active: true, trigger: 'surrender', outcome: { description: 'The bridge is lost.' } });
        expect(await swipeTo('Other.')).toContain('The bridge is lost.');
        expect(defeat().active).toBe(true);
    });

    it('a won fight starts nothing', () => {
        rt.startCombat({ mode: 'traditional', enemyNames: ['Ogre'], stakes: 'x' });
        rt.finishCombat('victory');
        expect(defeat().active).toBe(false);
    });

    it('respects triggers and the module switch', async () => {
        cfg.defeat.triggers.hp = false;
        setHp(0);
        await turn('I fall.', 'Darkness.');
        expect(defeat().active).toBe(false);
        cfg.modules.defeat = false;
        await turn('Hm.', 'Hm.');
        expect(rt.defeat.declare('x')).toBe(false);
        expect(stMocks.tools.get('RollTheDice')?.parameters.required ?? []).not.toContain('onFailure');
    });

    it('drafts outcomes from the story once when there is no list yet', async () => {
        rt.store.recordUserEdit('defeat', { delta: { menu: { outcomes: [] } } });
        stMocks.sendLlmRequest.mockResolvedValue('{"outcomes":[{"label":"Exiled","description":"Out of town."},{"label":"Fined","description":"Pay up."}]}');
        expect((await rt.defeat.draftOutcomes()).source).toBe('ai');
        stMocks.sendLlmRequest.mockRejectedValue(new Error('offline'));
        expect((await rt.defeat.draftOutcomes()).source).toBe('tone');
    });
});

describe('Defeat in the story', () => {
    let answers;
    beforeEach(() => {
        cfg.decisions.enabled = true;
        cfg.decisions.mode = 'direct';
        cfg.decisions.endpointUrl = 'http://local/decide';
        cfg.decisions.model = 'm';
        answers = {};
        cfg.workers.autoRunClerk = true;
        rt.clerkSeen = [];
        stMocks.sendDecisionsRequest.mockImplementation(async ({ questions }) => {
            rt.clerkSeen.push(questions);
            return { answers: Object.fromEntries(Object.keys(questions).map(k => [k, { type: questions[k].type, noul: answers[k] ?? 0 }])) };
        });
    });

    it('starts from the reply that shows it, is undone by a swipe, and is confirmed then earned', async () => {
        answers = { defeat__check: 0.95 };
        await turn('I run.', 'They pin you down.');
        expect(defeat()).toMatchObject({ active: true, trigger: 'story' });

        answers = { defeat__check: 0.1 };
        await swipeTo('You get away.');
        expect(defeat().active).toBe(false);
        stMocks.chat.at(-1).swipe_id = 0;
        await emit('message_swiped', stMocks.chat.length - 1);
        expect(defeat().active).toBe(true);

        answers = { defeat__check: 0.9 };
        expect(await turn('No!', 'The cell door shuts.')).toContain('DEFEAT IS CANON');
        expect(defeat().phase).toBe('aftermath');
        expect(await turn('I wait.', 'Days pass.')).toContain('living with the result');
        expect(defeat().active).toBe(true);
        await turn('I pick the lock.', 'You slip out.');
        expect(defeat()).toMatchObject({ active: false, lastEnded: { reason: 'Earned in the story' } });
    });

    it('is reported by the Clerk when the Decision model is off', async () => {
        cfg.decisions.enabled = false;
        stMocks.sendLlmRequest.mockResolvedValue('{"defeat":{"lost":true,"cause":"cornered by guards"},"summary":"x"}');
        await turn('I run.', 'They pin you down.');
        expect(stMocks.sendLlmRequest.mock.calls.flatMap(c => c[0].messages).map(m => m.content).join()).toContain('defeat.lost');
        expect(defeat()).toMatchObject({ active: true, trigger: 'story', cause: 'cornered by guards' });
    });
});

describe('Consequences that fit this story', () => {
    const DRAFT = '{"outcomes":[{"label":"Carried off","description":"Taken to the dragon camp."},{"label":"Marked","description":"Her clan knows the scent now."}]}';
    const SCENE = 'What this scene puts at stake';
    /** Answers the draft after `ms`, and gives up when the call is aborted, as a real request does. */
    const isDraft = (req) => req.messages[0].content.includes('what losing can cost');
    const slowDraft = (ms) => stMocks.sendLlmRequest.mockImplementation((req) => (!isDraft(req) ? Promise.resolve('{}') : new Promise((resolve, reject) => {
        setTimeout(() => resolve(DRAFT), ms);
        req.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })));
    const draftCalls = () => stMocks.sendLlmRequest.mock.calls.map(c => c[0]).filter(isDraft);
    const draftText = () => draftCalls().at(-1).messages.map(m => m.content).join('\n');

    beforeEach(() => {
        // A new chat: no outcome list yet.
        for (const k of Object.keys(stMocks.meta)) delete stMocks.meta[k];
        stMocks.card = { description: 'A dragon raider who keeps what she catches.', scenario: 'A village is overrun.' };
        startRuntime();
        vi.useFakeTimers();
    });
    afterEach(() => vi.useRealTimers());

    it('waits for a thinking model that needs longer than 20 seconds', async () => {
        slowDraft(35000);
        rt.defeat.declare('caught in the woods');
        await vi.advanceTimersByTimeAsync(36000);
        expect(defeat().menu).toMatchObject({ source: 'ai', outcomes: [{ label: 'Carried off' }, { label: 'Marked' }] });
        expect(defeat().outcome).not.toBe(null);
        expect(draftCalls()[0].maxTokens).toBe(4000);
    });

    it('drafts from the card and the loss, and shows the request in the log', async () => {
        slowDraft(10);
        rt.defeat.declare('caught in the woods');
        await vi.advanceTimersByTimeAsync(1000);
        expect(draftText()).toContain('keeps what she catches');
        expect(draftText()).toContain('caught in the woods');
        expect(rt.clerk.getPromptLog().some(p => p.job === 'defeat_outcomes')).toBe(true);
    });

    it('ignores the story setup while Writing Craft is off', async () => {
        cfg.writingCraft.storyConfig = { genre: 'domestic fantasy companion-sim', tone: 'intimate, magical, cozy danger' };
        cfg.writingCraft.enabled = false;
        stMocks.sendLlmRequest.mockRejectedValue(new Error('offline'));
        rt.defeat.declare('caught in the woods');
        await vi.advanceTimersByTimeAsync(1000);
        expect(draftText()).not.toContain('companion-sim');
        expect(defeat().menu.outcomes.map(o => o.label)).toContain('Captured');

        cfg.modules.writingCraft = true;
        cfg.writingCraft.enabled = true;
        await rt.defeat.draftOutcomes();
        expect(draftText()).toContain('companion-sim');
        expect(defeat().menu.outcomes.map(o => o.label)).not.toContain('Captured');
    });

    it('falls back to the scene, and drafts again at the next defeat', async () => {
        stMocks.sendLlmRequest.mockRejectedValue(new Error('offline'));
        rt.defeat.declare('caught in the woods');
        await vi.advanceTimersByTimeAsync(1000);
        expect(defeat()).toMatchObject({ menu: { source: 'tone' }, outcome: { label: SCENE } });
        expect(stakesHint(defeat())).toBe(' Match the tone of the story.');

        rt.defeat.release();
        slowDraft(10);
        rt.defeat.declare('caught again');
        await vi.advanceTimersByTimeAsync(1000);
        expect(defeat().menu.source).toBe('ai');
    });

    it('does not hold up the next reply, and a late list does not change its consequence', async () => {
        slowDraft(60000);
        rt.defeat.declare('caught in the woods');
        stMocks.chat.push(user('I struggle.'));
        const prompt = generate();
        await vi.advanceTimersByTimeAsync(31000);
        expect(await prompt).toContain(SCENE);
        await vi.advanceTimersByTimeAsync(40000);
        expect(defeat()).toMatchObject({ menu: { source: 'ai' }, outcome: { label: SCENE } });
    });

    it('keeps a list the player wrote while the draft was running', async () => {
        slowDraft(5000);
        rt.defeat.declare('caught in the woods');
        await vi.advanceTimersByTimeAsync(1000);
        rt.defeat.saveMenu([{ label: 'Ransomed', description: 'Sold back.' }]);
        await vi.advanceTimersByTimeAsync(10000);
        expect(defeat()).toMatchObject({ menu: { source: 'user' }, outcome: { label: 'Ransomed' } });
    });
});
