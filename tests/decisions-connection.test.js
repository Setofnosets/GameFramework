import { describe, it, expect, vi, beforeEach } from 'vitest';

const stMocks = vi.hoisted(() => ({
    chat: [
        { is_user: false, mes: 'The old watchtower looms above the mist.' },
        { is_user: true, mes: 'I draw my dagger and lunge at the shadow guard!' },
    ],
    registeredTools: new Map(),
    sendDecisionsRequest: vi.fn(),
    sendLlmRequest: vi.fn(),
}));

vi.mock('../src/host/st.js', () => ({
    getContext: () => ({ chatId: 'dec-chat-1', chat: stMocks.chat, name1: 'Alex' }),
    sendDecisionsRequest: stMocks.sendDecisionsRequest,
    sendLlmRequest: stMocks.sendLlmRequest,
    name1: 'Alex',
    ToolManager: {
        registerFunctionTool: vi.fn((def) => { stMocks.registeredTools.set(def.name, def); }),
        unregisterFunctionTool: vi.fn((name) => { stMocks.registeredTools.delete(name); }),
    },
}));

import { createDefaultConfig } from '../src/core/config/blueprints.js';
import { exportCartridge, applyCartridgeSelective } from '../src/core/config/cartridges.js';
import { buildTabPatch, listUserContent } from '../src/core/config/reset.js';
import { createSeededRng, buildDiceDirectives } from '../src/core/dice/dice.js';
import { composePromptZones } from '../src/core/prompt/composer.js';
import { buildCyoaDirective, STARTER_CYOA_CONTEXT_SLOTS } from '../src/core/prompt/cyoa.js';
import { buildClerkMessages } from '../src/modules/clerk-protocol.js';
import { npcsModule, createNpcRecord } from '../src/modules/npcs.js';
import { customTrackersModule } from '../src/modules/custom-trackers.js';
import { createEncounter } from '../src/core/combat/combat-engine.js';
import { evaluateEventPacks } from '../src/core/scripting/declarative-engine.js';
import { buildHostStateSnapshot, runScriptBeforeGenerate } from '../src/core/scripting/script-engine.js';
import { normalizeScriptDef } from '../src/core/scripting/script-schema.js';
import { createClerkController } from '../src/host/clerk.js';
import { createDecisionsController } from '../src/host/decisions-agent.js';
import { syncNativeTools } from '../src/host/tools.js';
import {
    buildDecisionsRequestBody,
    normalizeDecisionsResponse,
    buildFallbackDecisionMessages,
    parseFallbackDecisionResponse,
    buildPreTurnDecisionQuestions,
    applyPreTurnDecisionAnswers,
    buildPostTurnDecisionQuestions,
    applyPostTurnDecisionAnswers,
    resolveNarrativeBranchDecision,
    applyBiasToBranchProbabilities,
    buildCombatAiDecisionQuestion,
    selectCombatAiMoveFromDecision,
} from '../src/core/decisions/decisions.js';

function makeMemoryStore(initial = {}, cfgGetter = () => createDefaultConfig('full_rpg')) {
    const states = {
        world: { location: 'Watchtower', time: 'Day 1, 09:00 PM', cast: {} },
        npcs: { records: {}, ignoredNames: [], casting: null },
        customTrackers: customTrackersModule.empty(),
        rpgSheet: { pc: { name: 'Alex', level: 3, hp: 28, maxHp: 28, willpower: 20, maxWillpower: 20, attributes: { DEX: 16 }, skills: [{ name: 'Stealth', bonus: 5 }], statuses: [] }, party: {}, quests: [] },
        ...initial,
    };
    return {
        getState: (m) => states[m],
        getAllState: () => states,
        recordUserEdit: vi.fn((mod, { delta }) => {
            if (mod === 'npcs') states.npcs = npcsModule.apply(states.npcs, delta, { source: 'user', config: cfgGetter() }).state;
            if (mod === 'customTrackers') states.customTrackers = customTrackersModule.apply(states.customTrackers, delta, { source: 'user', config: cfgGetter() }).state;
            return { id: 'user_edit' };
        }),
        recordEntry: vi.fn(() => ({ id: 'entry_1' })),
        compact: vi.fn(() => ({ compacted: 0, archived: [] })),
    };
}

