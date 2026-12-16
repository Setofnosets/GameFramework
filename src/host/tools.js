/**
 * Dynamic SillyTavern Native Function Tool registration via ToolManager.
 * Registers/unregisters RollTheDice, RollTheDiceD100, StartTacticalCombat, StartTraditionalCombat, StartLewdCombat.
 */

import { ToolManager } from './st.js';
import { resolveCommittedRoll } from '../core/dice/dice.js';
import { buildToolDescription, buildToolSchemaFromActions, extractToolArgs } from '../core/scripting/script-schema.js';
import { hasFightingPlayer } from '../modules/rpg-sheet.js';
import { canTriggerLewdTool } from '../core/combat/lewd-combat.js';

const MANAGED_TOOLS = [
    'RollTheDice',
    'RollTheDiceD100',
    'ResolveNarrativeBranch',
    'StartTacticalCombat',
    'StartTraditionalCombat',
    'StartLewdCombat',
    'CreateAreaMap',
];
let registeredScriptTools = [];

function safeUnregister(name) {
    try { ToolManager?.unregisterFunctionTool?.(name); } catch { /* ignore */ }
}

export function syncNativeTools(runtime) {
    if (!ToolManager || typeof ToolManager.registerFunctionTool !== 'function') return;

    const cfg = runtime.getConfig();
    const boardActive = Boolean(runtime.getActiveCombat() || runtime.getActiveLewdCombat());

    for (const name of MANAGED_TOOLS) safeUnregister(name);
    for (const name of registeredScriptTools) safeUnregister(name);
    registeredScriptTools = [];
    if (!cfg.enabled) return;

    const decisionsActive = Boolean(cfg.decisions?.enabled && cfg.decisions?.tasks?.branchResolution?.enabled && runtime.decisions);
    const coexistence = decisionsActive ? (cfg.decisions?.tasks?.branchResolution?.engineCoexistence || 'hybrid') : 'dice_only';
    const registerDice = coexistence === 'dice_only' || coexistence === 'hybrid';
    const registerBranches = decisionsActive && (coexistence === 'decisions_only' || coexistence === 'hybrid');

    // 1. Commitment-Protocol Dice Tools (registered when diceStrictness != 'off' and no board active)
    if (cfg.diceStrictness && cfg.diceStrictness !== 'off' && !boardActive) {
        if (registerDice) {
            ToolManager.registerFunctionTool({
                name: 'RollTheDice',
                displayName: 'RollTheDice (GameFramework)',
                description: 'Roll a deterministic die check. You MUST commit to a numeric DC before rolling.',
                parameters: {
                    type: 'object',
                    properties: {
                        who: { type: 'string', description: 'Character making the check' },
                        forAction: { type: 'string', description: 'Action being attempted' },
                        formula: { type: 'string', description: 'Dice formula, e.g. 1d20+4' },
                        dc: { type: 'number', description: 'Committed Difficulty Class before rolling' },
                        compare: { type: 'string', enum: ['auto', 'gte', 'lte'], description: 'Comparison mode (auto: d100 roll-under, else gte)' },
                    },
                    required: ['who', 'forAction', 'dc'],
                },
                action: async (args) => {
                    const res = resolveCommittedRoll({
                        who: args?.who || 'PC',
                        forAction: args?.forAction || 'Check',
                        formula: args?.formula || '1d20',
                        dc: args?.dc,
                        compare: args?.compare || 'auto',
                    });
                    return res.ok ? res.formatted : `Error: ${res.error}`;
                },
                formatMessage: (args) => `🎲 Rolling ${args?.formula || '1d20'} vs DC ${args?.dc} for ${args?.who || 'PC'}...`,
            });

            ToolManager.registerFunctionTool({
                name: 'RollTheDiceD100',
                displayName: 'RollTheDiceD100 (GameFramework)',
                description: 'Roll a deterministic d100 percentile check with a committed target DC.',
                parameters: {
                    type: 'object',
                    properties: {
                        who: { type: 'string' },
                        forAction: { type: 'string' },
                        dc: { type: 'number', description: 'Target threshold' },
                    },
                    required: ['who', 'forAction', 'dc'],
                },
                action: async (args) => {
                    const res = resolveCommittedRoll({
                        who: args?.who || 'PC',
                        forAction: args?.forAction || 'Percentile Check',
                        formula: '1d100',
                        dc: args?.dc,
                    });
                    return res.ok ? res.formatted : `Error: ${res.error}`;
                },
            });
        }

        if (registerBranches) {
            ToolManager.registerFunctionTool({
                name: 'ResolveNarrativeBranch',
                displayName: 'Resolve Narrative Branch (Decisions)',
                description: 'Propose 2-5 possible outcome paths forward with situational context; the Decision Engine weighs their plausibility and selects the canonical outcome.',
                parameters: {
                    type: 'object',
                    properties: {
                        who: { type: 'string', description: 'Character attempting the action' },
                        forAction: { type: 'string', description: 'Action or dilemma being resolved' },
                        context: { type: 'string', description: 'Relevant situational leverage, hazards, stakes, or advantages' },
                        branches: {
                            type: 'array',
                            description: '2 to 5 distinct candidate outcome paths forward',
                            items: {
                                type: 'object',
                                properties: {
                                    id: { type: 'string' },
                                    label: { type: 'string' },
                                    tier: { type: 'string', enum: ['triumph', 'success', 'mixed', 'complication', 'failure'] },
                                    description: { type: 'string' },
                                },
                                required: ['label', 'tier', 'description'],
                            },
                        },
                    },
                    required: ['who', 'forAction', 'branches'],
                },
                action: async (args) => {
                    const res = await runtime.decisions.resolveNarrativeBranch({
                        who: args?.who || 'PC',
                        forAction: args?.forAction || 'Action',
                        context: args?.context || '',
                        branches: args?.branches || [],
                    });
                    return res.ok ? res.formatted : `Error: ${res.error}`;
                },
                formatMessage: (args) => `⚖️ Evaluating ${Array.isArray(args?.branches) ? args.branches.length : 0} outcome path(s) for ${args?.who || 'PC'} (${args?.forAction || 'action'})...`,
            });
        }
    }

    // 2. Combat Board Launch Tools (PR #35: suppressed during defeat aftermath when !hasFightingPlayer)
    const fightingAlive = !cfg.modules?.rpgSheet || hasFightingPlayer(runtime.store.getState('rpgSheet'));
    if (cfg.modules?.combat && !boardActive && fightingAlive) {
        const style = cfg.combat?.style || 'tactical';
        const recentScene = runtime.getRecentText?.(4) || '';
        const runCombatGate = async (kind, participants) => {
            if (!cfg.decisions?.enabled || !cfg.decisions?.tasks?.combatDetection?.enabled || !cfg.decisions?.tasks?.combatDetection?.midTurnGate || !runtime.decisions) {
                return { allowed: true };
            }
            return await runtime.decisions.verifyCombatToolCall({ kind, participants, recentText: recentScene });
        };

        if (style === 'tactical') {
            ToolManager.registerFunctionTool({
                name: 'StartTacticalCombat',
                displayName: 'Start Tactical Grid Combat',
                description: 'Launch the authoritative Tactical Grid Combat Board when concrete hostilities begin.',
                parameters: {
                    type: 'object',
                    properties: {
                        enemies: { type: 'array', items: { type: 'string' }, description: 'Enemy names' },
                    },
                },
                action: async (args) => {
                    const enemies = args?.enemies || ['Bandit'];
                    const gate = await runCombatGate('combat', enemies);
                    if (!gate.allowed) {
                        return `Blocked by Decisions Combat Gate (confidence ${Math.round((gate.probability || 0) * 100)}% < ${Math.round((gate.threshold || 0.7) * 100)}%): concrete hostilities have not yet begun. Continue narrating the tension.`;
                    }
                    runtime.startCombat({ mode: 'tactical', enemyNames: enemies });
                    return 'Tactical Combat Board opened. Wait for the player to complete combat.';
                },
            });
        } else if (style === 'traditional') {
            ToolManager.registerFunctionTool({
                name: 'StartTraditionalCombat',
                displayName: 'Start Traditional Turn-Based Combat',
                description: 'Launch the Traditional Turn-Based Combat Board when concrete hostilities begin.',
                parameters: {
                    type: 'object',
                    properties: {
                        enemies: { type: 'array', items: { type: 'string' }, description: 'Enemy names' },
                    },
                },
                action: async (args) => {
                    const enemies = args?.enemies || ['Bandit'];
                    const gate = await runCombatGate('combat', enemies);
                    if (!gate.allowed) {
                        return `Blocked by Decisions Combat Gate (confidence ${Math.round((gate.probability || 0) * 100)}% < ${Math.round((gate.threshold || 0.7) * 100)}%): concrete hostilities have not yet begun. Continue narrating the tension.`;
                    }
                    runtime.startCombat({ mode: 'traditional', enemyNames: enemies });
                    return 'Traditional Combat Board opened. Wait for the player to complete combat.';
                },
            });
        }

        if (cfg.combat?.lewdEnabled) {
            ToolManager.registerFunctionTool({
                name: 'StartLewdCombat',
                displayName: 'Start Lewd Combat Board',
                description: 'Launch the opt-in Lewd Combat Board for an intimate contest.',
                parameters: {
                    type: 'object',
                    properties: {
                        partners: { type: 'array', items: { type: 'string' }, description: 'Partner names' },
                        isContest: { type: 'boolean', description: 'True when there is an explicit stakes/winner contest' },
                    },
                },
                action: async (args) => {
                    const check = canTriggerLewdTool({
                        triggerMode: cfg.combat?.lewdTriggerMode || 'competitions',
                        isContest: Boolean(args?.isContest),
                        cooldownTurnsRemaining: runtime.getLewdCooldown?.() || 0,
                    });
                    if (!check.allowed) {
                        return `Blocked: ${check.reason}`;
                    }
                    const partners = args?.partners || ['Partner'];
                    const gate = await runCombatGate('lewd', partners);
                    if (!gate.allowed) {
                        return `Blocked by Decisions Combat Gate (confidence ${Math.round((gate.probability || 0) * 100)}% < ${Math.round((gate.threshold || 0.7) * 100)}%): intimate contest has not yet begun.`;
                    }
                    runtime.startLewdCombat({ partnerNames: partners });
                    return 'Lewd Combat Board opened.';
                },
            });
        }
    }

    // 3. Per-Script Dynamic Function Tools (Script_<Name>)
    if (cfg.modules?.scripting && typeof runtime.getActiveScripts === 'function') {
        for (const script of runtime.getActiveScripts()) {
            if (!script.toolEnabled || !script.toolName) continue;
            ToolManager.registerFunctionTool({
                name: script.toolName,
                displayName: `${script.icon || '⚙'} ${script.name}`,
                description: buildToolDescription(script),
                parameters: buildToolSchemaFromActions(script),
                action: async (args) => {
                    const out = await runtime.invokeScriptTool(script.id, args?.action, extractToolArgs(args));
                    return JSON.stringify(out?.toolResult ?? { ok: true });
                },
            });
            registeredScriptTools.push(script.toolName);
        }
    }

    // 4. Spatial Map Architect Tool
    if (cfg.modules?.dungeonMaps && runtime.mapArchitect) {
        ToolManager.registerFunctionTool({
            name: 'CreateAreaMap',
            displayName: 'Create Area Map (GameFramework)',
            description: 'Generate a two-pass locked Dungeon Reality spatial map for an unmapped location.',
            parameters: {
                type: 'object',
                properties: {
                    siteName: { type: 'string', description: 'Name of the site/dungeon' },
                    scale: { type: 'string', enum: ['dungeon', 'interior', 'settlement'] },
                },
                required: ['siteName'],
            },
            action: async (args) => {
                const site = await runtime.mapArchitect.generateSiteMap({
                    siteName: args?.siteName || 'Uncharted Site',
                    scale: args?.scale || 'dungeon',
                });
                return `Mapped ${site.name} (${Object.keys(site.areas).length} areas).`;
            },
        });
    }
}
