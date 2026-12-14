import { describe, it, expect } from 'vitest';
import { createStateStore } from '../src/core/store/store.js';
import { scriptsModule } from '../src/modules/scripts-module.js';
import { createReplyTracker, createScriptTurns, isToolContinuation } from '../src/core/scripting/script-turns.js';
import {
    buildToolDescription,
    buildToolSchemaFromActions,
    detectScriptCollisions,
    extractToolArgs,
    getScriptTrackers,
    importScriptJson,
    exportScriptJson,
    normalizeScriptDef,
    parseCommandInvocation,
} from '../src/core/scripting/script-schema.js';
import { initializeScriptState, runScriptAfterGenerate, runScriptBeforeGenerate, runScriptToolCall } from '../src/core/scripting/script-engine.js';
import { memoToPlainText, parseMemoBlock } from '../src/core/scripting/memo-cards.js';
import { resolveHudLayout } from '../src/core/scripting/hud-layout.js';

function setup(chat) {
    const meta = {};
    const store = createStateStore({
        adapter: { getChat: () => chat, getMeta: () => meta, saveMeta: () => {}, saveChat: () => {} },
        modules: { scripts: scriptsModule },
    });
    const turns = createScriptTurns({ store, getChat: () => chat });
    const day = () => store.getState('scripts').states.farm?.data.day;
    const st = (d) => ({ farm: { data: { day: d } } });
    /** One pre-turn pass whose command always advances the day. */
    const preTurn = (text = '!farm endday') => {
        const t = turns.begin(text);
        if (t.fresh) turns.commitPreTurn(t.userIndex, { states: st((t.states.farm?.data.day || 1) + 1), text, events: [`ran ${text}`] });
        return t;
    };
    store.stampAll();
    store.recordUserEdit('scripts', { delta: { batchStates: st(1) } });
    return { store, turns, day, st, preTurn };
}
const user = (mes) => ({ is_user: true, mes });
const reply = (mes = 'ok') => ({ is_user: false, mes, swipe_id: 0, swipes: [mes] });
const toolMsg = () => ({ is_user: false, is_system: true, mes: '', extra: { tool_invocations: [{}] } });

describe('script changes follow the message that caused them', () => {
    it('runs a !command once across swipes, regenerations and tool continuations', () => {
        const chat = [reply('greeting'), user('!farm endday')];
        const { day, preTurn, store } = setup(chat);
        expect(preTurn().fresh).toBe(true);
        expect(day()).toBe(2);

        chat.push(toolMsg());
        expect(isToolContinuation(chat, 'normal')).toBe(true);
        const again = preTurn();
        expect(again.fresh).toBe(false);
        expect(again.events).toEqual(['ran !farm endday']);

        chat.push(reply());
        store.stampAll();
        chat[3].swipe_id = 1;
        expect(isToolContinuation(chat, 'swipe')).toBe(false);
        preTurn();
        chat.pop();
        store.reconcile();
        preTurn();
        expect(day()).toBe(2);
    });

    it('re-runs from the state before the message when its text is edited', () => {
        const chat = [reply('greeting'), user('!farm endday')];
        const { day, preTurn, store } = setup(chat);
        preTurn();
        chat[1].mes = '!farm endday 2';
        expect(preTurn('!farm endday 2').fresh).toBe(true);
        expect(day()).toBe(2);
        chat.pop();
        store.reconcile();
        expect(day()).toBe(1);
    });

    it('keeps HUD and tool changes on their own swipe', () => {
        const chat = [reply('greeting'), user('hello')];
        const { store, turns, day, st, preTurn } = setup(chat);
        preTurn('hello');
        turns.recordTool(st(5), 'tool');
        chat.push(reply());
        store.stampAll();
        turns.settleReply(2);
        expect(day()).toBe(5);
        turns.recordHud(st(6), 'hud', 'bought feed');
        expect(day()).toBe(6);

        chat[2].swipe_id = 1;
        store.reconcile();
        expect(day()).toBe(2);
        chat[2].swipe_id = 0;
        store.reconcile();
        expect(day()).toBe(6);

        // The narrator hears about the button with the next message, once.
        chat.push(user('next'));
        expect(preTurn('next').events).toEqual(['bought feed']);
        chat.push(reply(), user('later'));
        store.stampAll();
        expect(preTurn('later').events).toEqual([]);
    });

    it('keeps the last state when the narrator chains several tool calls in one turn', () => {
        const chat = [reply('greeting'), user('hello')];
        const { store, turns, day, st, preTurn } = setup(chat);
        preTurn('hello');
        for (const d of [5, 6, 7]) {
            turns.recordTool(st(d), `call ${d}`);
            chat.push(toolMsg());
            preTurn('hello');
        }
        chat.push(reply());
        store.stampAll();
        turns.settleReply(chat.length - 1);
        expect(day()).toBe(7);
    });

    it('keeps tool changes when the reply after a tool message is swiped', () => {
        const chat = [reply('greeting'), user('hello')];
        const { store, turns, day, st, preTurn } = setup(chat);
        preTurn('hello');
        turns.recordTool(st(5), 'tool');
        chat.push(toolMsg());
        store.stampAll();
        preTurn('hello');
        chat.push(reply());
        store.stampAll();
        turns.settleReply(3);
        chat[3].swipe_id = 1;
        store.reconcile();
        expect(day()).toBe(5);
    });

    it('sorts a user message before a reply that was stamped first', () => {
        const chat = [reply('greeting'), user('!farm endday'), reply()];
        const { store, turns, day, st, preTurn } = setup(chat);
        preTurn();
        turns.recordHud(st(9), 'hud');
        expect(chat[1].extra.gf_seq).toBeLessThan(chat[2].extra.gf_seq);
        expect(day()).toBe(9);
        chat[2].swipe_id = 1;
        store.reconcile();
        expect(day()).toBe(2);
    });
});