beforeEach(() => {
    stMocks.sendDecisionsRequest.mockReset();
    stMocks.sendLlmRequest.mockReset();
    stMocks.registeredTools.clear();
});

describe('Decisions API Core Protocol & Fallback Emulation', () => {
    it('builds valid /api/v1/decisions bodies and normalizes noul, choice, score, multi_extract_text, and refusals', () => {
        const questions = {
            is_hostile: { type: 'noul', instructions: 'Hostile?' },
            stance: { type: 'choice', instructions: 'Pick stance', criteria: { attack: 'Attack', flee: 'Flee' } },
            danger: { type: 'score', instructions: 'Danger', criteria: ['Low', 'Medium', 'High'] },
            enemies: { type: 'multi_extract_text', instructions: 'Enemies' },
            blocked: { type: 'noul', instructions: 'Blocked' },
        };
        const body = buildDecisionsRequestBody({ model: 'typesafe/jev-1.14', state: { text: 'Ambush!' }, questions, sessionId: 'sess-1' });
        expect(body).toMatchObject({ model: 'typesafe/jev-1.14', session_id: 'sess-1', state: { text: 'Ambush!' } });

        const norm = normalizeDecisionsResponse({
            id: 'gen-1',
            model: 'typesafe/jev-1.14',
            answers: {
                is_hostile: { type: 'noul', noul: 1.4 },
                stance: { type: 'choice', probabilities: { ATTACK: 0.75, flee: 0.25 } },
                danger: { type: 'score', probabilities: { 0: 0.1, 1: 0.2, 2: 0.7 } },
                enemies: { type: 'multi_extract_text', value: 'Bandit Chief, Scout' },
                blocked: { type: 'refusal' },
            },
        }, questions);

        expect(norm.answers.is_hostile.noul).toBe(1);
        expect(norm.answers.stance).toMatchObject({ type: 'choice', choice: 'attack', probabilities: { attack: 0.75, flee: 0.25 } });
        expect(norm.answers.danger.score).toBeCloseTo(1.6, 3);
        expect(norm.answers.enemies.value).toEqual(['Bandit Chief', 'Scout']);
        expect(norm.answers.blocked).toEqual({ type: 'refusal', refused: true });
    });

    it('emulates /api/v1/decisions cleanly over chat-completion JSON fallback', () => {
        const questions = {
            gate: { type: 'noul', instructions: 'Combat active?' },
            path: { type: 'choice', instructions: 'Pick path', criteria: { a: 'Sneak', b: 'Charge' } },
        };
        const msgs = buildFallbackDecisionMessages({ state: 'Guards patrol.', questions });
        expect(msgs[0].content).toContain('POST /api/v1/decisions');
        expect(msgs[1].content).toContain('Guards patrol.');

        const parsed = parseFallbackDecisionResponse(
            '<think>reasoning</think>\n```json\n{"answers":{"gate":{"type":"noul","noul":0.82},"path":{"type":"choice","choice":"a","probabilities":{"a":0.7,"b":0.3}}},}\n```',
            questions
        );
        expect(parsed.ok).toBe(true);
        expect(parsed.answers.gate.noul).toBe(0.82);
        expect(parsed.answers.path.choice).toBe('a');
    });
});

