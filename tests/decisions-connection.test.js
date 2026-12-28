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
    BRANCH_TONE_PRESETS,
    applyBranchTonePreset,
    resolveEffectiveBranchConfig,
    buildDecisionsRequestBody,
    normalizeDecisionsResponse,
    buildFallbackDecisionMessages,
    parseFallbackDecisionResponse,
    buildPreTurnDecisionQuestions,
    applyPreTurnDecisionAnswers,
    buildPostTurnDecisionQuestions,
    applyPostTurnDecisionAnswers,
    buildNarrativeBranchRubric,
    validateProposedBranches,
    computePacingMomentumShift,
    resolveNarrativeBranchDecision,
    applyBranchSteeringProbabilities,
    applyBiasToBranchProbabilities,
    resolveBranchActorSummary,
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
        cfg.lorebook.strategy = 'legacy'; // test legacy per-entry lore__i batching path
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
            skill: 'none',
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
        ]);
        expect(listUserContent(cfg, defaults, ['decisions'])).toEqual([
            'custom decisions list (1)',
        ]);
        const keptWorkers = buildTabPatch(cfg, defaults, ['workers']);
        expect(keptWorkers.decisions.apiKey).toBe('secret-live-key');
        expect(keptWorkers.decisions.customList).toHaveLength(1);
        expect(keptWorkers.decisions.enabled).toBe(true);

        const keptDecisions = buildTabPatch(cfg, defaults, ['decisions']);
        expect(keptDecisions.decisions.apiKey).toBe('secret-live-key');
        expect(keptDecisions.decisions.customList).toHaveLength(1);
        expect(keptDecisions.decisions.enabled).toBe(false);
    });
});

describe('Proposal Tier-Spread Guardrail (validateProposedBranches & ResolveNarrativeBranch)', () => {
    it('rejects single-tier and all-positive branch sets, accepts mixed+complication, and honors enforceTierSpread=false', () => {
        const twoSuccess = validateProposedBranches([
            { id: 's1', label: 'Quick Vault', tier: 'success', description: 'Clears the wall easily.' },
            { id: 's2', label: 'Quiet Climb', tier: 'success', description: 'Scales the bricks quietly.' },
        ]);
        expect(twoSuccess.ok).toBe(false);
        expect(twoSuccess.error).toContain('Tier spread guardrail');

        const twoMixed = validateProposedBranches([
            { id: 'm1', label: 'Scraped Knee', tier: 'mixed', description: 'Crosses with a minor bruise.' },
            { id: 'm2', label: 'Loud Landing', tier: 'mixed', description: 'Crosses but drops a coin.' },
        ]);
        expect(twoMixed.ok).toBe(false);
        expect(twoMixed.error).toContain('Tier spread guardrail');

        const allPositive = validateProposedBranches([
            { id: 't1', label: 'Flawless Leap', tier: 'triumph', description: 'Lands silently with advantage.' },
            { id: 's1', label: 'Solid Crossing', tier: 'success', description: 'Gets across cleanly.' },
        ]);
        expect(allPositive.ok).toBe(false);
        expect(allPositive.error).toContain('Tier spread guardrail');

        const mixedAndComplication = validateProposedBranches([
            { id: 'm1', label: 'Costly Cross', tier: 'mixed', description: 'Makes it across but tears cloak.' },
            { id: 'c1', label: 'Alerted Patrol', tier: 'complication', description: 'Boots scrape stone and draw a guard.' },
        ]);
        expect(mixedAndComplication.ok).toBe(true);
        expect(mixedAndComplication.branches).toHaveLength(2);

        const bypassedSingle = validateProposedBranches(
            [
                { id: 's1', label: 'Path A', tier: 'success', description: 'Succeeds A.' },
                { id: 's2', label: 'Path B', tier: 'success', description: 'Succeeds B.' },
            ],
            { enforceTierSpread: false }
        );
        expect(bypassedSingle.ok).toBe(true);

        const bypassedPositive = validateProposedBranches(
            [
                { id: 't1', label: 'Triumph', tier: 'triumph', description: 'Best.' },
                { id: 's1', label: 'Success', tier: 'success', description: 'Good.' },
            ],
            { enforceTierSpread: false }
        );
        expect(bypassedPositive.ok).toBe(true);
    });

    it('returns guardrail error and makes zero API/LLM calls when ResolveNarrativeBranch tool receives invalid tier spread', async () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.diceStrictness = 'full';
        cfg.decisions.enabled = true;
        cfg.decisions.mode = 'hybrid';
        cfg.decisions.apiKey = 'or-key-123';
        cfg.decisions.tasks.branchResolution.enforceTierSpread = true;

        const store = makeMemoryStore({}, () => cfg);
        const decisions = createDecisionsController({ store, getConfig: () => cfg });
        syncNativeTools({
            store,
            decisions,
            getConfig: () => cfg,
            getActiveCombat: () => null,
            getActiveLewdCombat: () => null,
            getActiveScripts: () => [],
        });

        const tool = stMocks.registeredTools.get('ResolveNarrativeBranch');
        expect(tool).toBeDefined();

        const singleTierOut = await tool.action({
            who: 'Alex',
            forAction: 'Pick the lock',
            skill: 'none',
            context: 'Iron door in watchtower',
            branches: [
                { id: 's1', label: 'Clean Pick', tier: 'success', description: 'Opens quietly.' },
                { id: 's2', label: 'Fast Pick', tier: 'success', description: 'Opens quickly.' },
            ],
        });
        expect(singleTierOut).toContain('Tier spread guardrail');

        const allPositiveOut = await tool.action({
            who: 'Alex',
            forAction: 'Charm the sentry',
            skill: 'none',
            context: 'Bluffing at the gate',
            branches: [
                { id: 't1', label: 'Dazzling Bluff', tier: 'triumph', description: 'Sentry hands over the keys.' },
                { id: 's1', label: 'Passable Lie', tier: 'success', description: 'Sentry waves Alex through.' },
            ],
        });
        expect(allPositiveOut).toContain('Tier spread guardrail');
        expect(stMocks.sendDecisionsRequest).not.toHaveBeenCalled();
        expect(stMocks.sendLlmRequest).not.toHaveBeenCalled();
    });
});