const TRACKER_SCRIPT = {
    id: 'ranch', name: 'Ranch', icon: '🌾', lang: 'js', commandPrefix: '!ranch',
    trackerTag: 'ranch ledger', trackerLabel: 'Ledger', extraTrackerTags: ['ranch_people:People:💞', 'ranch_ledger'],
    toolEnabled: true, toolDescription: 'Runs the ranch.',
    toolActions: [
        { name: 'buy', description: 'Buy goods.', params: [{ name: 'item', type: 'string', required: true, description: 'Item' }, { name: 'op', type: 'string', enum: ['a'] }] },
        { name: 'sell', params: [{ name: 'op', type: 'string', enum: ['b'] }] },
    ],
    code: `function initState() { return { gold: 5 }; }
function onBeforeGenerate(state, ctx) { return { state: { gold: state.gold + 1, who: ctx.character.name, msg: ctx.userMessage } }; }
function onToolCall(state, call) { return { state: { gold: 0 }, toolResult: { ok: true, item: call.args.item } }; }
function renderMemo(state) { return { RANCH_LEDGER: 'Gold: ((PILLS)) ' + state.gold, RANCH_PEOPLE: '((NPC)) Mira', OTHER: 'x' }; }`,
    eventPacks: [{ id: 'broke', once: true, when: [{ path: 'gold', op: '<=', value: 0 }], then: { injectEvent: 'Out of gold' } }],
};