describe('Hybrid Host Controller Transport & Fallback', () => {
    it('calls direct /v1/decisions when configured and falls back to ST profile in hybrid mode', async () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.decisions.enabled = true;
        cfg.decisions.mode = 'hybrid';
        cfg.decisions.apiKey = 'or-key-123';
        const store = makeMemoryStore({}, () => cfg);
        const logs = [];
        const ctrl = createDecisionsController({ store, getConfig: () => cfg, logPrompt: (j, m) => logs.push({ j, m }) });

        // 1. Direct succeeds
        stMocks.sendDecisionsRequest.mockResolvedValueOnce({
            answers: { is_valid: { type: 'noul', noul: 0.95 }, material: { type: 'choice', choice: 'steel', probabilities: { steel: 0.95, wood: 0.05 } } },
        });
        const t1 = await ctrl.testDecisionsConnection();
        expect(t1.ok).toBe(true);
        expect(t1.transport).toBe('direct');
        expect(stMocks.sendDecisionsRequest).toHaveBeenCalledTimes(1);

        // 2. Direct fails -> hybrid falls back to sendLlmRequest
        stMocks.sendDecisionsRequest.mockRejectedValueOnce(new Error('503 Unavailable'));
        stMocks.sendLlmRequest.mockResolvedValueOnce('{"answers":{"is_valid":{"type":"noul","noul":0.9},"material":{"type":"choice","choice":"steel"}}}');
        const t2 = await ctrl.testDecisionsConnection();
        expect(t2.ok).toBe(true);
        expect(t2.transport).toBe('profile_fallback');

        // 3. Direct-only fails without fallback
        cfg.decisions.mode = 'direct';
        stMocks.sendDecisionsRequest.mockRejectedValueOnce(new Error('401 Unauthorized'));
        const t3 = await ctrl.testDecisionsConnection(cfg.decisions);
        expect(t3.ok).toBe(false);
        expect(t3.transport).toBe('direct');
    });
});

describe('Pre-Turn Batched Decisions (Lorebook, NPC Casting, CYOA, Combat Nudge)', () => {
    it('batches lorebook, NPC casting, CYOA slots, and combat nudge into one request and applies results', async () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.decisions.enabled = true;
        cfg.npcs.injectionLimit = 2;
        cfg.cyoa.targetCount = 3;
        cfg.cyoa.slots = [
            { type: 'NORMAL', label: 'Direct Action', mode: 'pinned' },
            { type: 'NORMAL', label: 'Dialogue', mode: 'pinned' },
            STARTER_CYOA_CONTEXT_SLOTS[0], // Tactical / Combat Maneuver (decision)
            STARTER_CYOA_CONTEXT_SLOTS[1], // Stealth / Subterfuge (decision)
        ];

        const store = makeMemoryStore({
            npcs: {
                records: {
                    mara: createNpcRecord({ name: 'Mara', role: 'Guard Captain', injection: 'auto' }),
                    lyra: createNpcRecord({ name: 'Lyra', role: 'Baker', injection: 'auto' }),
                },
                ignoredNames: [],
                casting: null,
            },
        }, () => cfg);

        const loreEntries = [
            { id: 'Book::1', title: 'Shadow Guild', keys: ['guild'], content: 'Assassins operating in the watchtower.', readOnly: true },
            { id: 'Book::2', title: 'Harvest Festival', keys: ['festival'], content: 'Annual town baking contest.', readOnly: true },
        ];

        const built = buildPreTurnDecisionQuestions({
            config: cfg,
            state: store.getAllState(),
            loreEntries,
            npcCandidates: [
                { key: 'mara', rec: store.getState('npcs').records.mara },
                { key: 'lyra', rec: store.getState('npcs').records.lyra },
            ],
            freeNpcSlots: 1,
            recentText: 'Steel glints in the watchtower corridor.',
            userText: 'I ambush the Shadow Guild sentry!',
        });

        expect(Object.keys(built.questions)).toEqual(
            expect.arrayContaining(['lore__0', 'lore__1', 'cast__0', 'cast__1', 'cyoa__2', 'cyoa__3', 'combat__pre_turn'])
        );

        const applied = applyPreTurnDecisionAnswers({
            config: cfg,
            meta: built.meta,
            answers: {
                lore__0: { type: 'noul', noul: 0.88 },
                lore__1: { type: 'noul', noul: 0.12 },
                cast__0: { type: 'noul', noul: 0.84 }, // Mara
                cast__1: { type: 'noul', noul: 0.2 },  // Lyra
                cyoa__2: { type: 'noul', noul: 0.91 }, // Combat maneuver
                cyoa__3: { type: 'noul', noul: 0.41 }, // Stealth (below 0.55)
                combat__pre_turn: { type: 'noul', noul: 0.9 },
            },
        });

        expect(applied.activatedLoreIds).toEqual(['Book::1']);
        expect(applied.selectedCastNpcKeys).toHaveLength(1);
        expect(applied.selectedCastNpcKeys[0].key).toBe('mara');
        expect(applied.selectedCyoaSlots.map(s => s.label)).toEqual(['Direct Action', 'Dialogue', 'Tactical / Combat Maneuver']);
        expect(applied.combatPreTurnNudge).toContain('StartTacticalCombat');

        // Verify CYOA directive & npcs projection use those exact selections
        const cyoaText = buildCyoaDirective(cfg.cyoa, applied.selectedCyoaSlots);
        expect(cyoaText).toContain('exactly 3');
        expect(cyoaText).toContain('Tactical / Combat Maneuver');
        expect(cyoaText).not.toContain('Stealth / Subterfuge');

        store.recordUserEdit('npcs', { delta: { setCasting: { selected: applied.selectedCastNpcKeys, seq: 1 } } });
        const npcProj = npcsModule.projectForPrompt(store.getState('npcs'), { config: cfg, recentText: '' });
        expect(npcProj.plan.full.map(f => f.key)).toEqual(['mara']);

        const composed = composePromptZones({
            config: cfg,
            state: store.getAllState(),
            modules: { npcs: npcsModule },
            activeCyoaSlots: applied.selectedCyoaSlots,
            pendingDecisionDirectives: [applied.combatPreTurnNudge],
        });
        expect(composed.dynamicText).toContain('<Decision_Combat_Nudge>');
        expect(composed.dynamicText).toContain('Tactical / Combat Maneuver');
    });
});

