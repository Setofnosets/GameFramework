import { describe, it, expect } from 'vitest';
import { runJsHook } from '../src/core/scripting/runner-js.js';
import { createTurnLedger } from '../src/core/scripting/turn-ledger.js';
import { normalizeScriptDef, detectScriptCollisions, importScriptJson, needsScriptInit } from '../src/core/scripting/script-schema.js';
import { createStateStore } from '../src/core/store/store.js';
import { scriptsModule } from '../src/modules/scripts-module.js';
import { SCRIPT_TEMPLATES } from '../src/core/scripting/script-templates.js';
import {
    buildHostStateSnapshot,
    initializeScriptState,
    runScriptBeforeGenerate,
    runScriptToolCall,
    runScriptAfterGenerate,
} from '../src/core/scripting/script-engine.js';

describe('Sandboxed JS Runner (Node VM Isolation & Timeout)', () => {
    it('blocks host globals, captures console.log, and terminates infinite loops', async () => {
        const res = await runJsHook({
            code: `function initState() {
                console.log('hello sandbox');
                return { hasProcess: typeof process !== 'undefined', hasRequire: typeof require !== 'undefined' };
            }`,
            hookName: 'initState',
            payload: {},
        });
        expect(res.ok).toBe(true);
        expect(res.result).toEqual({ hasProcess: false, hasRequire: false });
        expect(res.logs).toContain('hello sandbox');

        const loop = await runJsHook({
            code: `function initState() { while (true) {} }`,
            hookName: 'initState',
            payload: {},
            timeoutMs: 120,
        });
        expect(loop.ok).toBe(false);
        expect(loop.timedOut).toBe(true);
    });
});

describe('TurnLedger & End-to-End Script Engine Lifecycle', () => {
    it('deduplicates pre-turn !command against mid-turn tool call and normalizes - vs _', async () => {
        const script = normalizeScriptDef(SCRIPT_TEMPLATES.js_companion);
        const init = await initializeScriptState(script, {});
        expect(init.data.affection).toBe(30);

        const ledger = createTurnLedger({ maxToolCalls: 4 });
        const pre = await runScriptBeforeGenerate({
            script,
            scriptState: init,
            userText: '!comp gift',
            ledger,
        });
        expect(pre.state.data.affection).toBe(40);
        expect(pre.stripCommand).toBe(true);
        expect(pre.promptInjection).toContain('+10 Affection');

        // Mid-turn tool call for the same action must be deduped!
        const dup = await runScriptToolCall({
            script,
            scriptState: pre.state,
            action: 'gift',
            ledger,
        });
        expect(dup.skipped).toBe(true);
        expect(dup.toolResult.status).toBe('already_handled');
        expect(dup.state.data.affection).toBe(40);

        // Different action ('rest') runs cleanly
        const rest = await runScriptToolCall({
            script,
            scriptState: pre.state,
            action: 'rest',
            ledger,
        });
        expect(rest.skipped).toBe(false);
        expect(rest.state.data.energy).toBe(100);

        const after = await runScriptAfterGenerate({ script, scriptState: rest.state, assistantText: 'She smiled.', ledger });
        expect(after.error).toBeNull();
    });

    it('detects commandPrefix and toolName collisions', () => {
        const a = normalizeScriptDef({ name: 'A', commandPrefix: '!bond', toolEnabled: true, toolName: 'Script_Same' });
        const b = normalizeScriptDef({ name: 'B', commandPrefix: '!bond', toolEnabled: true, toolName: 'Script_Same' });
        const warnings = detectScriptCollisions([a, b]);
        expect(warnings.length).toBe(2);
    });
});