describe('Tone Presets, Temperature & Fail-Forward Steering', () => {
    it('applyBranchTonePreset updates tone parameters while preserving user steering and structural settings', () => {
        const userCfg = {
            enabled: true,
            tonePreset: 'grounded',
            bias: 0,
            temperature: 1.0,
            failForwardBoost: 0,
            pacingMomentum: false,
            engineCoexistence: 'decisions_only',
            resolutionStyle: 'argmax',
            triggerFrequency: 'dramatic',
            targetBranchCount: 4,
            enforceTierSpread: false,
            consequenceFocuses: ['tactical', 'social'],
            proposalGuidance: 'Always include social witnesses.',
            steeringNotes: 'Honor exhaustion penalties strictly.',
        };

        for (const presetId of ['gritty', 'fail_forward', 'chaotic']) {
            const preset = BRANCH_TONE_PRESETS[presetId];
            const updated = applyBranchTonePreset(userCfg, presetId);
            expect(updated.tonePreset).toBe(preset.id);
            expect(updated.bias).toBe(preset.bias);
            expect(updated.temperature).toBe(preset.temperature);
            expect(updated.failForwardBoost).toBe(preset.failForwardBoost);
            expect(updated.pacingMomentum).toBe(preset.pacingMomentum);

            expect(updated.steeringNotes).toBe(userCfg.steeringNotes);
            expect(updated.proposalGuidance).toBe(userCfg.proposalGuidance);
            expect(updated.consequenceFocuses).toEqual(userCfg.consequenceFocuses);
            expect(updated.engineCoexistence).toBe(userCfg.engineCoexistence);
            expect(updated.resolutionStyle).toBe(userCfg.resolutionStyle);
            expect(updated.triggerFrequency).toBe(userCfg.triggerFrequency);
            expect(updated.targetBranchCount).toBe(userCfg.targetBranchCount);
            expect(updated.enforceTierSpread).toBe(userCfg.enforceTierSpread);
        }
    });

    it('sharpens probabilities at low temperature, flattens at high temperature, and shifts failure to mixed/complication with failForwardBoost', () => {
        const branches = [
            { id: 'triumph', label: 'Triumph', tier: 'triumph', description: 'Clean win' },
            { id: 'mixed', label: 'Mixed', tier: 'mixed', description: 'Win at cost' },
            { id: 'comp', label: 'Complication', tier: 'complication', description: 'New trouble' },
            { id: 'fail', label: 'Failure', tier: 'failure', description: 'Hard setback' },
        ];
        const raw = { triumph: 0.5, mixed: 0.25, comp: 0.15, fail: 0.1 };

        const unit = applyBranchSteeringProbabilities(raw, branches, { temperature: 1.0 });
        const lowTemp = applyBranchSteeringProbabilities(raw, branches, { temperature: 0.45 });
        const highTemp = applyBranchSteeringProbabilities(raw, branches, { temperature: 1.8 });

        expect(lowTemp.triumph).toBeGreaterThan(unit.triumph);
        const unitSpread = Math.max(...Object.values(unit)) - Math.min(...Object.values(unit));
        const highTempSpread = Math.max(...Object.values(highTemp)) - Math.min(...Object.values(highTemp));
        expect(highTempSpread).toBeLessThan(unitSpread);
        expect(highTemp.triumph).toBeLessThan(unit.triumph);
        expect(highTemp.fail).toBeGreaterThan(unit.fail);

        const baseEven = { triumph: 0.25, mixed: 0.25, comp: 0.25, fail: 0.25 };
        const baseOut = applyBranchSteeringProbabilities(baseEven, branches, { failForwardBoost: 0 });
        const boostedOut = applyBranchSteeringProbabilities(baseEven, branches, { failForwardBoost: 0.8 });

        expect(boostedOut.mixed).toBeGreaterThan(baseOut.mixed);
        expect(boostedOut.comp).toBeGreaterThan(baseOut.comp);
        expect(boostedOut.fail).toBeLessThan(baseOut.fail);
        expect((boostedOut.mixed + boostedOut.comp) / boostedOut.fail).toBeGreaterThan(
            (baseOut.mixed + baseOut.comp) / baseOut.fail
        );
    });
});