describe('Narrative Branch Resolution (Dice Alternative) & Tool Coexistence', () => {
    const branches = [
        { id: 'triumph', label: 'Clean Vault', tier: 'triumph', description: 'Leaps cleanly across the chasm.' },
        { id: 'mixed', label: 'Scraped Edge', tier: 'mixed', description: 'Makes it across but drops a potion.' },
        { id: 'fail', label: 'Slip & Fall', tier: 'failure', description: 'Loses footing and slides into the pit.' },
    ];

    it('supports weighted_roll, argmax, and Difficulty/Drama bias shifting', () => {
        const rawProbs = { triumph: 0.4, mixed: 0.4, fail: 0.2 };
        const gritty = applyBiasToBranchProbabilities(rawProbs, branches, 2);
        const heroic = applyBiasToBranchProbabilities(rawProbs, branches, -2);
        expect(gritty.fail).toBeGreaterThan(rawProbs.fail);
        expect(heroic.triumph).toBeGreaterThan(rawProbs.triumph);

        const argmaxRes = resolveNarrativeBranchDecision({
            who: 'Alex',
            forAction: 'Vault the chasm',
            branches,
            answer: { type: 'choice', choice: 'triumph', probabilities: { triumph: 0.65, mixed: 0.25, fail: 0.1 } },
            resolutionStyle: 'argmax',
            bias: 0,
        });
        expect(argmaxRes.chosen.id).toBe('triumph');
        expect(argmaxRes.formatted).toContain('Argmax');

        const rollRes = resolveNarrativeBranchDecision({
            who: 'Alex',
            forAction: 'Vault the chasm',
            branches,
            answer: { type: 'choice', choice: 'triumph', probabilities: { triumph: 0.5, mixed: 0.3, fail: 0.2 } },
            resolutionStyle: 'weighted_roll',
            bias: 0,
            rng: createSeededRng(42),
        });
        expect(rollRes.ok).toBe(true);
        expect(['triumph', 'mixed', 'fail']).toContain(rollRes.chosen.id);
        expect(rollRes.formatted).toContain('Weighted Roll');
    });

    it('registers tools and prompt rules according to engineCoexistence (dice_only / decisions_only / hybrid)', async () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.diceStrictness = 'full';
        cfg.decisions.enabled = true;
        cfg.decisions.mode = 'profile';
        const store = makeMemoryStore({}, () => cfg);
        const decisions = createDecisionsController({ store, getConfig: () => cfg });
        const runtime = {
            store,
            decisions,
            getConfig: () => cfg,
            getActiveCombat: () => null,
            getActiveLewdCombat: () => null,
            getActiveScripts: () => [],
            getRecentText: () => 'Standing on the ledge.',
            startCombat: vi.fn(),
        };

        // Hybrid: both RollTheDice and ResolveNarrativeBranch
        cfg.decisions.tasks.branchResolution.engineCoexistence = 'hybrid';
        syncNativeTools(runtime);
        expect(stMocks.registeredTools.has('RollTheDice')).toBe(true);
        expect(stMocks.registeredTools.has('ResolveNarrativeBranch')).toBe(true);
        expect(buildDiceDirectives({ strictness: 'full', decisionsBranchMode: 'hybrid' }).staticText).toContain('ResolveNarrativeBranch');

        // Decisions Only: only ResolveNarrativeBranch
        cfg.decisions.tasks.branchResolution.engineCoexistence = 'decisions_only';
        syncNativeTools(runtime);
        expect(stMocks.registeredTools.has('RollTheDice')).toBe(false);
        expect(stMocks.registeredTools.has('ResolveNarrativeBranch')).toBe(true);

        // Execute ResolveNarrativeBranch tool end-to-end
        stMocks.sendLlmRequest.mockResolvedValueOnce('{"answers":{"branch":{"type":"choice","choice":"mixed","probabilities":{"triumph":0.2,"mixed":0.7,"fail":0.1}}}}');
        cfg.decisions.tasks.branchResolution.resolutionStyle = 'argmax';
        const toolOut = await stMocks.registeredTools.get('ResolveNarrativeBranch').action({
            who: 'Alex',
            forAction: 'Pick lock',
            context: 'Rusty mechanism',
            branches,
        });
        expect(toolOut).toContain('Scraped Edge');
    });
});

