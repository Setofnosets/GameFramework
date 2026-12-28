/**
 * Dynamic SillyTavern Native Function Tool registration via ToolManager.
 * Registers/unregisters RollTheDice, RollTheDiceD100, StartTacticalCombat, StartTraditionalCombat, StartLewdCombat.
 */

import { ToolManager } from './st.js';
import { resolveCommittedRoll } from '../core/dice/dice.js';
import { resolveEffectiveBranchConfig } from '../core/decisions/decisions.js';
import { buildToolDescription, buildToolSchemaFromActions, extractToolArgs } from '../core/scripting/script-schema.js';
import { branchVerdictOrders, diceVerdictOrders } from '../core/prompt/verdict-orders.js';
import { areStakesRequired, isDefeatOn, stakesHint } from '../modules/defeat.js';
import { hasFightingPlayer } from '../modules/rpg-sheet.js';
import { DIFFICULTY_GUIDE, findSheetUnit, listRollableSkills, resolveSkillCheck, splitChoiceSkill, stripFlatBonus } from '../core/rulesets/skill-check.js';
import { canTriggerLewdTool } from '../core/combat/lewd-combat.js';

const MANAGED_TOOLS = [
    'RollTheDice',
    'RollTheDiceD100',
    'ResolveNarrativeBranch',
    'StartTacticalCombat',
    'StartTraditionalCombat',
    'StartLewdCombat',
    'CreateAreaMap',
    'SearchLorebook',
    'ReadLoreEntry',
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

    const effBranch = resolveEffectiveBranchConfig(cfg);
    const registerDice = !boardActive && effBranch.diceActive;
    const registerBranches = !boardActive && effBranch.branchesActive && Boolean(runtime.decisions);

    // Shared skill check: the AI names a skill, the bonus comes from the sheet.
    const pcSkills = listRollableSkills({ state: runtime.store.getAllState?.() || {}, config: cfg });
    const skillParam = pcSkills.length ? {
        skill: { type: 'string', description: `The skill, attribute or save this uses, for anyone on the RPG Sheet; the game adds its bonus. The player has: ${pcSkills.map(s => s.name).join(', ')}. "none" for pure luck.` },
    } : {};
    /** { check, rollable, error }: `rollable` = the actor has a sheet, so typed bonuses don't count. */
    const readCheck = (args) => {
        const liveCfg = runtime.getConfig();
        const actor = { who: args?.who || 'PC', state: runtime.store.getAllState?.() || {}, userName: runtime.getUserName?.() || '' };
        const unit = findSheetUnit(actor);
        const skills = unit ? listRollableSkills({ unit, state: actor.state, config: liveCfg }) : [];
        if (!skills.length) return { check: null, rollable: false };
        const isPc = unit === actor.state.rpgSheet.pc;
        const picked = isPc ? splitChoiceSkill(runtime.getLastUserText?.() || '', skills).skill?.name : '';
        const asked = String(args?.skill || '').trim();
        const skill = (!asked || asked.toLowerCase() === 'none') && picked ? picked : asked;
        if (!skill) {
            return { rollable: true, error: `Error: not resolved. Call again with "skill": one of ${skills.map(s => s.name).join(', ')}, or "none".` };
        }
        return { rollable: true, skill, check: resolveSkillCheck({ ...actor, skill, config: liveCfg }) };
    };

    // Stakes: with the Defeat State on, the cost of losing is named before anything is resolved.
    const needStakes = areStakesRequired(cfg);
    const lossHint = isDefeatOn(cfg) ? stakesHint(runtime.store.getState('defeat')) : '';
    const stakesParam = (id, description) => (needStakes ? { [id]: { type: 'string', description: `${description}${lossHint}` } } : {});
    const rollStakes = stakesParam('onFailure', 'What happens if this fails, stated before rolling: one concrete change for the worse, never "nothing happens".');
    const rollRequired = ['who', 'forAction', ...(pcSkills.length ? ['skill'] : []), 'dc', ...(needStakes ? ['onFailure'] : [])];
    const missingStakes = (args) => needStakes && !String(args?.onFailure || '').trim()
        ? 'Error: not rolled. Call again with "onFailure": one concrete thing that happens if this fails.'
        : '';
    const rollResult = (res, args) => {
        if (!res.ok) return `Error: ${res.error}`;
        const cost = needStakes && ['fail', 'crit_fail'].includes(res.verdict) ? `\nStakes agreed before the roll: ${String(args.onFailure).trim()} This happens now.` : '';
        return `${res.formatted}${cost}\n${diceVerdictOrders(res.verdict)}`;
    };

    // 1a. Commitment-Protocol Dice Tools (decoupled from ResolveNarrativeBranch)
    if (registerDice) {
        // Roll-under: a bonus raises the target, 5 points for each +1 (what +1 is worth on a d20).
        const rollPercentile = ({ who, forAction, dc, check }, args) => rollResult(resolveCommittedRoll({
            who,
            forAction: check ? `${forAction}, ${check.label}` : forAction,
            formula: '1d100',
            dc: check && Number.isFinite(Number(dc)) ? Math.max(1, Math.min(99, Number(dc) + check.effective * 5)) : dc,
        }), args);

        ToolManager.registerFunctionTool({
            name: 'RollTheDice',
            displayName: 'RollTheDice (GameFramework)',
            description: 'Roll a deterministic die check. You MUST commit to a numeric DC before rolling.',
            parameters: {
                type: 'object',
                properties: {
                    who: { type: 'string', description: 'Character making the check' },
                    forAction: { type: 'string', description: 'Action being attempted' },
                    ...skillParam,
                    formula: { type: 'string', description: pcSkills.length ? 'Dice only, e.g. 1d20. Add a bonus only for someone who is not on the RPG Sheet.' : 'Dice formula, e.g. 1d20+4' },
                    dc: { type: 'number', description: `Committed Difficulty Class before rolling. For a d20: ${DIFFICULTY_GUIDE}.` },
                    compare: { type: 'string', enum: ['auto', 'gte', 'lte'], description: 'Comparison mode (auto: d100 roll-under, else gte)' },
                    ...rollStakes,
                },
                required: rollRequired,
            },
            action: async (args) => {
                const missing = missingStakes(args);
                if (missing) return missing;
                const { check, rollable, error } = readCheck(args);
                if (error) return error;
                const who = args?.who || 'PC';
                const forAction = args?.forAction || 'Check';
                const formula = rollable ? stripFlatBonus(args?.formula) : (args?.formula || '1d20');
                if (/^1?d100$/i.test(formula) && args?.compare !== 'gte') return rollPercentile({ who, forAction, dc: args?.dc, check }, args);
                let dc = args?.dc;
                // With decisions on, the model sets the difficulty from the scene; the narrator's number is the fallback.
                if (check && effBranch.branchesActive && /^1?d20$/i.test(formula) && Number.isFinite(Number(dc))) {
                    dc = await runtime.decisions?.judgeDifficulty?.({ who, forAction, recentText: runtime.getRecentText?.(4) || '' }) ?? dc;
                }
                const res = resolveCommittedRoll({
                    who,
                    forAction: check ? `${forAction}, ${check.label}` : forAction,
                    formula,
                    modifier: check?.effective || 0,
                    dc,
                    compare: args?.compare || 'auto',
                });
                return rollResult(res, args);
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
                    ...skillParam,
                    dc: { type: 'number', description: pcSkills.length ? 'Target threshold for someone unskilled; the game raises it for the skill' : 'Target threshold' },
                    ...rollStakes,
                },
                required: rollRequired,
            },
            action: async (args) => {
                const missing = missingStakes(args);
                if (missing) return missing;
                const { check, error } = readCheck(args);
                if (error) return error;
                return rollPercentile({ who: args?.who || 'PC', forAction: args?.forAction || 'Percentile Check', dc: args?.dc, check }, args);
            },
        });
    }

    // 1b. Narrative Branch Resolution Tool (Decisions Engine)
    if (registerBranches) {
        const brCfg = effBranch.branchConfig || {};
        const targetCount = Math.max(2, Math.min(5, Math.round(Number(brCfg.targetBranchCount) || 3)));
        const tierSpreadNote = brCfg.enforceTierSpread !== false
            ? ' Branches must span multiple distinct tiers, including at least one setback/costly tier (mixed, complication, or failure) alongside any positive tier.'
            : '';
        const failureNote = brCfg.requireFailureBranch !== false
            ? ` At least one branch must have the tier "failure": a real loss, not a success at a cost.${lossHint}`
            : '';

        ToolManager.registerFunctionTool({
            name: 'ResolveNarrativeBranch',
            displayName: 'Resolve Narrative Branch (Decisions)',
            description: `Propose ${targetCount} possible outcome paths forward (2-5 accepted) with situational context; the Decision Engine weighs their plausibility and selects the canonical outcome.${tierSpreadNote}${failureNote}`,
            parameters: {
                type: 'object',
                properties: {
                    who: { type: 'string', description: 'Character attempting the action' },
                    forAction: { type: 'string', description: 'Action or dilemma being resolved' },
                    ...skillParam,
                    context: { type: 'string', description: 'Relevant situational leverage, hazards and stakes. List the opposition\'s advantages as fully as the character\'s own.' },
                    branches: {
                        type: 'array',
                        description: `${targetCount} distinct candidate outcome paths forward (2 to 5 allowed).${tierSpreadNote}${failureNote}`,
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
                required: ['who', 'forAction', ...Object.keys(skillParam), 'branches'],
            },
            action: async (args) => {
                const { skill, error } = readCheck(args);
                if (error) return error;
                const res = await runtime.decisions.resolveNarrativeBranch({
                    who: args?.who || 'PC',
                    forAction: args?.forAction || 'Action',
                    context: args?.context || '',
                    skill: skill || '',
                    branches: args?.branches || [],
                });
                return res.ok ? `${res.formatted}\n${branchVerdictOrders(res.chosen.tier)}` : `Error: ${res.error}`;
            },
            formatMessage: (args) => `⚖️ Evaluating ${Array.isArray(args?.branches) ? args.branches.length : 0} outcome path(s) for ${args?.who || 'PC'} (${args?.forAction || 'action'})...`,
        });
    }

    // 2. Combat Board Launch Tools (PR #35: suppressed during defeat aftermath when !hasFightingPlayer)
    const fightingAlive = !cfg.modules?.rpgSheet || hasFightingPlayer(runtime.store.getState('rpgSheet'));
    if (cfg.modules?.combat && !boardActive && fightingAlive && !runtime.defeat?.blocksCombat()) {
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
                        ambush: { type: 'string', enum: ['none', 'party', 'enemy'], description: 'Who struck first by surprise: "party" if the player side ambushed the enemies, "enemy" if the enemies ambushed the party, otherwise "none".' },
                        ...stakesParam('ifDefeated', 'What the party loses if the enemies win or the party surrenders: one concrete, lasting consequence.'),
                    },
                },
                action: async (args) => {
                    const enemies = args?.enemies || ['Bandit'];
                    const gate = await runCombatGate('combat', enemies);
                    if (!gate.allowed) {
                        return `Blocked by Decisions Combat Gate (confidence ${Math.round((gate.probability || 0) * 100)}% < ${Math.round((gate.threshold || 0.7) * 100)}%): concrete hostilities have not yet begun. Continue narrating the tension.`;
                    }
                    runtime.startCombat({ mode: 'tactical', enemyNames: enemies, ...(['party', 'enemy'].includes(args?.ambush) ? { ambush: args.ambush } : {}), stakes: args?.ifDefeated });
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
                        ambush: { type: 'string', enum: ['none', 'party', 'enemy'], description: 'Who struck first by surprise: "party" if the player side ambushed the enemies, "enemy" if the enemies ambushed the party, otherwise "none".' },
                        ...stakesParam('ifDefeated', 'What the party loses if the enemies win or the party surrenders: one concrete, lasting consequence.'),
                    },
                },
                action: async (args) => {
                    const enemies = args?.enemies || ['Bandit'];
                    const gate = await runCombatGate('combat', enemies);
                    if (!gate.allowed) {
                        return `Blocked by Decisions Combat Gate (confidence ${Math.round((gate.probability || 0) * 100)}% < ${Math.round((gate.threshold || 0.7) * 100)}%): concrete hostilities have not yet begun. Continue narrating the tension.`;
                    }
                    runtime.startCombat({ mode: 'traditional', enemyNames: enemies, ...(['party', 'enemy'].includes(args?.ambush) ? { ambush: args.ambush } : {}), stakes: args?.ifDefeated });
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

    // 5. Proposal D: Narrator On-Demand Lorebook Tools
    const loreToolsOn = cfg.lorebook?.narratorToolsEnabled === true
        || (cfg.lorebook?.narratorToolsEnabled === undefined && cfg.lorebook?.strategy === 'full_stack');
    if (cfg.modules?.lorebookAgent && loreToolsOn && runtime.lorebook) {
        ToolManager.registerFunctionTool({
            name: 'SearchLorebook',
            displayName: 'Search Lorebook (GameFramework)',
            description: 'Search the active campaign lorebooks for people, places, factions, items, rules, or world lore not currently shown in full.',
            parameters: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: 'Keywords, entity names, or setting concepts to look up' },
                    category: { type: 'string', description: 'Optional category or folder name to narrow the search' },
                    limit: { type: 'number', description: 'Maximum results to return (1-8, default 5)' },
                },
                required: ['query'],
            },
            action: async (args) => {
                const query = String(args?.query || '').trim();
                const category = args?.category ? String(args.category).trim() : '';
                const limit = Math.min(8, Math.max(1, Math.floor(Number(args?.limit) || 5)));
                const raw = await runtime.lorebook.searchLocal?.(query, { category, limit });
                if (typeof raw === 'string') return raw;
                const hits = Array.isArray(raw) ? raw : [];
                if (!hits.length) return `No matching lorebook entries found for "${query}".`;

                const normalized = hits.map(item => {
                    const entry = item?.entry && typeof item.entry === 'object' ? item.entry : item;
                    const id = String(entry?.id || item?.id || '');
                    const title = String(entry?.title || item?.title || id || 'Untitled');
                    const content = String(entry?.content || item?.content || '');
                    const previewRaw = item?.preview || item?.summary || item?.card || entry?.preview || entry?.summary || content.replace(/\s+/g, ' ').trim();
                    const preview = String(previewRaw || '').slice(0, 160);
                    const exact = item?.exact !== undefined ? Boolean(item.exact) : (item?.matchType === 'exact');
                    const explicitNonExact = item?.exact === false;
                    return { id, title, content, preview, exact, explicitNonExact };
                });

                const returnFull = normalized.length <= 2 && normalized.every(h => h.content && !h.explicitNonExact);
                if (returnFull) {
                    return normalized.map(h => `### ${h.title} [${h.id}]\n${h.content}`).join('\n\n');
                }
                return normalized
                    .map(h => `- [${h.id}] ${h.title}: ${h.preview}${h.preview.length >= 160 ? '…' : ''}`)
                    .join('\n');
            },
            formatMessage: (args) => `📚 Searching lorebook for "${args?.query || ''}"...`,
        });

        ToolManager.registerFunctionTool({
            name: 'ReadLoreEntry',
            displayName: 'Read Lore Entry (GameFramework)',
            description: 'Read the full canonical text of specific lorebook entry IDs and pin them into active working memory for subsequent turns.',
            parameters: {
                type: 'object',
                properties: {
                    ids: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Lorebook entry IDs returned by SearchLorebook or <Lore_Index>',
                    },
                },
                required: ['ids'],
            },
            action: async (args) => {
                const rawIds = Array.isArray(args?.ids)
                    ? args.ids
                    : (typeof args?.ids === 'string' && args.ids.trim() ? args.ids.split(',') : []);
                const ids = [...new Set(rawIds.map(s => String(s || '').trim()).filter(Boolean))];
                if (!ids.length) return 'Error: Provide at least one lorebook entry ID.';

                const raw = await runtime.lorebook.readAndPinEntries?.(ids);
                if (typeof raw === 'string') return raw;
                const entries = Array.isArray(raw) ? raw : [];
                if (!entries.length) return `No lorebook entries found for ID(s): ${ids.join(', ')}.`;

                const formatted = entries.map(item => {
                    const entry = item?.entry && typeof item.entry === 'object' ? item.entry : item;
                    const id = String(entry?.id || item?.id || '');
                    const title = String(entry?.title || item?.title || id || 'Untitled');
                    const content = String(entry?.content || item?.content || '');
                    return `### ${title} [${id}]\n${content}`;
                }).join('\n\n');
                return `${formatted}\n\n[Pinned ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} to active lore memory.]`;
            },
            formatMessage: (args) => `📖 Reading ${Array.isArray(args?.ids) ? args.ids.length : 1} lorebook entr${Array.isArray(args?.ids) && args.ids.length === 1 ? 'y' : 'ies'}...`,
        });
    }
}