describe('Pacing Momentum & Controller branchHistory Tracking', () => {
    it('computes tension shift after 2+ wins, mercy shift after 2+ setbacks, and resets on mixed', () => {
        expect(computePacingMomentumShift([])).toBe(0);
        expect(computePacingMomentumShift(['triumph'])).toBe(0);
        expect(computePacingMomentumShift(['success', 'triumph'])).toBeGreaterThan(0);
        expect(computePacingMomentumShift(['triumph', 'success', 'triumph'])).toBeGreaterThan(
            computePacingMomentumShift(['success', 'triumph'])
        );

        expect(computePacingMomentumShift(['failure'])).toBe(0);
        expect(computePacingMomentumShift(['complication', 'failure'])).toBeLessThan(0);
        expect(computePacingMomentumShift(['failure', 'complication', 'failure'])).toBeLessThan(
            computePacingMomentumShift(['complication', 'failure'])
        );

        expect(computePacingMomentumShift(['triumph', 'success', 'mixed'])).toBe(0);
        expect(computePacingMomentumShift(['failure', 'complication', 'mixed'])).toBe(0);
        expect(computePacingMomentumShift(['mixed', 'success'])).toBe(0);
    });

    it('tracks branchHistory across resolveNarrativeBranch, fires onBranchHistoryChanged, sends recentBranchOutcomes, shifts odds, and supports reset/restore', async () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.decisions.enabled = true;
        cfg.decisions.mode = 'direct';
        cfg.decisions.apiKey = 'or-key-123';
        cfg.decisions.tasks.branchResolution.resolutionStyle = 'argmax';
        cfg.decisions.tasks.branchResolution.pacingMomentum = true;

        const store = makeMemoryStore({}, () => cfg);
        const historyEvents = [];
        const ctrl = createDecisionsController({
            store,
            getConfig: () => cfg,
            onBranchHistoryChanged: (hist) => historyEvents.push(hist),
        });

        const branches = [
            { id: 'win', label: 'Clean Strike', tier: 'triumph', description: 'Overwhelms the guard.' },
            { id: 'cost', label: 'Trading Blows', tier: 'mixed', description: 'Lands a hit but takes a graze.' },
            { id: 'slip', label: 'Parried Back', tier: 'failure', description: 'Guard turns the blade aside.' },
        ];

        // Turn 1: win (triumph)
        stMocks.sendDecisionsRequest.mockResolvedValueOnce({
            answers: { branch: { type: 'choice', choice: 'win', probabilities: { win: 0.7, cost: 0.2, slip: 0.1 } } },
        });
        const r1 = await ctrl.resolveNarrativeBranch({ who: 'Alex', forAction: 'Strike 1', branches });
        expect(r1.ok).toBe(true);
        expect(r1.chosen.tier).toBe('triumph');
        expect(ctrl.getBranchHistory()).toEqual(['triumph']);
        expect(historyEvents).toEqual([['triumph']]);
        expect(stMocks.sendDecisionsRequest.mock.calls[0][0].state.recentBranchOutcomes).toBeUndefined();

        // Turn 2: win (triumph) - state includes recentBranchOutcomes: ['triumph']
        stMocks.sendDecisionsRequest.mockResolvedValueOnce({
            answers: { branch: { type: 'choice', choice: 'win', probabilities: { win: 0.7, cost: 0.2, slip: 0.1 } } },
        });
        const r2 = await ctrl.resolveNarrativeBranch({ who: 'Alex', forAction: 'Strike 2', branches });
        expect(r2.chosen.tier).toBe('triumph');
        expect(ctrl.getBranchHistory()).toEqual(['triumph', 'triumph']);
        expect(historyEvents[1]).toEqual(['triumph', 'triumph']);
        expect(stMocks.sendDecisionsRequest.mock.calls[1][0].state.recentBranchOutcomes).toEqual(['triumph']);

        // Turn 3: 2 trailing wins -> recentBranchOutcomes passed, momentumShift > 0, odds shift toward failure/away from triumph
        const turn3Raw = { win: 0.5, cost: 0.3, slip: 0.2 };
        stMocks.sendDecisionsRequest.mockResolvedValueOnce({
            answers: { branch: { type: 'choice', choice: 'cost', probabilities: turn3Raw } },
        });
        const r3 = await ctrl.resolveNarrativeBranch({ who: 'Alex', forAction: 'Strike 3', branches });
        expect(stMocks.sendDecisionsRequest.mock.calls[2][0].state.recentBranchOutcomes).toEqual(['triumph', 'triumph']);
        expect(r3.momentumShift).toBeGreaterThan(0);
        expect(r3.probabilities.slip).toBeGreaterThan(turn3Raw.slip);
        expect(r3.probabilities.win).toBeLessThan(turn3Raw.win);

        // Reset and restore
        ctrl.resetSessionState();
        expect(ctrl.getBranchHistory()).toEqual([]);

        ctrl.setBranchHistory(['failure', 'complication']);
        expect(ctrl.getBranchHistory()).toEqual(['failure', 'complication']);

        stMocks.sendDecisionsRequest.mockResolvedValueOnce({
            answers: { branch: { type: 'choice', choice: 'win', probabilities: turn3Raw } },
        });
        const r4 = await ctrl.resolveNarrativeBranch({ who: 'Alex', forAction: 'Recovery', branches });
        expect(stMocks.sendDecisionsRequest.mock.calls[3][0].state.recentBranchOutcomes).toEqual(['failure', 'complication']);
        expect(r4.momentumShift).toBeLessThan(0);
        expect(r4.probabilities.win).toBeGreaterThan(turn3Raw.win);
        expect(r4.probabilities.slip).toBeLessThan(turn3Raw.slip);
    });
});

