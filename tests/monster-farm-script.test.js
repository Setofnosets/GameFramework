import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

import { PYTHON_SANDBOX_BOOTSTRAP } from '../src/core/scripting/python-bootstrap.js';
import { importScriptJson } from '../src/core/scripting/script-schema.js';
import { initializeScriptState, runScriptBeforeGenerate, runScriptToolCall } from '../src/core/scripting/script-engine.js';
import { resolveHudLayout } from '../src/core/scripting/hud-layout.js';
import { scriptsModule } from '../src/modules/scripts-module.js';
import { applyCartridgeSelective, validateCartridge } from '../src/core/config/cartridges.js';
import { createDefaultConfig } from '../src/core/config/blueprints.js';

// The browser runs Python through Pyodide; here the same sandbox bootstrap runs in local CPython.
const PYTHON = ['python3', 'python'].find(bin => spawnSync(bin, ['-I', '-c', 'print(1)']).status === 0);
const DRIVER = `${PYTHON_SANDBOX_BOOTSTRAP}
import sys
_req = _json.loads(sys.stdin.buffer.read().decode('utf-8'))
sys.stdout.write(run_sandboxed_hook(_req['code'], _req['hookName'], _json.dumps(_req['payload'])))
`;
const opts = {
    runPythonHook: async ({ code, hookName, payload }) => {
        const r = spawnSync(PYTHON, ['-I', '-c', DRIVER], { input: JSON.stringify({ code, hookName, payload }), encoding: 'utf8' });
        return r.stdout ? JSON.parse(r.stdout) : { ok: false, error: r.stderr, logs: [] };
    },
};

const script = importScriptJson(fs.readFileSync('examples/my-monster-farm-v2.script.json', 'utf8')).script;
const say = (scriptState, userText, extra = {}) => runScriptBeforeGenerate({ script, scriptState, userText, opts, ...extra });
const tool = (scriptState, action, args) => runScriptToolCall({ script, scriptState, action, args, opts });

describe('My Monster Farm cartridge', () => {
    it('applies cleanly and carries the same script', () => {
        const cart = JSON.parse(fs.readFileSync('examples/my-monster-farm-v2.cartridge.json', 'utf8'));
        expect(validateCartridge(cart).ok).toBe(true);
        const { config } = applyCartridgeSelective(createDefaultConfig(), cart);
        expect(config.modules).toMatchObject({ scripting: true, economy: false, bonds: false, lorebookAgent: false });
        expect(config.scripts.library[0]).toEqual(script);
    });
});