describe('Script Import Guard & Init Loop Protection', () => {
    it('rejects cartridge, character card, and lorebook JSON in importScriptJson', () => {
        const cartRes = importScriptJson({
            format: 'GameFramework.Cartridge',
            version: 1,
            name: 'Bundle',
            groups: ['scripts'],
            payload: { scripts: { library: [] } },
        });
        expect(cartRes.ok).toBe(false);
        expect(cartRes.error).toMatch(/Cartridge/i);

        const cardV2Res = importScriptJson({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Card' } });
        expect(cardV2Res.ok).toBe(false);
        expect(cardV2Res.error).toMatch(/character card/i);

        const cardV3Res = importScriptJson({ spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'Card' } });
        expect(cardV3Res.ok).toBe(false);
        expect(cardV3Res.error).toMatch(/character card/i);

        const loreRes = importScriptJson({ name: 'Book', entries: { 0: { content: 'lore' } } });
        expect(loreRes.ok).toBe(false);
        expect(loreRes.error).toMatch(/lorebook/i);

        const validRes = importScriptJson({ format: 'GameFramework.Script', name: 'Good', language: 'javascript', code: 'function initState(){ return { x: 1 }; }' });
        expect(validRes.ok).toBe(true);
    });

    it('needsScriptInit distinguishes uninitialized scripts from failed or empty-schema ones', () => {
        expect(needsScriptInit(undefined)).toBe(true);
        expect(needsScriptInit(null)).toBe(true);
        expect(needsScriptInit({})).toBe(true);
        expect(needsScriptInit({ data: {} })).toBe(true);
        expect(needsScriptInit({ data: { hp: 10 } })).toBe(false);
        expect(needsScriptInit({ data: {}, lastError: 'timeout' })).toBe(false);
        expect(needsScriptInit({ data: {}, initialized: true, updatedAt: Date.now() })).toBe(false);
        expect(needsScriptInit({ data: {}, updatedAt: 12345 })).toBe(false);
    });

    it('does not loop when initState fails and leaves data empty', async () => {
        const meta = {};
        const store = createStateStore({
            adapter: { getChat: () => [], getMeta: () => meta, saveMeta: () => {} },
            modules: { scripts: scriptsModule },
        });
        const active = [normalizeScriptDef({ id: 'broken', name: 'Broken', language: 'javascript', code: 'function initState() { throw new Error("boom"); }' })];
        const initializing = new Set();
        const attempted = new Set();
        let initCalls = 0;
        let renders = 0;

        async function ensureInit() {
            const existing = store.getState('scripts')?.states || {};
            const batchStates = {};
            for (const sc of active) {
                if (initializing.has(sc.id) || attempted.has(sc.id) || !needsScriptInit(existing[sc.id])) continue;
                initializing.add(sc.id);
                attempted.add(sc.id);
                initCalls++;
                try {
                    const res = await initializeScriptState(sc, {});
                    batchStates[sc.id] = {
                        data: res.data,
                        memoBlocks: res.memoBlocks || {},
                        firedEvents: res.firedEvents || [],
                        portraitUrl: '',
                        initialized: true,
                        lastError: res.error || null,
                        updatedAt: Date.now(),
                    };
                } finally {
                    initializing.delete(sc.id);
                }
            }
            if (Object.keys(batchStates).length) {
                store.recordUserEdit('scripts', { delta: { batchStates }, summary: 'Initialized card script state' });
            }
        }

        function renderTab() {
            renders++;
            const states = store.getState('scripts')?.states || {};
            if (active.some(s => needsScriptInit(states[s.id]))) {
                ensureInit();
            }
        }

        store.subscribe(() => renderTab());
        renderTab();
        await new Promise(r => setTimeout(r, 80));

        expect(initCalls).toBe(1);
        expect(renders).toBe(2);
        expect(store.getState('scripts').states.broken.lastError).toMatch(/boom/);
        expect(meta.game_framework_state.journal.length).toBe(1);
    });
});

describe('buildHostStateSnapshot Persona & Player Card Fields', () => {
    it('exposes persona fields, appearance, bio, personality, and sections and falls back player.name to persona.name', () => {
        const snap = buildHostStateSnapshot({
            rpgSheet: null,
            persona: { name: 'Kira', description: 'A 5\'5" catgirl with silver hair.' },
            names: { user: 'FallbackUser' },
        });
        expect(snap.player.name).toBe('Kira');
        expect(snap.player.personaName).toBe('Kira');
        expect(snap.player.personaDescription).toBe('A 5\'5" catgirl with silver hair.');
        expect(snap.player.appearance).toBe('');
        expect(snap.player.bio).toBe('');
        expect(snap.player.personality).toBe('');
        expect(snap.player.sections).toEqual({});

        const sections = { build: 'Lean and athletic' };
        const full = buildHostStateSnapshot({
            rpgSheet: {
                pc: {
                    name: 'Vael',
                    species: 'boreal elf',
                    sex: 'male',
                    appearance: '  Ice-blonde hair  ',
                    bio: '  Northern outrider  ',
                    personality: '  Reserved  ',
                    sections,
                },
            },
            persona: { name: 'IgnoredName', description: 'Alt persona desc' },
        });
        expect(full.player.name).toBe('Vael');
        expect(full.player.isFemale).toBe(false);
        expect(full.player.appearance).toBe('Ice-blonde hair');
        expect(full.player.bio).toBe('Northern outrider');
        expect(full.player.personality).toBe('Reserved');
        expect(full.player.sections).toEqual(sections);
        expect(full.player.sections).not.toBe(sections);
        expect(full.player.personaName).toBe('IgnoredName');
        expect(full.player.personaDescription).toBe('Alt persona desc');
    });
});