describe('Effective Branch Config, Rubric, Dice Directives, Prompt Composer & Tool Coexistence', () => {
    it('activates branches without dice in decisions_only mode when diceStrictness=off', () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.diceStrictness = 'off';
        cfg.combat.style = 'tactical';
        cfg.decisions.enabled = true;
        cfg.decisions.tasks.branchResolution.engineCoexistence = 'decisions_only';
        cfg.decisions.tasks.branchResolution.triggerFrequency = 'inherit';

        const eff = resolveEffectiveBranchConfig(cfg);
        expect(eff.branchesActive).toBe(true);
        expect(eff.diceActive).toBe(false);
        expect(eff.decisionsBranchMode).toBe('decisions_only');

        const store = makeMemoryStore({}, () => cfg);
        const decisions = createDecisionsController({ store, getConfig: () => cfg });
        syncNativeTools({
            store,
            decisions,
            getConfig: () => cfg,
            getActiveCombat: () => null,
            getActiveLewdCombat: () => null,
            getActiveScripts: () => [],
        });

        expect(stMocks.registeredTools.has('ResolveNarrativeBranch')).toBe(true);
        expect(stMocks.registeredTools.has('RollTheDice')).toBe(false);
        expect(stMocks.registeredTools.has('RollTheDiceD100')).toBe(false);

        const dir = buildDiceDirectives({
            strictness: 'off',
            branchStrictness: eff.branchStrictness,
            decisionsBranchMode: eff.decisionsBranchMode,
            branchRubric: buildNarrativeBranchRubric(eff.branchConfig),
        });
        expect(dir.staticText).toContain('<Dice_Rules>');
        expect(dir.staticText).toContain('ResolveNarrativeBranch');
        expect(dir.staticText).not.toContain('RollTheDice');
        expect(dir.staticText.toLowerCase()).not.toContain('roll');

        const composed = composePromptZones({ config: cfg, state: store.getAllState(), modules: {} });
        expect(composed.staticText).toContain('<Dice_Rules>');
        expect(composed.staticText).toContain('ResolveNarrativeBranch');
        expect(composed.staticText).not.toContain('RollTheDice');
        expect(composed.staticText).not.toMatch(/\brolls?\b/i);
    });

    it('activates ResolveNarrativeBranch via independent triggerFrequency=dramatic when diceStrictness=off in hybrid mode', () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.diceStrictness = 'off';
        cfg.decisions.enabled = true;
        cfg.decisions.tasks.branchResolution.engineCoexistence = 'hybrid';
        cfg.decisions.tasks.branchResolution.triggerFrequency = 'dramatic';

        const eff = resolveEffectiveBranchConfig(cfg);
        expect(eff.branchesActive).toBe(true);
        expect(eff.diceActive).toBe(false);
        expect(eff.branchStrictness).toBe('dramatic');

        const store = makeMemoryStore({}, () => cfg);
        const decisions = createDecisionsController({ store, getConfig: () => cfg });
        syncNativeTools({
            store,
            decisions,
            getConfig: () => cfg,
            getActiveCombat: () => null,
            getActiveLewdCombat: () => null,
            getActiveScripts: () => [],
        });
        expect(stMocks.registeredTools.has('ResolveNarrativeBranch')).toBe(true);
        expect(stMocks.registeredTools.has('RollTheDice')).toBe(false);
    });

    it('preserves ResolveNarrativeBranch guidance alongside [RNG_QUEUE] in Narration Combat for hybrid and decisions_only', () => {
        for (const mode of ['hybrid', 'decisions_only']) {
            const cfg = createDefaultConfig('full_rpg');
            cfg.modules.combat = true;
            cfg.combat.style = 'narration';
            cfg.diceStrictness = 'full';
            cfg.decisions.enabled = true;
            cfg.decisions.tasks.branchResolution.engineCoexistence = mode;

            const dir = buildDiceDirectives({
                strictness: mode === 'hybrid' ? 'full' : 'off',
                branchStrictness: 'full',
                useQueue: true,
                queueText: '[RNG_QUEUE]\nd20: 14, 7\n[/RNG_QUEUE]',
                decisionsBranchMode: mode,
            });
            expect(dir.staticText).toContain('ResolveNarrativeBranch');
            expect(dir.staticText).toContain('[RNG_QUEUE]');
            expect(dir.dynamicText).toContain('[RNG_QUEUE]');

            const composed = composePromptZones({ config: cfg, state: {}, modules: {} });
            expect(composed.staticText).toContain('ResolveNarrativeBranch');
            expect(composed.staticText).toContain('[RNG_QUEUE]');
            expect(composed.dynamicText).toContain('[RNG_QUEUE]');
        }
    });

    it('threads consequenceFocuses, proposalGuidance, targetBranchCount, steeringNotes, and preset evaluationHint into rubric, prompt, tool schema, and Decision API payload', async () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.diceStrictness = 'full';
        cfg.decisions.enabled = true;
        cfg.decisions.mode = 'direct';
        cfg.decisions.apiKey = 'or-key-123';
        cfg.decisions.tasks.branchResolution = {
            ...applyBranchTonePreset(cfg.decisions.tasks.branchResolution, 'gritty'),
            consequenceFocuses: ['tactical', 'social'],
            proposalGuidance: 'Highlight tavern witnesses and escape routes.',
            steeringNotes: 'Penalize heavy armor on rooftop leaps.',
            targetBranchCount: 4,
        };

        const rubric = buildNarrativeBranchRubric(cfg.decisions.tasks.branchResolution);
        expect(rubric).toContain('Propose 4 distinct, concrete outcome branches');
        expect(rubric).toContain('Physical / Tactical');
        expect(rubric).toContain('Social / Political');
        expect(rubric).toContain('Highlight tavern witnesses and escape routes.');

        const composed = composePromptZones({ config: cfg, state: {}, modules: {} });
        expect(composed.staticText).toContain('<Dice_Rules>');
        expect(composed.staticText).toContain('Physical / Tactical');
        expect(composed.staticText).toContain('Social / Political');
        expect(composed.staticText).toContain('Highlight tavern witnesses and escape routes.');

        const store = makeMemoryStore({}, () => cfg);
        const decisions = createDecisionsController({ store, getConfig: () => cfg });
        syncNativeTools({
            store,
            decisions,
            getConfig: () => cfg,
            getActiveCombat: () => null,
            getActiveLewdCombat: () => null,
            getActiveScripts: () => [],
        });

        const tool = stMocks.registeredTools.get('ResolveNarrativeBranch');
        expect(tool.description).toContain('Propose 4 possible outcome paths');
        expect(tool.parameters.properties.branches.description).toContain('4 distinct candidate outcome paths');

        stMocks.sendDecisionsRequest.mockResolvedValueOnce({
            answers: {
                branch: {
                    type: 'choice',
                    choice: 'mixed',
                    probabilities: { triumph: 0.2, mixed: 0.5, fail: 0.3 },
                },
            },
        });
        await decisions.resolveNarrativeBranch({
            who: 'Alex',
            forAction: 'Leap across alley',
            context: 'Wearing iron breastplate in rain',
            branches: [
                { id: 'triumph', label: 'Clean Jump', tier: 'triumph', description: 'Lands silently.' },
                { id: 'mixed', label: 'Hard Landing', tier: 'mixed', description: 'Lands loudly, twisting ankle.' },
                { id: 'fail', label: 'Drop to Cobbles', tier: 'failure', description: 'Slips into alley below.' },
            ],
        });

        expect(stMocks.sendDecisionsRequest).toHaveBeenCalledTimes(1);
        const payload = stMocks.sendDecisionsRequest.mock.calls[0][0];
        const instr = payload.questions.branch.instructions;
        expect(instr).toContain(BRANCH_TONE_PRESETS.gritty.evaluationHint);
        expect(instr).toContain('Penalize heavy armor on rooftop leaps.');
    });
});