describe('3-Stage Combat Gate, Post-Turn Auto-Trigger & Clerk Gatekeeper', () => {
    it('blocks premature combat tool calls via Mid-Turn Gate and allows verified combat', async () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.decisions.enabled = true;
        cfg.decisions.mode = 'direct';
        const store = makeMemoryStore({}, () => cfg);
        const decisions = createDecisionsController({ store, getConfig: () => cfg });
        const startCombat = vi.fn();
        const runtime = {
            store,
            decisions,
            getConfig: () => cfg,
            getActiveCombat: () => null,
            getActiveLewdCombat: () => null,
            getActiveScripts: () => [],
            getRecentText: () => 'The merchant raises an eyebrow during haggling.',
            startCombat,
        };
        syncNativeTools(runtime);

        // Blocked when noul < 0.7
        stMocks.sendDecisionsRequest.mockResolvedValueOnce({ answers: { gate: { type: 'noul', noul: 0.18 } } });
        const blocked = await stMocks.registeredTools.get('StartTacticalCombat').action({ enemies: ['Merchant'] });
        expect(blocked).toContain('Blocked by Decisions Combat Gate');
        expect(startCombat).not.toHaveBeenCalled();

        // Allowed when noul >= 0.7
        stMocks.sendDecisionsRequest.mockResolvedValueOnce({ answers: { gate: { type: 'noul', noul: 0.92 } } });
        const allowed = await stMocks.registeredTools.get('StartTacticalCombat').action({ enemies: ['Assassin'] });
        expect(allowed).toContain('Tactical Combat Board opened');
        expect(startCombat).toHaveBeenCalledWith({ mode: 'tactical', enemyNames: ['Assassin'] });
    });

    it('gates Clerk modules and skips Clerk completely on idle chatter turns', async () => {
        const cfg = createDefaultConfig('narrative_adventure');
        cfg.decisions.enabled = true;
        cfg.decisions.mode = 'direct';
        const store = makeMemoryStore({}, () => cfg);

        const built = buildPostTurnDecisionQuestions({
            config: cfg,
            state: store.getAllState(),
            latestAssistantText: 'They shared a quiet laugh over tea.',
        });
        const skipped = applyPostTurnDecisionAnswers({
            config: cfg,
            meta: built.meta,
            answers: Object.fromEntries(Object.keys(built.questions).map(k => [k, { type: 'noul', noul: 0.05 }])),
        });
        expect(skipped.shouldSkipClerk).toBe(true);
        expect(skipped.shouldRunChronicleAgent).toBe(false);

        // Filtered Clerk message only includes triggered modules
        const clerkMsgs = buildClerkMessages({
            config: cfg,
            state: store.getAllState(),
            latestAssistantText: 'Alex handed Mara 50 gold.',
            allowedModules: ['bonds'],
        });
        expect(clerkMsgs[0].content).toContain('"bonds"');
        expect(clerkMsgs[0].content).not.toContain('"world"');
        expect(clerkMsgs[0].content).not.toContain('"factions"');

        // Integration with createClerkController preparePostTurn
        const clerk = createClerkController({
            store,
            getConfig: () => cfg,
            preparePostTurn: async () => ({ shouldSkipClerk: true, triggeredClerkModules: [] }),
        });
        const res = await clerk.enqueueClerkTurn({ msgIndex: 0, reason: 'message_received' });
        expect(res.skipped).toBe(true);
        expect(stMocks.sendLlmRequest).not.toHaveBeenCalled();
    });

    it('extracts combat enemies post-turn and flags auto-launch + Chronicle Gate', () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.decisions.enabled = true;
        const built = buildPostTurnDecisionQuestions({
            config: cfg,
            state: {},
            latestAssistantText: 'Two Iron Wolves burst from the thicket and slash at Alex!',
        });
        const applied = applyPostTurnDecisionAnswers({
            config: cfg,
            meta: built.meta,
            answers: {
                combat__post_turn: { type: 'noul', noul: 0.94 },
                combat__enemies: { type: 'multi_extract_text', value: ['Iron Wolf 1', 'Iron Wolf 2'] },
                lore__chronicle_gate: { type: 'noul', noul: 0.81 },
            },
        });
        expect(applied.combatTrigger.startCombat).toBe(true);
        expect(applied.combatTrigger.enemies).toEqual(['Iron Wolf 1', 'Iron Wolf 2']);
        expect(applied.shouldRunChronicleAgent).toBe(true);
    });
});