describe('multiple tracker cards per script', () => {
    it('normalizes tags, survives export and reports collisions', () => {
        const { script } = importScriptJson(TRACKER_SCRIPT);
        const round = importScriptJson(exportScriptJson(script)).script;
        expect(getScriptTrackers(round)).toEqual([
            { tag: 'RANCH_LEDGER', label: 'Ledger', icon: '🌾' },
            { tag: 'RANCH_PEOPLE', label: 'People', icon: '💞' },
        ]);
        const other = normalizeScriptDef({ name: 'Other', trackerTag: 'RANCH_PEOPLE' });
        expect(detectScriptCollisions([round, other])).toHaveLength(1);
    });

    it('renders every block after each hook and gives the narrator those instead of raw state', async () => {
        const { script } = importScriptJson(TRACKER_SCRIPT);
        const init = await initializeScriptState(script, {});
        expect(init.memoBlocks).toEqual({ RANCH_LEDGER: 'Gold: ((PILLS)) 5', RANCH_PEOPLE: '((NPC)) Mira' });

        const pre = await runScriptBeforeGenerate({ script, scriptState: init, userText: 'hi', names: { character: 'Ranch card' } });
        expect(pre.state.data).toMatchObject({ gold: 6, who: 'Ranch card', msg: 'hi' });
        const prompt = scriptsModule.projectForPrompt({ states: { ranch: pre.state } }, { activeScripts: [script] });
        expect(prompt.fullText).toContain('[RANCH_LEDGER]\nGold: 6\n[/RANCH_LEDGER]');
        expect(prompt.fullText).not.toContain('"gold"');
        expect(prompt.compactText).not.toContain('RANCH_PEOPLE');

        const tool = await runScriptToolCall({ script, scriptState: pre.state, action: 'buy', args: { item: 'hay' } });
        expect(tool.toolResult).toEqual({ ok: true, item: 'hay', events: ['Out of gold'] });
        expect(tool.state.memoBlocks.RANCH_LEDGER).toBe('Gold: ((PILLS)) 0');
    });

    it('exposes declared action parameters to the narrator', () => {
        const { script } = importScriptJson(TRACKER_SCRIPT);
        const schema = buildToolSchemaFromActions(script);
        expect(schema.properties.op.enum).toEqual(['a', 'b']);
        expect(schema.properties.args).toBeUndefined();
        expect(buildToolDescription(script)).toContain('buy: Buy goods. [item (required), op]');
        expect(extractToolArgs({ action: 'buy', item: 'hay', args: { op: 'a' } })).toEqual({ item: 'hay', op: 'a' });
    });

    it('parses tracker markup into rows and plain text', () => {
        const body = '((BARGREEN)) Trust: 35/100 || ((BARRED)) Fatigue: 12/100\nFlags: ((PILLS)) a, b\n((NPC)) Mira (cow)';
        const rows = parseMemoBlock(body);
        expect(rows[0]).toEqual([
            { type: 'meter', label: 'Trust', value: 35, max: 100, color: 'green' },
            { type: 'meter', label: 'Fatigue', value: 12, max: 100, color: 'red' },
        ]);
        expect(rows[1][0]).toEqual({ type: 'pills', label: 'Flags', items: ['a', 'b'] });
        expect(rows[2][0]).toEqual({ type: 'heading', text: 'Mira (cow)' });
        expect(memoToPlainText(body)).toBe('Trust: 35/100 | Fatigue: 12/100\nFlags: a, b\nMira (cow)');
    });
});

describe('command parsing and repeat widgets', () => {
    it('handles bare prefixes, tight colons and stripping', () => {
        expect(parseCommandInvocation('!farm', '!farm')).toMatchObject({ action: 'status', subcommand: '', rawArgs: '' });
        expect(parseCommandInvocation('!farm note:hello there', '!farm')).toMatchObject({ subcommand: 'note', rawArgs: 'hello there' });
        expect(parseCommandInvocation('I wave.\n!farm endday\nBye.', '!farm').strippedMessage).toBe('I wave.\nBye.');
        expect(parseCommandInvocation('!farmer bob', '!farm')).toBeNull();
    });

    it('renders one card per item and leaves input placeholders alone', () => {
        const hud = resolveHudLayout({
            widgets: [{
                type: 'repeat', path: 'people', title: '{name}', filter: { path: 'here', op: '==', value: true },
                widgets: [
                    { type: 'meter', label: 'Trust', path: 'trust' },
                    { type: 'input_action', command: '!farm assign {id} to {value}' },
                    { type: 'buttons', buttons: [{ label: 'Hi {name}', command: '!farm bond {id}' }, { label: 'x', command: 'x', when: { path: 'trust', op: '>', value: 90 } }] },
                ],
            }],
        }, { people: { a: { id: 'a', name: 'Ann', trust: 40, here: true }, b: { id: 'b', name: 'Bo', here: false } } });
        const [repeat] = hud.tabs[0].widgets;
        expect(repeat.items).toHaveLength(1);
        expect(repeat.items[0].title).toBe('Ann');
        expect(repeat.items[0].widgets[0].value).toBe(40);
        expect(repeat.items[0].widgets[1].command).toBe('!farm assign a to {value}');
        expect(repeat.items[0].widgets[2].buttons).toEqual([{ label: 'Hi Ann', command: '!farm bond a' }]);
    });
});