describe('Branch Actor Grounding (resolveBranchActorSummary)', () => {
    const richState = {
        world: {
            pc: { outfit: 'Dark cloak', visibleCondition: 'Slightly winded' },
            cast: {
                lyra: {
                    name: 'Lyra Vance',
                    presence: 'present',
                    outfit: 'Traveler leathers',
                    position: 'Flanking left',
                    visibleCondition: 'Alert',
                },
                varek: {
                    name: 'Varek Thorne',
                    presence: 'present',
                    outfit: 'Guildmaster coat',
                    position: 'Behind the desk',
                    visibleCondition: 'Calm',
                },
            },
        },
        rpgSheet: {
            pc: {
                name: 'Alex',
                level: 4,
                className: 'Rogue',
                hp: 30,
                maxHp: 32,
                willpower: 18,
                maxWillpower: 20,
                attributes: { DEX: 17 },
                skills: [{ name: 'Acrobatics', bonus: 6 }],
                statuses: ['Focused'],
            },
            party: {
                lyra: {
                    name: 'Lyra Vance',
                    level: 3,
                    className: 'Ranger',
                    hp: 24,
                    maxHp: 26,
                    willpower: 16,
                    maxWillpower: 16,
                    attributes: { PER: 15 },
                    skills: [{ name: 'Tracking', bonus: 4 }],
                    statuses: [],
                },
            },
        },
        npcs: {
            records: {
                lyra: createNpcRecord({
                    name: 'Lyra Vance',
                    role: 'Scout',
                    personality: 'Sharp-eyed and cautious',
                    agenda: 'Find her missing brother',
                }),
                varek: createNpcRecord({
                    name: 'Varek Thorne',
                    role: 'Guildmaster',
                    species: 'Human',
                    alignment: 'Lawful Neutral',
                    personality: 'Calculating diplomat',
                    agenda: 'Protect the Shadow Ledger',
                    readOnPc: 'Sees Alex as a useful wildcard',
                    notes: 'Controls harbor smuggling routes.',
                    imageTags: '1boy, silver beard, monocle, scar',
                    secrets: ['Actually poisoned the former Baron'],
                }),
            },
        },
        bonds: {
            characters: {
                varek: {
                    name: 'Varek Thorne',
                    mood: 'Guarded',
                    meters: { affection: 25, trust: 40 },
                    notes: 'Respects competence.',
                },
            },
        },
    };

    it('resolves PC by name and alias "PC"', () => {
        const byName = resolveBranchActorSummary({ who: 'Alex', state: richState, userName: 'Alex' });
        expect(byName).toMatchObject({
            role: 'PC',
            name: 'Alex',
            level: 4,
            className: 'Rogue',
            hp: '30/32',
            willpower: '18/20',
            attributes: { DEX: 17 },
            skills: ['Acrobatics(+9)'], // +6 training, +3 from DEX 17
            statuses: ['Focused'],
            outfit: 'Dark cloak',
            condition: 'Slightly winded',
        });

        const byAlias = resolveBranchActorSummary({ who: 'PC', state: richState, userName: 'Alex' });
        expect(byAlias).toEqual(byName);
    });

    it('resolves a Party Companion enriched with matching world.cast and npcs.records fields', () => {
        const companion = resolveBranchActorSummary({ who: 'Lyra', state: richState, userName: 'Alex' });
        expect(companion).toMatchObject({
            role: 'Party Companion',
            name: 'Lyra Vance',
            level: 3,
            className: 'Ranger',
            hp: '24/26',
            outfit: 'Traveler leathers',
            position: 'Flanking left',
            condition: 'Alert',
            npcRole: 'Scout',
            personality: 'Sharp-eyed and cautious',
            agenda: 'Find her missing brother',
        });
    });

    it('resolves a non-party NPC by merging npcs.records, world.cast, and bonds.characters while omitting imageTags and secrets', () => {
        const npc = resolveBranchActorSummary({ who: 'Varek Thorne', state: richState, userName: 'Alex' });
        expect(npc).toMatchObject({
            role: 'Guildmaster',
            name: 'Varek Thorne',
            species: 'Human',
            alignment: 'Lawful Neutral',
            personality: 'Calculating diplomat',
            agenda: 'Protect the Shadow Ledger',
            readOnPc: 'Sees Alex as a useful wildcard',
            notes: 'Controls harbor smuggling routes.',
            presence: 'present',
            outfit: 'Guildmaster coat',
            position: 'Behind the desk',
            condition: 'Calm',
        });
        expect(npc.bond).toContain('Mood: Guarded');
        expect(npc.bond).toContain('affection: 25');
        expect(npc.bond).toContain('trust: 40');
        expect(npc.bond).toContain('Respects competence.');

        expect(npc.imageTags).toBeUndefined();
        expect(npc.secrets).toBeUndefined();
        const serialized = JSON.stringify(npc);
        expect(serialized).not.toContain('silver beard');
        expect(serialized).not.toContain('poisoned the former Baron');
    });

    it('returns Unregistered Actor for unknown names without attaching PC stats', () => {
        const unknown = resolveBranchActorSummary({ who: 'Mysterious Stranger', state: richState, userName: 'Alex' });
        expect(unknown).toEqual({
            role: 'Unregistered Actor',
            name: 'Mysterious Stranger',
        });
        expect(unknown.hp).toBeUndefined();
        expect(unknown.level).toBeUndefined();
        expect(unknown.attributes).toBeUndefined();
        expect(unknown.skills).toBeUndefined();
    });
});