describe.skipIf(!PYTHON)('My Monster Farm script', { timeout: 60000 }, () => {
    it('starts on Day 1 with a full HUD and a compact narrator block', async () => {
        const init = await initializeScriptState(script, {}, opts);
        expect(init.error).toBeNull();
        expect(init.data).toMatchObject({ day: 1, funds: 120, debt: 0 });
        expect(Object.keys(init.memoBlocks)).toEqual(['FARM_LEDGER', 'FARM_RELATIONSHIPS']);

        const hud = resolveHudLayout(script.hudLayout, init.data);
        expect(hud.tabs.map(t => t.id)).toEqual(['farm', 'residents', 'land', 'trade', 'board', 'you']);
        expect(hud.tabs[1].widgets[0].items.map(i => i.title)).toEqual(['Mira', 'Nettie', 'Lopa', 'Brielle']);
        // Every value a visible widget points at exists in the state.
        const missing = (ws) => ws.flatMap(w => (w.type === 'repeat'
            ? w.items.flatMap(i => missing(i.widgets))
            : (['stat', 'badge', 'meter', 'pills', 'spoiler_list'].includes(w.type) && w.value === undefined ? [w.label] : [])));
        expect(hud.tabs.flatMap(t => missing(t.widgets))).toEqual([]);

        const prompt = scriptsModule.projectForPrompt({ states: { [script.id]: init } }, { activeScripts: [script] }).fullText;
        expect(prompt).not.toContain('((');
        expect(prompt).not.toContain('"view"');
    });

    it('trades, ends days and offers a ready path as a HUD button', async () => {
        const init = await initializeScriptState(script, {}, opts);
        const bought = await say(init, '!farm buy general_feed 10');
        expect(bought.state.data.funds).toBe(90);
        const ended = await say(bought.state, '!farm endday 2');
        expect(ended.state.data).toMatchObject({ day: 3, food: { general_feed: 37 } });

        const ready = await tool(ended.state, 'evaluate_gates', { target_id: 'holstaur_steady_hands', resident: 'mira' });
        expect(ready.toolResult.passed).toBe(false);
        const steps = [
            ['manage_resident', { op: 'update', resident: 'mira', trust_delta: 20 }],
            ['adjust_counter', { kind: 'streak', name: 'clean_milk_days', set_value: 7 }],
            ['set_flag', { flag: 'holstaur_steady_routine', resident: 'mira' }],
        ];
        let st = ended.state;
        for (const [action, args] of steps) st = (await tool(st, action, args)).state;
        const mira = resolveHudLayout(script.hudLayout, st.data).tabs[1].widgets[0].items[0];
        const buttons = mira.widgets.filter(w => w.type === 'repeat').flatMap(w => w.items).flatMap(i => i.widgets[0].buttons);
        const go = buttons.find(b => b.command.includes('holstaur_steady_hands'));
        const active = await say(st, go.command);
        expect(active.state.data.residents.mira.active_path).toBe('holstaur_steady_hands');
    });

    it('lets only the player confirm a feeding, and the loss lowers morale', async () => {
        const init = await initializeScriptState(script, {}, opts);
        expect(script.actions.map(a => a.name)).not.toContain('confirm_feed');
        const asked = await tool(init, 'feed_request', { predator: 'Sable', target: 'Lopa' });
        const refused = await tool(asked.state, 'confirm_feed', { confirm: true });
        expect(refused.toolResult.ok).toBe(false);
        expect(refused.state.data.residents.lopa).toBeTruthy();
        expect(refused.state.data.view.pending_feed).toBe('Lopa → Sable');

        const done = await say(refused.state, '!farm confirm feed');
        expect(done.state.data.residents.lopa).toBeUndefined();
        expect(done.state.data.herd.morale).toBeLessThan(init.data.herd.morale - 15);
        expect(done.state.data.view.pending_feed).toBe('');
    });

    it('reminds about unsettled days without advancing them', async () => {
        const init = await initializeScriptState(script, {}, opts);
        const day1 = await say(init, 'Morning.', { worldTime: 'Day 1, 8:00 AM' });
        expect(day1.promptInjection).toBe('');
        const day2 = await say(day1.state, 'I sleep in.', { worldTime: 'Day 2, 8:00 AM' });
        expect(day2.promptInjection).toContain('[FARM CLOCK]');
        expect(day2.state.data.day).toBe(1);
        const same = await say(day2.state, 'I eat.', { worldTime: 'Day 2, 9:00 AM' });
        expect(same.promptInjection).toBe('');
        const settled = await say(same.state, '!farm endday', { worldTime: 'Day 2, 9:30 AM' });
        expect(settled.state.data.view.alerts.join()).not.toContain('Story clock');
        // Ending the day first must not make the next world day look unsettled.
        const ahead = await say(settled.state, '!farm endday', { worldTime: 'Day 2, 10:00 PM' });
        const day3 = await say(ahead.state, 'Morning.', { worldTime: 'Day 3, 8:00 AM' });
        expect(day3.promptInjection).toBe('');
    });

    it('announces each debt threshold once', async () => {
        const init = await initializeScriptState(script, {}, opts);
        const hit = await tool(init, 'economy_tx', { op: 'adjust', target: 'debt', amount: 120 });
        expect(hit.toolResult.events[0]).toContain('Debt has passed 100g');
        const next = await say(hit.state, 'I sigh.');
        expect(next.promptInjection).toBe('');
    });

    it('runs the unmodified Combat-Multihog version as tracker cards', async ({ skip }) => {
        const file = 'references/Combat-Multihog/tests/fixtures/my-monster-farm-v2.script.json';
        if (!fs.existsSync(file)) skip();
        const original = importScriptJson(fs.readFileSync(file, 'utf8')).script;
        const init = await initializeScriptState(original, {}, opts);
        expect(init.error).toBeNull();
        expect(init.memoBlocks.FARM_RELATIONSHIPS).toContain('Mira');
        const sold = await runScriptBeforeGenerate({ script: original, scriptState: init, userText: '!farm policy protector', opts });
        expect(sold.error).toBeNull();
        expect(sold.promptInjection).toContain("'protector'");
    });
});
