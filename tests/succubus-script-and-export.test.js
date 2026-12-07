import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import {
    exportScriptJson,
    importScriptJson,
    parseCommandInvocation,
} from '../src/core/scripting/script-schema.js';
import {
    initializeScriptState,
    runScriptBeforeGenerate,
    runScriptToolCall,
} from '../src/core/scripting/script-engine.js';
import { resolveHudLayout } from '../src/core/scripting/hud-layout.js';
import {
    MY_SUCCUBUS_COMPANION_SCRIPT,
    MY_SUCCUBUS_COMPANION_CARTRIDGE,
} from '../src/core/scripting/succubus-companion-script.js';
import { SCRIPT_TEMPLATES } from '../src/core/scripting/script-templates.js';
import {
    validateCartridge,
    applyCartridgeSelective,
    exportCartridge,
} from '../src/core/config/cartridges.js';
import { createDefaultConfig } from '../src/core/config/blueprints.js';

describe('Succubus Companion Script & Unified Export/Import', () => {
it('parseCommandInvocation handles space and colon syntax', () => {
    const c1 = parseCommandInvocation('!succubus name: Mira', '!succubus');
    expect(c1).toBeTruthy();
    expect(c1.action).toBe('name');
    expect(c1.subcommand).toBe('name');
    expect(c1.argsText).toBe('Mira');
    expect(c1.rawArgs).toBe('Mira');

    const c2 = parseCommandInvocation('!succubus feed: vitality', '!succubus');
    expect(c2).toBeTruthy();
    expect(c2.action).toBe('feed');
    expect(c2.argsText).toBe('vitality');

    const c3 = parseCommandInvocation('!succubus rest', '!succubus');
    expect(c3).toBeTruthy();
    expect(c3.action).toBe('rest');
    expect(c3.argsText).toBe('');
});

it('importScriptJson auto-adapts Combat-Multihog .script.json format', () => {
    const multihogRaw = JSON.stringify({
        id: 'mh_test',
        name: 'Multihog Script',
        lang: 'js',
        commandPrefix: '!mh',
        stripCommandFromPrompt: true,
        toolEnabled: true,
        toolActions: [{ name: 'ping', description: 'Ping test' }],
        code: 'function initState() { return { ok: true }; }',
    });

    const res = importScriptJson(multihogRaw);
    expect(res.ok).toBe(true);
    expect(res.adaptedFrom).toBe('combat-multihog');
    expect(res.script.language).toBe('javascript');
    expect(res.script.stripCommand).toBe(true);
    expect(res.script.actions.length).toBe(1);
    expect(res.script.actions[0].name).toBe('ping');

    const roundtrip = importScriptJson(exportScriptJson(res.script));
    expect(roundtrip.ok).toBe(true);
    expect(roundtrip.script.id).toBe('mh_test');
});

it('My Succubus Companion script template is registered and executes full lifecycle', async () => {
    expect(SCRIPT_TEMPLATES.succubus_companion).toBeTruthy();
    const script = MY_SUCCUBUS_COMPANION_SCRIPT;

    const toState = (r) => r.state || { data: r.data, firedEvents: r.firedEvents, portraitUrl: r.portraitUrl };

    // 1. Initialize state
    const init = await initializeScriptState(script, { characterName: 'My Succubus Companion' });
    expect(init.error).toBeNull();
    let scriptState = toState(init);
    expect(scriptState.data.stage).toBe('Awakened');
    expect(scriptState.data.name).toBe('Unknown');
    expect(scriptState.data.day).toBe(0);

    // 2. Rename companion
    const rName = await runScriptBeforeGenerate({
        script,
        scriptState,
        userText: '!succubus name: Mira',
        worldTime: { day: 1, hour: 12, minute: 0 },
    });
    expect(rName.error).toBeNull();
    expect(typeof rName.stripCommand).toBe('boolean');
    scriptState = toState(rName);
    expect(scriptState.data.name).toBe('Mira');
    expect(rName.promptInjection).toContain('Mira');

    // 3. Set rule
    const rRule = await runScriptBeforeGenerate({
        script,
        scriptState,
        userText: '!succubus set-rule: No feeding without permission',
    });
    expect(rRule.error).toBeNull();
    scriptState = toState(rRule);
    expect(scriptState.data.rules.length).toBe(1);
    expect(scriptState.data.rules[0]).toBe('No feeding without permission');

    // 4. Enable protection ward
    const rWard = await runScriptBeforeGenerate({
        script,
        scriptState,
        userText: '!succubus protection: ward',
    });
    expect(rWard.error).toBeNull();
    scriptState = toState(rWard);
    expect(scriptState.data.protection).toBe('ward');

    // 5. Contact (kiss) + Feed (vitality) -> advances stage to Imprinted
    const rKiss = await runScriptBeforeGenerate({
        script,
        scriptState,
        userText: '!succubus contact: kiss',
    });
    expect(rKiss.error).toBeNull();
    scriptState = toState(rKiss);
    expect(scriptState.data.bond).toBeGreaterThan(0);

    const rFeed = await runScriptBeforeGenerate({
        script,
        scriptState,
        userText: '!succubus feed: vitality',
    });
    expect(rFeed.error).toBeNull();
    scriptState = toState(rFeed);
    expect(scriptState.data.stage).toBe('Imprinted');
    expect(scriptState.portraitUrl).toMatch(/^https:\/\//);

    // 6. Train domesticity -> pushes route toward Perfect Housewife Lean
    const rTrain = await runScriptBeforeGenerate({
        script,
        scriptState,
        userText: '!succubus train: domesticity',
    });
    expect(rTrain.error).toBeNull();
    scriptState = toState(rTrain);
    expect(scriptState.data.domesticity).toBeGreaterThan(0);

    // 7. Tool call (pass_day)
    const dayBeforeTool = scriptState.data.day;
    const rTool = await runScriptToolCall({
        script,
        scriptState,
        action: 'pass_day',
        args: {},
    });
    expect(rTool.error).toBeNull();
    expect(rTool.toolResult.ok).toBe(true);
    scriptState = toState(rTool);
    expect(scriptState.data.day).toBe(dayBeforeTool + 1);

    // 8. World Clock sync (deltaMinutes + dayChanged)
    const dayBefore = scriptState.data.day;
    const rClock = await runScriptBeforeGenerate({
        script,
        scriptState,
        userText: 'Good morning, Mira.',
        elapsedHours: 8,
        dayChanged: true,
        worldTime: { day: 2, hour: 8, minute: 0 },
    });
    expect(rClock.error).toBeNull();
    scriptState = toState(rClock);
    expect(scriptState.data.day).toBe(dayBefore + 1);

    // 9. Resolve 4-tab HUD layout
    const hud = resolveHudLayout(script.hudLayout, scriptState.data);
    expect(hud.tabs.length).toBe(4);
    expect(hud.tabs[0].id).toBe('overview');
    expect(hud.tabs[1].id).toBe('stats');
    expect(hud.tabs[2].id).toBe('care');
    expect(hud.tabs[3].id).toBe('intimacy');
});

it('My Succubus Companion cartridge validates, applies selectively, and matches examples/ JSON', () => {
    const v = validateCartridge(MY_SUCCUBUS_COMPANION_CARTRIDGE);
    expect(v.ok).toBe(true);

    const baseCfg = createDefaultConfig();
    const applied = applyCartridgeSelective(baseCfg, MY_SUCCUBUS_COMPANION_CARTRIDGE);
    expect(applied.ok).toBe(true);
    const merged = applied.config;
    expect(merged.modules.rpgSheet).toBe(false);
    expect(merged.modules.classSystem).toBe(false);
    expect(merged.modules.combat).toBe(false);
    expect(merged.modules.scripting).toBe(true);
    expect(merged.modules.world).toBe(true);
    expect(merged.modules.customTrackers).toBe(true);
    expect(merged.customTrackers.dynamicEnabled).toBe(true);
    expect(merged.diceStrictness).toBe('off');
    expect(Array.isArray(merged.scripts.library)).toBe(true);
    expect(merged.scripts.library[0].id).toBe('succubus_companion');

    // Verify exportCartridge round-trip from real config
    const exported = exportCartridge({ config: merged, name: 'Roundtrip Test' });
    expect(validateCartridge(exported).ok).toBe(true);
    expect(exported.payload.scripts.library.length).toBeGreaterThanOrEqual(1);

    // Verify generated examples/ files exist and parse cleanly
    const scriptJsonPath = path.resolve('examples/my-succubus-companion.script.json');
    const cartJsonPath = path.resolve('examples/my-succubus-companion.cartridge.json');
    expect(fs.existsSync(scriptJsonPath)).toBe(true);
    expect(fs.existsSync(cartJsonPath)).toBe(true);

    const parsedScript = importScriptJson(fs.readFileSync(scriptJsonPath, 'utf8'));
    expect(parsedScript.ok).toBe(true);
    expect(parsedScript.script.id).toBe('succubus_companion');

    const parsedCart = JSON.parse(fs.readFileSync(cartJsonPath, 'utf8'));
    expect(validateCartridge(parsedCart).ok).toBe(true);
});
});