describe('Tactical Combat AI Move Selector & Custom Decisions / EventPacks', () => {
    it('selects legal tactical combat moves via choice decision', async () => {
        const board = createEncounter({
            mode: 'tactical',
            gridSize: 8,
            units: [
                { id: 'pc', name: 'Alex', side: 'ally', x: 2, y: 2, hp: 25, maxHp: 25 },
                { id: 'e1', name: 'Goblin', side: 'enemy', x: 3, y: 2, hp: 14, maxHp: 14, range: 1 },
            ],
        });
        const built = buildCombatAiDecisionQuestion({ board, unitId: 'e1' });
        expect(Object.keys(built.questions.move.criteria)).toContain('atk_pc');
        const move = selectCombatAiMoveFromDecision({
            answer: { type: 'choice', choice: 'atk_pc', probabilities: { atk_pc: 0.9, defend: 0.1 } },
            candidates: built.candidates,
        });
        expect(move).toEqual({ actorId: 'e1', type: 'attack', targetId: 'pc' });
    });

    it('evaluates custom watcher list and semantic EventPack rules with hostState.decisions', async () => {
        const cfg = createDefaultConfig('scripted_game');
        cfg.decisions.enabled = true;
        cfg.decisions.customList = [
            {
                id: 'oath_broken',
                name: 'Oath Broken',
                enabled: true,
                phase: 'pre_turn',
                type: 'noul',
                threshold: 0.7,
                instructions: 'Did the player break their knightly oath?',
                effectType: 'prompt_directive',
                directiveText: 'Remember the fallen paladin curse takes hold.',
            },
            {
                id: 'alarm_raised',
                name: 'Alarm Raised',
                enabled: true,
                phase: 'pre_turn',
                type: 'noul',
                threshold: 0.6,
                instructions: 'Was an alarm raised?',
                effectType: 'tracker_update',
                trackerId: 'heist',
                trackerField: 'alert',
                trackerOp: 'add',
                trackerValue: '25',
            },
        ];

        const script = normalizeScriptDef({
            id: 'oath_script',
            name: 'Oath Script',
            language: 'declarative',
            schema: { honor: { type: 'number', default: 10 } },
            eventPacks: [
                {
                    id: 'betrayal_rule',
                    once: true,
                    decision: { id: 'secret_betrayal', instructions: 'Did an ally betray the PC?', threshold: 0.75 },
                    when: [{ path: 'honor', op: '>', value: 0 }],
                    then: { set: { honor: 0 }, injectEvent: 'Betrayal triggered!' },
                },
            ],
        });

        const built = buildPreTurnDecisionQuestions({
            config: cfg,
            state: {},
            activeScripts: [script],
            userText: 'I steal the relic and break my vow.',
        });
        expect(Object.keys(built.questions)).toEqual(
            expect.arrayContaining(['custom__oath_broken', 'custom__alarm_raised', 'ep__oath_script__secret_betrayal'])
        );

        const applied = applyPreTurnDecisionAnswers({
            config: cfg,
            meta: built.meta,
            answers: {
                custom__oath_broken: { type: 'noul', noul: 0.89 },
                custom__alarm_raised: { type: 'noul', noul: 0.78 },
                ep__oath_script__secret_betrayal: { type: 'noul', noul: 0.86 },
            },
        });
        expect(applied.customDirectives[0]).toContain('fallen paladin curse');
        expect(applied.trackerMutations[0]).toMatchObject({ trackerId: 'heist', field: 'alert', op: 'add', value: '25' });
        expect(applied.hostDecisions.secret_betrayal.triggered).toBe(true);

        const hostState = buildHostStateSnapshot({ decisions: applied.hostDecisions });
        const scriptRes = await runScriptBeforeGenerate({
            script,
            scriptState: { data: { honor: 10 }, firedEvents: [] },
            hostState,
        });
        expect(scriptRes.state.data.honor).toBe(0);
        expect(scriptRes.promptInjection).toContain('Betrayal triggered!');

        const condRes = evaluateEventPacks([
            { id: 'c2', when: [{ decision: 'oath_broken' }], then: { unlockFlag: 'cursed' } },
        ], {}, [], { hostState });
        expect(condRes.data.flags).toContain('cursed');
    });
});

