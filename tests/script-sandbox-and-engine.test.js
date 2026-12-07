import { describe, it, expect } from 'vitest';
import { runJsHook } from '../src/core/scripting/runner-js.js';
import { createTurnLedger } from '../src/core/scripting/turn-ledger.js';
import { normalizeScriptDef, detectScriptCollisions } from '../src/core/scripting/script-schema.js';
import { SCRIPT_TEMPLATES } from '../src/core/scripting/script-templates.js';
import {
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
