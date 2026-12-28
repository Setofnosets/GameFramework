import { describe, it, expect, vi, beforeEach } from 'vitest';

const stMocks = vi.hoisted(() => ({
    sendDecisionsRequest: vi.fn(),
    sendLlmRequest: vi.fn(),
    executeSlashCommandsWithOptions: vi.fn(async () => ({ pipe: '/img/scene.png' })),
    meta: {},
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
        characters: [{ name: 'HeroCard' }],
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
import { REAL_STAKES_TEXT, applyRealStakes, buildNarrativeBranchRubric, mergeDecisionsConfig, validateProposedBranches } from '../src/core/decisions/decisions.js';
import { buildDiceDirectives } from '../src/core/dice/dice.js';
import { branchVerdictOrders, combatAftermathOrders, diceVerdictOrders } from '../src/core/prompt/verdict-orders.js';
import { createGameFrameworkRuntime } from '../src/host/lifecycle.js';
import { getSettingsRoot } from '../src/host/storage.js';

const user = (mes) => ({ is_user: true, mes });
const reply = (mes) => ({ is_user: false, mes });
const toolMsg = () => ({ is_user: false, is_system: true, mes: '', extra: { tool_invocations: [{ name: 'RollTheDice' }] } });
const BRANCHES = [
    { id: 'win', label: 'Win', tier: 'success', description: 'Holds the gate.' },
    { id: 'cost', label: 'Cost', tier: 'mixed', description: 'Holds it, wounded.' },
    { id: 'lose', label: 'Lose', tier: 'failure', description: 'The gate falls.' },
];

function startRuntime() {
    stMocks.listeners.clear();
    const rt = createGameFrameworkRuntime();
    rt.wireEvents();
    return rt;
}

/** One generation as ST runs it: interceptor, then the prompt event. Returns the prompt text. */
async function generate(type = 'normal') {
    await window.gameFrameworkInterceptor([], 0, null, type);
    const data = { chat: [{ role: 'user', content: 'x' }], dryRun: false };
    await Promise.all((stMocks.listeners.get('chat_completion_prompt_ready') || []).map(fn => fn(data)));
    return data.chat.map(m => m.content).join('\n');
}

function loseFight(rt) {
    rt.startCombat({ mode: 'traditional', enemyNames: ['Ogre'] });
    rt.finishCombat('defeat');
}

beforeEach(() => {
    vi.stubGlobal('window', globalThis.window || {});
    stMocks.sendDecisionsRequest.mockReset();
    stMocks.sendLlmRequest.mockReset();
    stMocks.chat.length = 0;
    stMocks.tools.clear();
    for (const k of Object.keys(stMocks.meta)) delete stMocks.meta[k];
    const cfg = createDefaultConfig('full_rpg');
    cfg.combat.architect = false;
    cfg.workers.autoRunClerk = false;
    cfg.modules.lorebookAgent = false;
    const root = getSettingsRoot();
    root.globalConfig = cfg;
    root.charConfigs = {};
    root.tabScopes = {};
});

describe('Required failure branch', () => {
    const noFailure = BRANCHES.slice(0, 2);

    it('is on by default, also for configs saved before it existed', () => {
        expect(mergeDecisionsConfig({ tasks: { branchResolution: { bias: 1 } } }).tasks.branchResolution.requireFailureBranch).toBe(true);
    });

    it('rejects sets without a failure and accepts an all-setback set', () => {
        const res = validateProposedBranches(noFailure, { requireFailureBranch: true });
        expect(res.ok).toBe(false);
        expect(res.error).toContain('Failure guardrail');
        expect(validateProposedBranches(noFailure).ok).toBe(true);
        expect(validateProposedBranches([{ label: 'a', tier: 'complication' }, { label: 'b', tier: 'failure' }], { requireFailureBranch: true }).ok).toBe(true);
    });

    it('is explained to the narrator, who no longer has to offer a win', () => {
        expect(buildNarrativeBranchRubric({})).toContain('at least one "failure" branch');
        expect(buildNarrativeBranchRubric({})).toContain('every branch may be a setback');
        expect(buildNarrativeBranchRubric({ requireFailureBranch: false })).not.toContain('"failure" branch');
    });
});

describe('Verdict writing orders', () => {
    it('covers every tier and dice verdict', () => {
        for (const t of ['triumph', 'success', 'mixed', 'complication', 'failure']) expect(branchVerdictOrders(t)).toContain('canon');
        for (const v of ['crit_success', 'success', 'fail', 'crit_fail']) expect(diceVerdictOrders(v)).toContain('canon');
        expect(branchVerdictOrders('failure')).toContain('No rescue');
        expect(branchVerdictOrders('nope')).toBe('');
    });

    it('gives a lost fight stakes and leaves other outcomes as they were', () => {
        expect(combatAftermathOrders('defeat')).toContain('lost this fight');
        expect(combatAftermathOrders('surrender')).toContain('surrendered');
        expect(combatAftermathOrders('victory')).toBe('Narrate the immediate aftermath cleanly without re-rolling combat.');
    });

    it('keeps "never soften" at the Dramatic frequency', () => {
        expect(buildDiceDirectives({ strictness: 'dramatic' }).staticText).toContain('Never soften a failed check');
        expect(buildDiceDirectives({ branchStrictness: 'dramatic', decisionsBranchMode: 'decisions_only' }).staticText).toContain('Never soften a chosen setback');
    });

    it('reaches the narrator through the tool results', async () => {
        const cfg = getSettingsRoot().globalConfig;
        cfg.decisions.enabled = true;
        cfg.decisions.mode = 'profile';
        cfg.decisions.tasks.branchResolution.resolutionStyle = 'argmax';
        startRuntime();
        stMocks.sendLlmRequest.mockResolvedValue('{"answers":{"branch":{"type":"choice","choice":"lose","probabilities":{"win":0.1,"cost":0.1,"lose":0.8}}}}');
        const out = await stMocks.tools.get('ResolveNarrativeBranch').action({ who: 'Alex', forAction: 'Hold', skill: 'none', branches: BRANCHES });
        expect(out).toContain('[FAILURE] Lose');
        expect(out).toContain('The goal is not reached');
        const dice = await stMocks.tools.get('RollTheDice').action({ who: 'Alex', forAction: 'Hold', skill: 'none', dc: 99, formula: '1d6', onFailure: 'The guard hears it.' });
        expect(dice).toContain('FAILURE\nStakes agreed before the roll: The guard hears it.');
        expect(dice).toContain('Writing orders');
        expect(await stMocks.tools.get('ResolveNarrativeBranch').action({ skill: 'none', branches: BRANCHES.slice(0, 2) })).toContain('Failure guardrail');
    });
});

describe('Finished fight hand-off', () => {
    it('reaches the reply, its tool-call continuation and every swipe, then stops', async () => {
        const rt = startRuntime();
        stMocks.chat.push(user('I charge'), reply('The ogre roars.'));
        loseFight(rt);
        stMocks.chat.push(user('I fall'));
        expect(await generate()).toContain('lost this fight');
        stMocks.chat.push(toolMsg());
        expect(await generate()).toContain('lost this fight');
        stMocks.chat.push(reply('Darkness.'));
        expect(await generate('swipe')).toContain('lost this fight');
        expect(await generate('swipe')).toContain('lost this fight');
        stMocks.chat.push(user('I wake'));
        expect(await generate()).not.toContain('<Combat_Outcome>');
        expect(stMocks.meta.gameFrameworkRuntime.pendingCombatOutcome).toBeUndefined();
    });

    it('is not used up by a failed generation', async () => {
        const rt = startRuntime();
        stMocks.chat.push(user('I charge'), reply('The ogre roars.'));
        loseFight(rt);
        stMocks.chat.push(user('I fall'));
        await generate();
        expect(await generate()).toContain('lost this fight');
    });

    it('does not come back after a reload', async () => {
        const rt = startRuntime();
        stMocks.chat.push(user('I charge'));
        loseFight(rt);
        await generate();
        stMocks.chat.push(reply('Darkness.'));
        startRuntime();
        expect(await generate('swipe')).toContain('lost this fight');
        stMocks.chat.push(user('I wake'));
        await generate();
        startRuntime();
        expect(await generate()).not.toContain('<Combat_Outcome>');
    });

    it('ignores results stored before they were cleared after use', async () => {
        stMocks.meta.gameFrameworkRuntime = { pendingCombatOutcome: { outcome: 'defeat', narratorSummary: 'Old fight' } };
        startRuntime();
        stMocks.chat.push(user('Hello'));
        expect(await generate()).not.toContain('Old fight');
    });
});

describe('Streaks and swipes', () => {
    it('replaces the verdict of a swiped reply and keeps those of other turns', async () => {
        const cfg = getSettingsRoot().globalConfig;
        cfg.decisions.enabled = true;
        cfg.decisions.mode = 'profile';
        cfg.decisions.tasks.branchResolution.resolutionStyle = 'argmax';
        const rt = startRuntime();
        const resolve = async (choice) => {
            stMocks.sendLlmRequest.mockResolvedValue(JSON.stringify({ answers: { branch: { type: 'choice', choice } } }));
            await rt.decisions.resolveNarrativeBranch({ branches: BRANCHES });
        };
        const history = () => rt.decisions.getBranchHistory();

        stMocks.chat.push(user('One'));
        await generate();
        await resolve('lose');
        stMocks.chat.push(reply('Lost.'));
        await generate('swipe');
        expect(history()).toEqual(['failure']); // the swipe may keep the verdict already in the chat
        await resolve('cost');
        expect(history()).toEqual(['mixed']);
        stMocks.chat.push(user('Two'));
        await generate();
        await resolve('lose');
        await resolve('lose');
        expect(history()).toEqual(['mixed', 'failure', 'failure']);
        stMocks.chat.push(reply('Lost again.'));
        await generate('swipe');
        stMocks.chat.push(toolMsg());
        await generate('swipe');
        await resolve('win');
        expect(history()).toEqual(['mixed', 'success']);
    });
});

describe('Real Stakes preset', () => {
    it('sets the recommended values and keeps the text the player wrote', () => {
        const out = applyRealStakes({ proposalGuidance: 'My rule.', steeringNotes: '', engineCoexistence: 'dice_only', pacingMomentum: true, failForwardBoost: 0.5 });
        expect(out).toMatchObject({
            tonePreset: 'real_stakes', bias: 0.5, temperature: 1, failForwardBoost: 0, pacingMomentum: false,
            triggerFrequency: 'full', targetBranchCount: 4, requireFailureBranch: true, engineCoexistence: 'hybrid',
            steeringNotes: REAL_STAKES_TEXT.steeringNotes,
        });
        expect(out.proposalGuidance).toBe(`My rule.\n\n${REAL_STAKES_TEXT.proposalGuidance}`);
    });

    it('does not add the text twice, also when it was pasted by hand before', () => {
        const once = applyRealStakes({ steeringNotes: ` ${REAL_STAKES_TEXT.steeringNotes.replace('. ', '.\n')} ` });
        expect(once.steeringNotes.match(/Judge the position/g)).toHaveLength(1);
        expect(applyRealStakes(once)).toEqual(once);
    });

    it('reaches the narrator through the rubric', () => {
        expect(buildNarrativeBranchRubric(applyRealStakes())).toContain('the best branch is limiting the loss, not winning');
    });
});