describe('Cartridge Redaction & Tab Reset Safety', () => {
    it('redacts decisions.apiKey on cartridge export and preserves local apiKey on import and reset', () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.decisions.enabled = true;
        cfg.decisions.apiKey = 'secret-live-key';
        cfg.decisions.customList = [{ id: 'w1', name: 'Watcher 1', instructions: 'Test?' }];

        const cart = exportCartridge({ name: 'Test', config: cfg, groups: ['decisions'] });
        expect(cart.payload.decisions.apiKey).toBe('');
        expect(cart.payload.decisions.enabled).toBe(true);
        expect(cart.payload.decisions.customList).toHaveLength(1);

        const localTarget = createDefaultConfig('full_rpg');
        localTarget.decisions.apiKey = 'my-existing-key';
        const imported = applyCartridgeSelective(localTarget, cart, ['decisions']);
        expect(imported.config.decisions.apiKey).toBe('my-existing-key');
        expect(imported.config.decisions.enabled).toBe(true);

        const defaults = createDefaultConfig('full_rpg');
        expect(listUserContent(cfg, defaults, ['workers'])).toEqual([
            'Decisions API key',
            'custom decisions list (1)',
        ]);
        const kept = buildTabPatch(cfg, defaults, ['workers']);
        expect(kept.decisions.apiKey).toBe('secret-live-key');
        expect(kept.decisions.customList).toHaveLength(1);
    });
});