describe('after-reply pass', () => {
    const track = () => {
        const done = [];
        return { done, t: createReplyTracker(uid => done.push(uid)) };
    };

    it('finishes a reply once, whichever event comes first', () => {
        const { done, t } = track();
        t.started('normal', false); t.received('a', 'normal'); t.ended(); t.ended();
        t.started('swipe', false); t.ended(); t.received('b', 'swipe'); t.ended();
        expect(done).toEqual(['a', 'b']);
    });

    it('ignores tool-call steps, greetings, other messages, quiet and dry runs', () => {
        const { done, t } = track();
        t.received('greeting', 'first_message'); t.ended();
        t.started('normal', false); t.received('step', 'normal');
        t.started('normal', false); t.received('final', 'normal');
        t.started('quiet', false); t.started('normal', true);
        t.ended();
        t.received('sys', 'command');
        t.started('normal', false); t.ended(); t.received('sys', 'command'); t.received('img', 'extension');
        expect(done).toEqual(['final']);
    });

    it('shows pre-turn and tool markdown once per swipe', () => {
        const chat = [reply('greeting'), user('hi')];
        const { store, turns, st } = setup(chat);
        turns.begin('hi');
        turns.commitPreTurn(1, { states: {}, text: 'hi', markdown: ['![](pre)', ''] });
        turns.recordTool(st(5), 'tool', ['![](tool)']);
        chat.push(reply('one'));
        store.stampAll();
        turns.settleReply(2);
        turns.beginReply(2);
        turns.showMarkdown(2);
        turns.showMarkdown(2);
        expect(chat[2].mes).toBe('one\n\n![](pre)\n\n![](tool)');
        expect(chat[2].swipes[0]).toBe(chat[2].mes);

        // Another swipe made no tool call: it only repeats what its own turn produced.
        Object.assign(chat[2], { swipe_id: 1, mes: 'two', swipes: [chat[2].mes, 'two'] });
        turns.beginReply(2);
        turns.showMarkdown(2);
        expect(chat[2].mes).toBe('two\n\n![](pre)');
        expect(chat[2].swipes[0]).toContain('one');

        // A second reply to the same message (group chats) doesn't repeat it.
        chat.push(reply('three'));
        turns.beginReply(3);
        turns.showMarkdown(3);
        expect(chat[3].mes).toBe('three');
    });

    it('shows markdown from a HUD button with the next reply', () => {
        const chat = [reply('greeting'), user('hi'), reply('one')];
        const { turns, st } = setup(chat);
        turns.begin('hi');
        turns.recordHud(st(3), 'hud', '', ['![](hud)']);
        turns.showMarkdown(2);
        expect(chat[2].mes).toBe('one');
        chat.push(user('next'), reply('two'));
        turns.begin('next');
        turns.showMarkdown(4);
        expect(chat[4].mes).toBe('two\n\n![](hud)');
    });

    it('keeps its state on the swipe and replaces it when the reply is continued', () => {
        const chat = [reply('greeting'), user('hi'), reply('one')];
        const { store, turns, day, st } = setup(chat);
        turns.begin('hi');
        const first = turns.beginReply(2);
        expect(first).toMatchObject({ text: 'one', runHooks: true });
        turns.recordAfter(2, st(day() + 1), ['![](x)']);
        turns.showMarkdown(2, first.shown);
        expect(day()).toBe(2);

        chat[2].mes += ' more';
        const again = turns.beginReply(2);
        expect(again).toMatchObject({ text: 'one more', runHooks: true });
        expect(day()).toBe(1);
        turns.recordAfter(2, st(day() + 1), ['![](y)']);
        turns.showMarkdown(2, again.shown);
        expect(chat[2].mes).toBe('one more\n\n![](y)');
        expect(day()).toBe(2);

        turns.recordHud(st(9), 'hud');
        expect(turns.beginReply(2).runHooks).toBe(false);
        expect(day()).toBe(9);

        chat[2].swipe_id = 1;
        store.reconcile();
        expect(day()).toBe(1);
        expect(turns.beginReply(0)).toBeNull();
        expect(turns.beginReply(1)).toBeNull();
    });

    it('validates the state and refreshes tracker cards', async () => {
        const { script } = importScriptJson({
            ...TRACKER_SCRIPT,
            code: `function onAfterGenerate(state, ctx) { return { state: { gold: state.gold + ctx.assistantText.length }, appendMarkdown: ctx.character.name }; }
function renderMemo(state) { return 'Gold ' + state.gold; }`,
        });
        const res = await runScriptAfterGenerate({ script, scriptState: { data: { gold: 1 } }, assistantText: 'abcd', names: { character: 'Mira' } });
        expect(res.error).toBeNull();
        expect(res.state.data.gold).toBe(5);
        expect(res.state.memoBlocks).toEqual({ RANCH_LEDGER: 'Gold 5' });
        expect(res.appendMarkdown).toBe('Mira');
    });
});
