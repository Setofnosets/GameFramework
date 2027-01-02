/**
 * SillyTavern lifecycle coordinator for GameFramework.
 * Connects pure core/modules, host Clerk & storage, and modular UI surfaces.
 */

import {
    eventSource,
    event_types,
    getContext,
    getActiveCharacterIdentity,
    getActiveSillyTavernPersona,
    claimInternalPrompt,
    name1,
    saveChat,
} from './st.js';
import { invalidateChatCommitGuards } from './pass-affinity.js';
import {
    getEffectiveConfig,
    createStoreAdapter,
    saveChatRuntimeSlot,
    loadChatRuntimeSlot,
} from './storage.js';
import { computeEquipmentBonuses } from '../core/economy/economy.js';
import { architectEncounterWithAi, chooseAiTurnWithAgent } from './combat-agent.js';
import { narrateLewdBeat, compileLewdTechniqueWithAi } from './lewd-prose.js';
import { generateCharacterWithAi, buildQuickStartCampaign, commitCharacterDraftToRuntime } from './character-creator.js';
import * as characterLibrary from './character-library.js';
import { exportCartridge, validateCartridge, applyCartridgeSelective } from '../core/config/cartridges.js';
import { createClerkController } from './clerk.js';
import { runPendingFormFits } from './npc-forms.js';
import { createCastingDirector } from './casting-director.js';
import { createOffscreenLife } from './offscreen-life.js';
import { createRaceDraftRunner } from './race-drafts.js';
import { buildCompilerGrounding } from './class-grounding.js';
import { shouldAutoTriggerClerk } from '../modules/clerk-protocol.js';
import { createStateStore } from '../core/store/store.js';
import { composePromptZones } from '../core/prompt/composer.js';
import { isXpFreeStory, stripXpFromChat } from '../core/prompt/no-xp.js';
import { resolveEffectiveBranchConfig } from '../core/decisions/decisions.js';
import { listRollableSkills } from '../core/rulesets/skill-check.js';
import { stripOldCyoaFromChat } from '../core/prompt/cyoa.js';

import { worldModule } from '../modules/world.js';
import { notebookModule } from '../modules/notebook.js';
import { bondsModule } from '../modules/bonds.js';
import { npcsModule } from '../modules/npcs.js';
import { stripDialogueColors } from '../core/entities/dialogue-color.js';
import { customTrackersModule } from '../modules/custom-trackers.js';
import { chatterModule } from '../modules/chatter.js';
import { narratedCombatModule } from '../modules/narrated-combat.js';
import { defeatModule } from '../modules/defeat.js';
import { createDefeatDirector } from './defeat-director.js';
import { planningModule } from '../modules/planning.js';
import { isPlanBlocked } from '../modules/plan-run.js';
import { createPlanDirector } from './plan-director.js';
import { writingCraftModule } from '../modules/writing-craft.js';
import { rpgSheetModule, progressionSnapshotOutdated, hasFightingPlayer } from '../modules/rpg-sheet.js';
import { advancementSnapshotOutdated } from '../core/rulesets/advancement.js';
import { economyModule } from '../modules/economy-module.js';
import { factionsModule } from '../modules/factions.js';
import { skillsModule } from '../modules/skills-module.js';
import { worldProgressionModule } from '../modules/world-progression.js';
import { scriptsModule } from '../modules/scripts-module.js';
import { mapsModule } from '../modules/maps-module.js';
import { classSystemModule } from '../modules/class-system-module.js';
import { parseClassSystemAnnotations } from '../core/class-system/annotations.js';
import { computeActiveClassLoadout, isUnusedStarterClass, isPlaceholderClassName, slugifyClass } from '../core/class-system/engine.js';
import { getRuleset } from '../core/rulesets/rulesets.js';
import {
    compileClassCard,
    discoverClassesBroadly,
    compileAmbitionChecklist,
    compilePartyCompanionClasses,
    compileRaceCard,
    compileTransformationForm,
    discoverRaceOptions,
    listAvailableLorebooks,
    generateCustomRulesetWithAi,
} from './class-compiler.js';
import { compileSkillWithAi, compilePendingSkills } from './skill-compiler.js';
import {
    buildDefaultCodexBookName,
    mirrorCodexToLorebook,
    hydrateCodexFromLorebook,
} from './codex-lorebook.js';
import { createMapArchitectController } from './map-architect.js';
import { createVisualsController } from './visuals.js';
import { createCompanionController } from './companion.js';
import { diffTimeHours } from '../core/time/clock.js';
import { createTurnLedger } from '../core/scripting/turn-ledger.js';
import { advanceBranchTurn, advanceCombatOutcome, restoreCombatOutcome } from '../core/prompt/turn-handoff.js';
import { createReplyTracker, createScriptTurns, isToolContinuation } from '../core/scripting/script-turns.js';
import {
    buildHostStateSnapshot,
    hasAfterGenerateHook,
    initializeScriptState,
    runScriptAfterGenerate,
    runScriptBeforeGenerate,
    runScriptToolCall,
} from '../core/scripting/script-engine.js';
import { importMvuCardToScript, detectMvuCard } from '../core/scripting/mvu-importer.js';
import { draftScriptWithAi } from './script-wizard.js';
import { filterActiveScripts, needsScriptInit, parseCommandInvocation } from '../core/scripting/script-schema.js';
import { createEncounter, finalizeEncounter, PACING_PRESETS } from '../core/combat/combat-engine.js';
import { buildEnemyRoster, describeRoster } from '../core/combat/roster.js';
import { buildCombatUnitFromSheet, collectSubjectForms } from '../core/combat/unit-builder.js';
import { STARTER_SKILLS } from '../core/rulesets/skill-registry.js';
import { createLewdEncounter, canTriggerLewdTool } from '../core/combat/lewd-combat.js';
import { syncNativeTools } from './tools.js';
import { createLorebookAgentController } from './lorebook-agent.js';
import { createWorldProgressionRunner } from './world-progression-runner.js';
import { createDecisionsController } from './decisions-agent.js';
import { sceneSignature } from '../core/entities/npc-casting.js';

function scriptStateChanged(before, after) {
    const { updatedAt: _a, ...prev } = before || {};
    const { updatedAt: _b, ...next } = after || {};
    return JSON.stringify(prev) !== JSON.stringify(next);
}

export function createGameFrameworkRuntime({ uiCallbacks = {} } = {}) {
    const modules = {
        defeat: defeatModule,
        planning: planningModule,
        world: worldModule,
        notebook: notebookModule,
        bonds: bondsModule,
        npcs: npcsModule,
        customTrackers: customTrackersModule,
        chatter: chatterModule,
        narratedCombat: narratedCombatModule,
        writingCraft: writingCraftModule,
        rpgSheet: rpgSheetModule,
        economy: economyModule,
        factions: factionsModule,
        skills: skillsModule,
        worldProgression: worldProgressionModule,
        scripts: scriptsModule,
        maps: mapsModule,
        classSystem: classSystemModule,
    };

    let lastXray = null;
    let lastSentBondKeys = [];
    let lastScriptWorldTime = loadChatRuntimeSlot('lastScriptWorldTime', '');
    let activeCombat = loadChatRuntimeSlot('activeCombat', null);
    let activeLewdCombat = loadChatRuntimeSlot('activeLewdCombat', null);
    let pendingCombatOutcome = restoreCombatOutcome(loadChatRuntimeSlot('pendingCombatOutcome', null));
    let branchTurn = loadChatRuntimeSlot('branchTurn', null);
    let lewdCooldownTurns = 0;
    let turnCounter = 0;
    let clerkArmedForChat = false;
    let generationType = 'normal';
    let activeTurnLedger = createTurnLedger();
    let pendingScriptEvents = [];
    let activeCyoaSlots = null;
    let pendingDecisionDirectives = [];
    const initializingScriptIds = new Set();
    const attemptedInitIds = new Set();
    const normalizeChatId = (id) => String(id || '').replace(/\.jsonl$/i, '').trim();
    let activeChatId = normalizeChatId(getContext()?.chatId);
    let previousChatId = '';
    let previousCampaignBooks = [];

    const getCharKey = () => getActiveCharacterIdentity();
    const getConfig = () => getEffectiveConfig(getCharKey());

    const store = createStateStore({
        adapter: {
            ...createStoreAdapter(getConfig, () => lastSentBondKeys),
            applyContext: (moduleId) => {
                const base = {
                    config: getConfig(),
                    sentBondKeys: moduleId === 'bonds' ? lastSentBondKeys : undefined,
                };
                if (moduleId === 'classSystem') {
                    const rpg = store?.getState?.('rpgSheet');
                    const sk = store?.getState?.('skills');
                    return {
                        ...base,
                        level: rpg?.pc?.level || 1,
                        pcName: rpg?.pc?.name || name1 || '',
                        races: sk?.races || {},
                        forms: sk?.forms || {},
                    };
                }
                return base;
            },
        },
        modules: {
            world: worldModule,
            notebook: notebookModule,
            bonds: bondsModule,
            npcs: npcsModule,
            customTrackers: customTrackersModule,
            chatter: chatterModule,
            narratedCombat: narratedCombatModule,
            defeat: defeatModule,
            planning: planningModule,
            rpgSheet: rpgSheetModule,
            economy: economyModule,
            factions: factionsModule,
            skills: skillsModule,
            worldProgression: worldProgressionModule,
            scripts: scriptsModule,
            maps: mapsModule,
            classSystem: classSystemModule,
        },
        journalDepth: 200,
    });

    const scriptTurns = createScriptTurns({ store, getChat: () => getContext()?.chat || [] });
    /** Settles when the latest after-reply pass is done; anything that reads script state waits for it. */
    let afterReplyPass = Promise.resolve();
    const replyTracker = createReplyTracker((uid) => {
        afterReplyPass = afterReplyPass
            .then(() => runScriptsAfterReply(uid))
            .catch(err => console.error('[GameFramework] After-reply script pass failed:', err));
    });

    // Keeps each chat's stored point-allocation rules in step with the live game system (turned on
    // in another chat, pools edited, or switched from a dropdown). Recorded as a journaled edit so
    // earlier grants keep the rules they were made under.
    let syncingProgression = false;
    const syncProgressionSnapshot = () => {
        if (syncingProgression) return;
        const cfg = getConfig();
        if (!cfg.modules?.rpgSheet) return;
        const schema = getRuleset(cfg.rpg?.rulesetId, cfg.rpg?.customSchemas);
        const rpg = store.getState('rpgSheet');
        if (!progressionSnapshotOutdated(rpg, schema) && !advancementSnapshotOutdated(rpg, schema)) return;
        syncingProgression = true;
        try {
            store.recordUserEdit('rpgSheet', { delta: { applySchema: schema }, summary: `Synced point allocation / leveling rules (${schema.name})` });
        } finally {
            syncingProgression = false;
        }
    };

    const refreshAllUi = () => {
        try { syncProgressionSnapshot(); } catch (e) { console.warn('[GameFramework] Progression sync failed:', e); }
        try { uiCallbacks.onRefresh?.(); } catch (e) { console.error('[GameFramework] UI refresh error:', e); }
    };

    async function handlePostTurnDecisions({ latestAssistantText = '', msgIndex = -1, signal = null } = {}) {
        const config = getConfig();
        if (!config.enabled || !config.decisions?.enabled) return null;
        const chatId = getContext()?.chatId;
        const swipe = getContext()?.chat?.[msgIndex]?.swipe_id ?? 0;
        const post = await decisions.runPostTurnPass({
            latestAssistantText,
            recentText: getRecentText(4),
            combatBoardActive: Boolean(activeCombat || activeLewdCombat),
            askPlan: plans.asksAfter(),
            signal,
        });
        if (!post?.ok || post.skipped) return null;
        if (getContext()?.chatId === chatId) {
            defeat.onDecision(post.defeatVerdict, msgIndex, swipe);
            plans.onDecision(post.planVerdict, msgIndex, swipe);
        }

        if (post.customDirectives?.length) {
            pendingDecisionDirectives.push(...post.customDirectives);
        }

        // Stage 3 Post-Turn Combat / Lewd Combat auto-trigger
        const fightingAlive = !config.modules?.rpgSheet || hasFightingPlayer(store.getState('rpgSheet'));
        if (!activeCombat && !activeLewdCombat && config.modules?.combat && fightingAlive && !defeat.blocksCombat()) {
            const trig = post.combatTrigger;
            if (trig?.startCombat && trig.action !== 'off') {
                if (trig.action === 'auto_launch') {
                    startCombat({ mode: config.combat?.style || 'tactical', enemyNames: trig.enemies });
                } else if (trig.action === 'confirm_toast') {
                    uiCallbacks.onToasts?.([{
                        level: 'warning',
                        text: `Combat detected (${Math.round((trig.probability || 0) * 100)}%): ${trig.enemies.join(', ')}`,
                        actionLabel: 'Launch Combat',
                        onAction: () => startCombat({ mode: config.combat?.style || 'tactical', enemyNames: trig.enemies }),
                    }]);
                }
            } else if (config.combat?.lewdEnabled && trig?.startLewdCombat && trig.action !== 'off') {
                const check = canTriggerLewdTool({
                    triggerMode: config.combat?.lewdTriggerMode || 'competitions',
                    isContest: true,
                    cooldownTurnsRemaining: lewdCooldownTurns,
                });
                if (check.allowed) {
                    if (trig.action === 'auto_launch') {
                        startLewdCombat({ partnerNames: trig.partners });
                    } else if (trig.action === 'confirm_toast') {
                        uiCallbacks.onToasts?.([{
                            level: 'info',
                            text: `Intimate contest detected (${Math.round((trig.lewdProbability || 0) * 100)}%): ${trig.partners.join(', ')}`,
                            actionLabel: 'Launch Board',
                            onAction: () => startLewdCombat({ partnerNames: trig.partners }),
                        }]);
                    }
                }
            }
        }

        // Post-Turn Lorebook Chronicle Gate (decoupled from pre-turn activation)
        if (config.modules?.lorebookAgent && config.decisions?.tasks?.lorebookChronicleGate?.enabled) {
            if (post.shouldRunChronicleAgent === true) {
                lorebook.runChroniclePass(getRecentText(4)).catch(() => {});
            } else if (post.shouldRunChronicleAgent === null && turnCounter % (config.lorebook?.runEveryTurns || 2) === 0) {
                lorebook.runChroniclePass(getRecentText(4)).catch(() => {});
            }
        }

        return post;
    }

    const clerk = createClerkController({
        store,
        getConfig: () => ({ ...getConfig(), _combatBoardActive: Boolean(activeCombat || activeLewdCombat) }),
        preparePostTurn: (args) => handlePostTurnDecisions(args),
        onReport: ({ updates, msgIndex, swipe }) => {
            if (updates.narratedCombat?.end?.outcome === 'defeat') defeat.onNarratedDefeat(updates.narratedCombat.end.summary, msgIndex, swipe);
            defeat.onClerkReport(updates.defeat, msgIndex, swipe);
            plans.onClerkReport(updates.storyNote, msgIndex, swipe);
        },
        onStateChanged: () => {
            refreshAllUi();
            // A Clerk-detected form swap with a "fit to story" link adapts the new form now.
            if (Object.values(store.getState('npcs')?.records || {}).some(r => r?.pendingFit)) {
                runPendingFormFits(runtimeApi).catch(err => console.warn('[GameFramework] Form fit failed:', err));
            }
            if (getConfig().worldProgression?.autoRun !== false) {
                worldProg.maybeRun().catch(() => {});
            }
            // Re-cast NPC context every N turns or on a scene change (only when enabled and not handled by Decisions).
            const cfgNow = getConfig();
            if (!(cfgNow.decisions?.enabled && cfgNow.decisions?.tasks?.npcCasting?.enabled)) {
                casting.maybeRun().catch(err => console.warn('[GameFramework] Casting director failed:', err));
            }
            // Off-screen NPC life: mark revealed events, then tick every N turns / X in-world hours.
            try { offscreenLife.markMet(); } catch (err) { console.warn('[GameFramework] Off-screen life:', err); }
            offscreenLife.maybeRun().catch(err => console.warn('[GameFramework] Off-screen life failed:', err));
            // A class the Clerk wrote on a classless PC's sheet becomes their class, and a class the
            // Clerk gave in the class system is written on the sheet.
            try { reconcileClassWithSheet(); } catch (err) { console.warn('[GameFramework] Class seeding failed:', err); }
            // Race / species drafts
            raceDrafts.run();
            // Optional automatic scene visual generation (manual | on_change | every_n)
            if (cfgNow.visuals?.autoTrigger && cfgNow.visuals.autoTrigger !== 'manual') {
                visuals.maybeAutoGenerateScene?.(turnCounter).catch(() => {});
            }
        },
    });
    const decisions = createDecisionsController({
        store,
        getConfig,
        logPrompt: (job, msgs) => clerk.logPrompt(job, msgs),
        onBranchHistoryChanged: (hist) => saveChatRuntimeSlot('decisionBranchHistory', hist),
        onBranchFallback: ({ error }) => uiCallbacks.onToasts?.([{
            level: 'warning',
            text: `Decisions model unavailable (${String(error).slice(0, 120)}). This outcome was picked without it.`,
        }]),
    });
    decisions.setBranchHistory(loadChatRuntimeSlot('decisionBranchHistory', []));
    const defeat = createDefeatDirector({
        store,
        getConfig,
        getRuntime: () => runtimeApi,
        getRecentText,
        isBoardActive: () => Boolean(activeCombat || activeLewdCombat),
        onChanged: () => runtimeApi.refreshAllUi(),
        onToast: (toast) => uiCallbacks.onToasts?.([toast]),
    });
    const plans = createPlanDirector({
        store,
        getConfig,
        getRuntime: () => runtimeApi,
        stampLastUser: () => scriptTurns.stampLastUser(),
        isBlocked: () => isPlanBlocked({
            config: getConfig(),
            state: store.getAllState(),
            combatBoardActive: Boolean(activeCombat || activeLewdCombat),
            pendingCombatOutcome,
        }),
        onChanged: () => refreshAllUi(),
    });
    const raceDrafts = createRaceDraftRunner({
        store,
        getConfig,
        getRuntime: () => runtimeApi,
        onUpdated: () => refreshAllUi(),
    });
    const casting = createCastingDirector({ store, getConfig, onUpdated: () => refreshAllUi() });
    const offscreenLife = createOffscreenLife({
        store,
        getConfig,
        onUpdated: () => refreshAllUi(),
        runFormFits: () => runPendingFormFits(runtimeApi),
    });

    const lorebook = createLorebookAgentController({ getConfig, onUpdated: () => refreshAllUi() });
    const worldProg = createWorldProgressionRunner({ store, getConfig, onUpdated: () => refreshAllUi() });
    const mapArchitect = createMapArchitectController({ store, getConfig, onUpdated: () => refreshAllUi() });
    const visuals = createVisualsController({ store, getConfig, onUpdated: () => refreshAllUi() });
    const companion = createCompanionController({ store, getConfig, onUpdated: () => refreshAllUi(), syncClass: () => syncClassToRpgSheet() });

    store.subscribe(() => refreshAllUi());

    function getRecentText(limit = 4) {
        const chat = getContext()?.chat || [];
        return chat.slice(-limit).map(m => stripDialogueColors(m?.mes || '')).join('\n');
    }

    function getUserName() {
        return name1 || getContext()?.name1 || '';
    }

    /** The player's skills with live bonuses; empty when nothing in this chat can roll them. */
    function getCheckSkills() {
        const config = getConfig();
        const eff = resolveEffectiveBranchConfig(config);
        return config.enabled && (eff.diceActive || eff.branchesActive)
            ? listRollableSkills({ state: store.getAllState(), config })
            : [];
    }

    function getLastUserText() {
        return String((getContext()?.chat || []).findLast(m => m?.is_user)?.mes || '');
    }

    function getActiveScripts() {
        const cfg = getConfig();
        if (!cfg.modules?.scripting) return [];
        const lib = cfg.scripts?.library || [];
        const charName = getContext()?.characters?.[getContext()?.characterId]?.name || '';
        return filterActiveScripts(lib, charName);
    }

    async function readActivePersona() {
        try {
            return await getActiveSillyTavernPersona();
        } catch {
            return null;
        }
    }

    /** Inputs every script hook shares; `otherScripts` and `hostState` are read-only views. */
    function scriptHookInputs(script, states = store.getState('scripts')?.states || {}, persona = null) {
        const others = Object.entries(states).filter(([id]) => id !== script.id);
        const names = {
            character: getContext()?.characters?.[getContext()?.characterId]?.name || '',
            user: name1 || getContext()?.name1 || '',
        };
        const world = store.getState('world');
        const hostState = buildHostStateSnapshot({
            world,
            rpgSheet: store.getState('rpgSheet'),
            economy: store.getState('economy'),
            names,
            decisions: decisions.getLastDecisionsState(),
            persona,
        });
        return {
            script,
            scriptState: states[script.id],
            worldTime: world?.time || '',
            otherScripts: Object.fromEntries(others.map(([id, st]) => [id, st?.data || {}])),
            hostState,
            names,
            opts: { pyodideBaseUrl: getConfig().scripts?.pyodideBaseUrl },
        };
    }

    async function ensureActiveScriptsInitialized({ forceIds = [] } = {}) {
        const cfg = getConfig();
        if (!cfg.enabled || !cfg.modules?.scripting) return;
        const active = getActiveScripts();
        if (!active.length) return;
        const forceSet = new Set(Array.isArray(forceIds) ? forceIds : []);
        const existingStates = store.getState('scripts')?.states || {};
        const batchStates = {};
        const charName = getContext()?.characters?.[getContext()?.characterId]?.name || '';
        const world = store.getState('world');
        const worldTime = world?.time || '';
        const persona = await readActivePersona();
        const initHostState = buildHostStateSnapshot({
            world,
            rpgSheet: store.getState('rpgSheet'),
            economy: store.getState('economy'),
            names: { character: charName, user: name1 || getContext()?.name1 || '' },
            decisions: decisions.getLastDecisionsState(),
            persona,
        });

        for (const script of active) {
            const cur = existingStates[script.id];
            const forced = forceSet.has(script.id);
            if (initializingScriptIds.has(script.id)) continue;
            if (!forced && (attemptedInitIds.has(script.id) || !needsScriptInit(cur))) continue;
            initializingScriptIds.add(script.id);
            attemptedInitIds.add(script.id);
            try {
                const res = await initializeScriptState(
                    script,
                    { characterName: charName, worldTime, hostState: initHostState },
                    { pyodideBaseUrl: cfg.scripts?.pyodideBaseUrl },
                );
                batchStates[script.id] = {
                    data: res.data,
                    memoBlocks: res.memoBlocks || {},
                    firedEvents: res.firedEvents || [],
                    portraitUrl: res.portraitUrl || script.portraitUrl || '',
                    initialized: true,
                    lastError: res.error || null,
                    updatedAt: Date.now(),
                };
            } finally {
                initializingScriptIds.delete(script.id);
            }
        }

        if (Object.keys(batchStates).length) {
            store.recordUserEdit('scripts', {
                delta: { batchStates },
                summary: 'Initialized card script state',
            });
        }
    }

    /** Runs a !command from a HUD button. The narrator hears about it with the next message. */
    async function runScriptDirectCommand(scriptId, cmdText) {
        await afterReplyPass;
        const script = getActiveScripts().find(s => s.id === scriptId);
        if (!script) return null;
        const persona = await readActivePersona();
        const res = await runScriptBeforeGenerate({ ...scriptHookInputs(script, store.getState('scripts')?.states || {}, persona), userText: cmdText });
        scriptTurns.recordHud({ [script.id]: res.state }, `HUD action: ${cmdText}`, res.promptInjection, [res.appendMarkdown]);
        refreshAllUi();
        return res;
    }

    async function invokeScriptTool(scriptId, action, args = {}) {
        const script = getActiveScripts().find(s => s.id === scriptId);
        if (!script) return { toolResult: { ok: false, error: 'Script not active' } };
        const persona = await readActivePersona();
        const res = await runScriptToolCall({
            ...scriptHookInputs(script, store.getState('scripts')?.states || {}, persona),
            action,
            args,
            ledger: activeTurnLedger,
        });
        if (!res.skipped) {
            scriptTurns.recordTool({ [script.id]: res.state }, `Tool ${script.name}.${action}`, [res.appendMarkdown]);
            refreshAllUi();
        }
        return res;
    }

    /**
     * Pre-turn script pass: !commands, elapsed world time and EventPacks. Swipes, regenerations and
     * tool-call continuations of the same user message reuse the first run instead of repeating it.
     */
    async function runScriptsPreTurn(outgoingChat, type) {
        const liveChat = getContext()?.chat || [];
        const active = getActiveScripts();
        const userText = getLastUserText();
        const commands = new Map(active.map(s => [s.id, parseCommandInvocation(userText, s.commandPrefix)]));

        const turn = scriptTurns.begin(userText);
        if (!isToolContinuation(liveChat, type)) {
            activeTurnLedger = createTurnLedger();
            if (!turn.fresh) {
                for (const [id, cmd] of commands) {
                    if (cmd) activeTurnLedger.recordPreTurn(id, cmd.action, { argsText: cmd.argsText });
                }
            }
        }
        pendingScriptEvents = [...turn.events];

        if (turn.fresh) {
            const curWorldTime = store.getState('world')?.time || '';
            let elapsedHours = 0;
            let dayChanged = false;
            if (curWorldTime && lastScriptWorldTime && curWorldTime !== lastScriptWorldTime) {
                const diff = diffTimeHours(lastScriptWorldTime, curWorldTime);
                if (diff !== null && diff > 0) elapsedHours = diff;
                const d1 = String(lastScriptWorldTime).match(/day\s*(\d+)/i)?.[1];
                const d2 = String(curWorldTime).match(/day\s*(\d+)/i)?.[1];
                if (d1 && d2 && d1 !== d2) dayChanged = true;
            }
            if (curWorldTime) {
                lastScriptWorldTime = curWorldTime;
                saveChatRuntimeSlot('lastScriptWorldTime', curWorldTime);
            }
            const states = { ...turn.states };
            const changedStates = {};
            const events = [];
            const markdown = [];
            const persona = await readActivePersona();
            for (const script of active) {
                const before = states[script.id];
                const res = await runScriptBeforeGenerate({
                    ...scriptHookInputs(script, states, persona),
                    userText,
                    elapsedHours,
                    dayChanged,
                    ledger: activeTurnLedger,
                });
                states[script.id] = res.state;
                // A plain message leaves most scripts untouched: don't journal a full copy of them.
                if (scriptStateChanged(before, res.state)) changedStates[script.id] = res.state;
                if (res.promptInjection) events.push(res.promptInjection);
                if (res.appendMarkdown) markdown.push(res.appendMarkdown);
            }
            scriptTurns.commitPreTurn(turn.userIndex, { states: changedStates, text: userText, events, markdown });
            pendingScriptEvents.push(...events);
        }

        const strip = active.find(s => s.stripCommand && commands.get(s.id));
        const outIdx = Array.isArray(outgoingChat) ? outgoingChat.findLastIndex(m => m?.is_user) : -1;
        if (strip && outIdx >= 0) {
            const rest = parseCommandInvocation(outgoingChat[outIdx].mes, strip.commandPrefix)?.strippedMessage;
            // A message that is only the command stays: the prompt still needs a user message.
            if (rest) outgoingChat[outIdx] = { ...outgoingChat[outIdx], mes: rest };
        }
    }

    /** A narrator reply is complete: run onAfterGenerate on it and show the markdown scripts returned. */
    async function runScriptsAfterReply(uid) {
        const active = getActiveScripts();
        if (!getConfig().enabled || !active.length) return;
        const chat = getContext()?.chat || [];
        const idx = chat.findLastIndex(m => m?.extra?.gf_uid === uid);
        const msg = chat[idx];
        const original = msg?.mes;
        const swipe = msg?.swipe_id;
        const reply = scriptTurns.beginReply(idx);
        if (!reply) return;

        if (reply.runHooks && reply.text.trim()) {
            const states = { ...(store.getState('scripts')?.states || {}) };
            const changedStates = {};
            const markdown = [];
            const persona = await readActivePersona();
            for (const script of active.filter(hasAfterGenerateHook)) {
                const before = states[script.id];
                const res = await runScriptAfterGenerate({
                    ...scriptHookInputs(script, states, persona),
                    assistantText: reply.text,
                    ledger: activeTurnLedger,
                });
                states[script.id] = res.state;
                if (scriptStateChanged(before, res.state)) changedStates[script.id] = res.state;
                if (res.appendMarkdown) markdown.push(res.appendMarkdown);
            }
            // Swiped, deleted or switched chat while the scripts ran: the result has no reply to belong to.
            if (getContext()?.chat?.[idx] !== msg || msg.swipe_id !== swipe) return;
            if (Object.keys(changedStates).length || markdown.length) scriptTurns.recordAfter(idx, changedStates, markdown);
        }

        scriptTurns.showMarkdown(idx, reply.shown);
        if (msg.mes !== original) {
            getContext().updateMessageBlock?.(idx, msg);
            await eventSource.emit(event_types.MESSAGE_UPDATED, idx);
            await saveChat();
        }
        refreshAllUi();
    }

    function importActiveMvuCard() {
        const char = getContext()?.characters?.[getContext()?.characterId];
        if (!char) return { ok: false, error: 'No active character card' };
        const detected = detectMvuCard(char);
        const script = importMvuCardToScript(char);
        return { ok: true, detected, script };
    }

    function computeDryRunXray() {
        const config = getConfig();
        const composed = composePromptZones({
            config,
            state: store.getAllState(),
            modules,
            recentText: getRecentText(4),
            userText: getLastUserText(),
            userName: name1 || getContext()?.name1 || 'User',
            activeLoreEntries: lorebook.getActiveEntries(),
            lorePromptZones: lorebook.getPromptZones(),
            combatBoardActive: Boolean(activeCombat || activeLewdCombat),
            pendingCombatOutcome,
            activeScripts: getActiveScripts(),
            pendingScriptEvents,
            activeCyoaSlots,
            pendingDecisionDirectives,
        });
        return composed.xray;
    }

    /**
     * Opens the combat board. With the encounter architect on (and no Narration-tracked fight to
     * reuse), the roster is generated from the scene first, so this returns a Promise in that case.
     */
    function startCombat(opts = {}) {
        const cfg = getConfig();
        const narrated = store.getState('narratedCombat');
        const hasTracked = Boolean(narrated?.active && (narrated.enemies || []).some(e => (e.state || 'fighting') === 'fighting'));
        if (cfg.combat?.architect && !hasTracked && !opts.architected && typeof runtimeApi?.architectEncounter === 'function') {
            const mode = opts.mode || cfg.combat?.style || 'tactical';
            return runtimeApi.architectEncounter({ mode, partySummary: describePartyForArchitect() })
                .catch(() => null)
                .then(architected => startCombatNow({ ...opts, architected: architected || { source: 'none' } }));
        }
        return startCombatNow(opts);
    }

    function describePartyForArchitect() {
        const rpg = store.getState('rpgSheet');
        const units = [rpg?.pc, ...Object.values(rpg?.party || {})].filter(Boolean);
        return units.map(u => `${u.name || 'Ally'} (level ${u.level || 1}${u.className ? ` ${u.className}` : ''}, ${u.maxHp || u.hp || '?'} HP)`).join('; ');
    }

    function startCombatNow({ mode, enemyNames = ['Bandit'], terrainTheme = null, architected = null, ambush = null, stakes = '' } = {}) {
        const cfg = getConfig();
        const rpg = store.getState('rpgSheet');
        const skills = store.getState('skills')?.skills;
        const forms = store.getState('skills')?.forms;
        const economy = store.getState('economy');
        const equip = computeEquipmentBonuses(economy);
        const registry = { ...STARTER_SKILLS, ...(skills || {}) };
        const boardSkills = { ...registry };
        const unresolved = new Set();
        const fromSheet = (sheetUnit, opts) => {
            const built = buildCombatUnitFromSheet(sheetUnit || {}, { registry, ...opts });
            Object.assign(boardSkills, built.skills);
            built.unresolved.forEach(n => unresolved.add(n));
            return built.unit;
        };
        // Transformations: each unlocked form brings its own registered skill set, switchable in combat.
        const cs = cfg.modules?.classSystem ? store.getState('classSystem')?.state : null;
        const regForms = store.getState('skills')?.forms || {};
        const formsFor = (subject) => (subject && cfg.classSystem?.transformationsEnabled
            ? { forms: collectSubjectForms(subject, regForms), activeFormId: subject.activeFormId || null }
            : {});
        const companionFor = (member) => Object.values(cs?.companions || {})
            .find(c => String(c?.name || '').toLowerCase().trim() === String(member?.name || '').toLowerCase().trim());
        // Enemies: the Narration tracker's record of this fight, else the architect's roster, else stat blocks from the names.
        const pacing = PACING_PRESETS[cfg.combat?.pacing] ? cfg.combat.pacing : 'standard';
        const partyLevels = [rpg?.pc, ...Object.values(rpg?.party || {})].filter(Boolean).map(u => Number(u.level) || 1);
        const partyLevel = partyLevels.length ? Math.round(partyLevels.reduce((a, b) => a + b, 0) / partyLevels.length) : 1;
        const roster = buildEnemyRoster({
            enemyNames,
            narrated: store.getState('narratedCombat'),
            architected,
            partyLevel,
            partySize: Math.max(1, partyLevels.length),
            pacing,
        });
        const units = [
            fromSheet(rpg?.pc, { id: 'pc', fallbackName: name1 || 'Hero', equipment: equip, inventoryItems: economy?.items || [], ...formsFor(cs) }),
            ...Object.entries(rpg?.party || {}).map(([key, m]) => fromSheet(m, { id: key, fallbackName: 'Ally', ...formsFor(companionFor(m)) })),
            ...roster.enemies.map(e => fromSheet(e, { id: e.id, side: 'enemy', control: 'ai', fallbackName: e.name })),
        ];
        const boardMode = mode || cfg.combat?.style || 'tactical';
        activeCombat = createEncounter({
            mode: boardMode,
            gridSize: cfg.combat?.gridSize || 10,
            terrainTheme: terrainTheme || roster.terrainTheme || cfg.combat?.terrainTheme || 'dungeon',
            units,
            seed: `gf_${Date.now()}`,
            skills: boardSkills,
            forms,
            turnStyle: cfg.combat?.turnStyle === 'initiative' ? 'initiative' : 'phased',
            pacing,
            deployment: boardMode === 'tactical' && cfg.combat?.deployment !== false,
            surprise: ambush === 'party' ? 'enemy' : ambush === 'enemy' ? 'ally' : null,
        });
        activeCombat.rosterSource = roster.source;
        activeCombat.stakes = String(stakes || '').trim().slice(0, 240);
        activeCombat.log.push(`Enemies (${roster.source === 'narrated' ? 'from the narrated fight' : roster.source === 'architect' ? 'from the encounter architect' : 'from their names'}): ${describeRoster(roster.enemies)}.`);
        // Sheet abilities the registry did not know yet become inferred entries the Skill Codex can compile later.
        if (unresolved.size && store.getState('skills')) {
            const inferred = [...unresolved].map(n => boardSkills[Object.keys(boardSkills).find(id => boardSkills[id]?.name === n)]).filter(Boolean);
            if (inferred.length) {
                store.recordUserEdit('skills', { delta: { registerSkills: inferred }, summary: `Registered ${inferred.length} sheet skill(s) found at combat start` });
            }
        }
        saveChatRuntimeSlot('activeCombat', activeCombat);
        syncNativeTools(runtimeApi);
        uiCallbacks.onCombatChanged?.();
        return activeCombat;
    }

    function getActiveSchema() {
        const cfg = getConfig();
        return getRuleset(cfg.rpg?.rulesetId, cfg.rpg?.customSchemas);
    }

    /**
     * The class system only knows the classes characters actually have. When the PC has no class
     * there yet (or only the old unused placeholder), take the one written on the sheet.
     */
    function sheetClassToSeed() {
        const cs = store.getState('classSystem');
        const sheetClass = String(store.getState('rpgSheet')?.pc?.className || '').trim();
        if (!cs?.state || isPlaceholderClassName(sheetClass)) return '';
        if (slugifyClass(sheetClass) === cs.state.activeClassId) return '';
        if (cs.state.activeClassId && !isUnusedStarterClass(cs.state)) return '';
        return sheetClass;
    }

    function seedPcClassFromSheet() {
        const sheetClass = sheetClassToSeed();
        if (!sheetClass) return false;
        store.recordUserEdit('classSystem', {
            delta: { transition: { targetName: sheetClass, kind: 'base' } },
            summary: `Class from sheet: ${sheetClass}`,
        });
        return true;
    }

    /** Seeds the PC's class from the sheet (chat load, after the Clerk) without touching anything else. */
    function reconcileClassWithSheet() {
        const cfg = getConfig();
        if (!cfg.modules?.classSystem || !cfg.modules?.rpgSheet) return;
        if (sheetClassToSeed()) { syncClassToRpgSheet(); return; }
        // A class the story gave the PC (Clerk class_change) goes onto the sheet too.
        const active = String(store.getState('classSystem')?.state?.activeClassName || '').trim();
        const sheetClass = String(store.getState('rpgSheet')?.pc?.className || '').trim();
        if (active && active !== sheetClass) syncClassToRpgSheet();
    }

    function syncClassToRpgSheet() {
        const cfg = getConfig();
        if (!cfg.modules?.classSystem || !cfg.modules?.rpgSheet) return;
        if (!store.getState('classSystem')?.state) return;
        seedPcClassFromSheet();
        const cs = store.getState('classSystem');
        const rpg = store.getState('rpgSheet');
        const skReg = store.getState('skills') || {};
        const racesEnabled = Boolean(cfg.classSystem?.racesEnabled);
        const loadoutOpts = (level) => ({
            level: level || 1,
            racesEnabled,
            races: skReg.races || {},
            forms: skReg.forms || {},
        });
        const loadout = computeActiveClassLoadout(cs.state, cs.codex, loadoutOpts(rpg?.pc?.level));
        const pcDelta = { syncClassLoadout: { loadout, activeClassName: cs.state.activeClassName || '' } };
        if (racesEnabled && cs.state.raceName) {
            pcDelta.pc = { species: cs.state.raceName };
        }
        // Tracked party companions get their own class / race / form loadout on their sheets.
        const partyLoadouts = [];
        if (cfg.classSystem?.trackCompanions) {
            const comps = Object.values(cs.state.companions || {});
            for (const [key, member] of Object.entries(rpg?.party || {})) {
                const comp = comps.find(c => String(c?.name || '').toLowerCase().trim() === String(member?.name || '').toLowerCase().trim());
                if (!comp) continue;
                partyLoadouts.push({
                    key,
                    loadout: computeActiveClassLoadout(comp, cs.codex, loadoutOpts(member.level)),
                    activeClassName: comp.activeClassName || '',
                });
            }
        }
        if (partyLoadouts.length) pcDelta.syncPartyLoadouts = partyLoadouts;
        store.recordUserEdit('rpgSheet', {
            delta: pcDelta,
            summary: `Synced ${cs.state.activeClassName || 'class'} loadout`,
        });
        const registerBatch = [];
        for (const s of [...(loadout.activeSkills || []), ...(loadout.capstoneSkills || [])]) {
            if (!s?.name) continue;
            registerBatch.push({
                name: s.name,
                type: 'class-feature',
                brief: s.description || '',
                effectSummary: s.effect || '',
                category: s.category || 'Active',
                maxUses: s.maxUses ?? null,
                source: 'compiler',
                status: s.effect ? 'confirmed' : 'inferred',
                owners: [{ type: 'class', name: cs.state.activeClassName || 'Class' }],
                tags: [cs.state.activeClassName || 'Class'],
            });
        }
        for (const s of loadout.racialSkills || []) {
            if (!s?.name) continue;
            registerBatch.push({
                name: s.name,
                type: s.type || 'trait',
                brief: s.description || '',
                effectSummary: s.effect || '',
                category: s.category || 'Passive',
                maxUses: s.maxUses ?? null,
                source: 'compiler',
                status: s.effect ? 'confirmed' : 'inferred',
                owners: [{ type: 'race', name: cs.state.raceName || 'Race' }],
                tags: [cs.state.raceName || 'Race'],
            });
        }
        for (const s of loadout.formSkills || []) {
            if (!s?.name) continue;
            registerBatch.push({
                name: s.name,
                type: 'ability',
                brief: s.description || '',
                effectSummary: s.effect || '',
                category: s.category || 'Active',
                source: 'compiler',
                status: s.effect ? 'confirmed' : 'inferred',
                owners: [{ type: 'form', name: cs.state.activeFormName || 'Form' }],
                tags: [cs.state.activeFormName || 'Form'],
            });
        }
        if (registerBatch.length) {
            store.recordUserEdit('skills', {
                delta: { registerSkills: registerBatch },
                summary: `Synced ${registerBatch.length} class/race/form skill(s) to registry`,
            });
        }
        if (cs.lastToasts?.length) uiCallbacks.onToasts?.(cs.lastToasts);
    }

    function finishCombat(outcomeOverride = null) {
        if (!activeCombat) return null;
        const outcome = finalizeEncounter(activeCombat, outcomeOverride);
        // Decided when recorded, so replaying the journal after a preset change gives the same result.
        const writeback = getConfig().modules?.rpgSheet ? outcome : { ...outcome, skipAdvancement: true };
        store.recordUserEdit('rpgSheet', { delta: { combatWriteback: writeback }, summary: `Combat ${outcome.outcome}` });
        const consumed = (outcome.unitsFinal || []).flatMap(u => u.itemsUsed || []).filter(it => it.used > 0);
        if (consumed.length && store.getState('economy')) {
            store.recordUserEdit('economy', {
                delta: { consumeItems: consumed.map(it => ({ id: it.id, n: it.used })) },
                summary: `Combat used ${consumed.map(it => `${it.used}x ${it.name}`).join(', ')}`,
            });
        }
        // At-will forms entered or left during the fight carry over; combat and timed forms end with it.
        const csNow = getConfig().modules?.classSystem ? store.getState('classSystem')?.state : null;
        if (csNow && getConfig().classSystem?.transformationsEnabled) {
            const rpgNow = store.getState('rpgSheet');
            for (const u of outcome.unitsFinal || []) {
                if ((u.persistentFormId || null) === (u.startFormId || null)) continue;
                let target = {};
                if (u.id !== 'pc') {
                    const member = rpgNow?.party?.[u.id];
                    const key = Object.keys(csNow.companions || {}).find(k =>
                        String(csNow.companions[k]?.name || '').toLowerCase().trim() === String(member?.name || u.name).toLowerCase().trim());
                    if (!key) continue;
                    target = { targetCompanionId: key };
                }
                store.recordUserEdit('classSystem', {
                    delta: { ...target, raceAction: u.persistentFormId ? { type: 'activateForm', formName: u.persistentFormName } : { type: 'clearForm' } },
                    summary: u.persistentFormId ? `${u.name} stays in ${u.persistentFormName} after combat` : `${u.name} left their form in combat`,
                });
            }
        }
        if (getConfig().modules?.classSystem) {
            store.recordUserEdit('classSystem', {
                delta: {
                    combatTick: {
                        enemies: outcome.enemies || [],
                        outcome: outcome.outcome,
                        skillUses: outcome.classSkillUses || 0,
                        observing: outcome.pcObserving,
                        defected: outcome.outcome === 'defected',
                    },
                },
                summary: `Combat class mastery (${outcome.outcome})`,
            });
            syncClassToRpgSheet();
        }
        // A fight that escalated from Narration hands its result back to the tracker.
        const narratedNow = store.getState('narratedCombat');
        if (activeCombat.rosterSource === 'narrated' && narratedNow?.active) {
            const o = outcome.outcome;
            store.recordUserEdit('narratedCombat', {
                delta: { end: { outcome: ['victory', 'defeat', 'fled'].includes(o) ? o : o === 'surrender' ? 'defeat' : 'other', summary: `Resolved on the combat board after ${outcome.rounds} round(s)` } },
                summary: `Narrated fight resolved on the board (${o})`,
            });
        }
        pendingCombatOutcome = { ...outcome, finishedAt: Date.now() };
        const stakes = activeCombat.stakes;
        activeCombat = null;
        saveChatRuntimeSlot('activeCombat', null);
        saveChatRuntimeSlot('pendingCombatOutcome', pendingCombatOutcome);
        defeat.onBoardFinished(outcome.outcome, stakes);
        syncNativeTools(runtimeApi);
        uiCallbacks.onCombatChanged?.();
        refreshAllUi();
        return outcome;
    }

    function startLewdCombat({ partnerNames = ['Partner'] } = {}) {
        const cfg = getConfig();
        const participants = [
            { id: 'pc', name: name1 || 'You', control: 'player', stamina: 3, poise: 50 },
            ...partnerNames.map((n, i) => ({ id: `p_${i}`, name: n, control: 'ai', stamina: 3, poise: 50 })),
        ];
        activeLewdCombat = createLewdEncounter({
            mode: partnerNames.length > 1 ? 'group' : 'duel',
            participants,
            seed: `lewd_${Date.now()}`,
            triggerMode: cfg.combat?.lewdTriggerMode || 'competitions',
            controlMode: cfg.combat?.lewdControlMode || 'auto',
        });
        saveChatRuntimeSlot('activeLewdCombat', activeLewdCombat);
        syncNativeTools(runtimeApi);
        uiCallbacks.onCombatChanged?.();
        return activeLewdCombat;
    }

    function finishLewdCombat(board) {
        if (board) activeLewdCombat = board;
        pendingCombatOutcome = {
            finishedAt: Date.now(),
            narratorSummary: activeLewdCombat?.safeWordTriggered
                ? 'The intimate scene was paused safely via Safe Word. Resume normal narration calmly.'
                : `Intimate contest concluded (${activeLewdCombat?.outcome || 'ended'}).`,
        };
        activeLewdCombat = null;
        lewdCooldownTurns = 2;
        saveChatRuntimeSlot('activeLewdCombat', null);
        saveChatRuntimeSlot('pendingCombatOutcome', pendingCombatOutcome);
        syncNativeTools(runtimeApi);
        uiCallbacks.onCombatChanged?.();
        refreshAllUi();
    }

    /** Drops a fight result once a reply has used it, and tells a rewritten turn from a new one. */
    function beginTurnHandoff(chat, type) {
        store.stampAll();
        scriptTurns.stampLastUser();
        const outcome = advanceCombatOutcome(pendingCombatOutcome, chat, type);
        if (outcome !== pendingCombatOutcome) {
            pendingCombatOutcome = outcome;
            saveChatRuntimeSlot('pendingCombatOutcome', outcome);
        }
        const next = advanceBranchTurn(branchTurn, chat, type, decisions.getBranchHistory());
        if (!next) return;
        const { turn, rewrite } = next;
        decisions.setBranchRewriteBase(rewrite ? turn.base : null);
        if (turn !== branchTurn) {
            branchTurn = turn;
            saveChatRuntimeSlot('branchTurn', turn);
        }
    }

    // ── Pre-Turn Generation Interceptor ─────────────────────────────────────
    async function interceptor(chat, _contextSize, _abort, type) {
        generationType = type || 'normal';
        if (type === 'quiet') return;
        const config = getConfig();
        if (!config.enabled) return;

        // Arm automatic post-turn Clerk once the user actively triggers a turn in this chat
        clerkArmedForChat = true;

        // 1. Send Guard: wait for any in-flight script pass and Clerk update before prompt assembly
        await afterReplyPass;
        await clerk.waitForPendingClerk(config.workers?.sendGuardTimeoutMs ?? 30000);

        // 2. Reconcile swipe/delete state & check deterministic quest deadlines
        store.reconcile();
        if (config.modules?.rpgSheet) {
            const worldTime = store.getState('world')?.time;
            if (worldTime) {
                const check = rpgSheetModule.checkQuestDeadlines(store.getState('rpgSheet'), worldTime);
                if (check.expired.length) {
                    store.recordUserEdit('rpgSheet', { delta: { checkDeadlinesAt: worldTime }, summary: 'Quest deadlines expired' });
                }
            }
        }
        const liveChat = getContext()?.chat || [];
        if (type !== 'impersonate') {
            beginTurnHandoff(liveChat, type);
            defeat.checkParty(type);
            await defeat.settled(config.workers?.sendGuardTimeoutMs ?? 30000);
            plans.beginTurn(type);
            syncNativeTools(runtimeApi);
        }
        const userText = getLastUserText();
        const recentMessages = liveChat.slice(-6);
        const recentText = getRecentText(4);
        const fullState = store.getAllState();

        // Pre-pass Lorebook indexing & baseline evaluation (Proposals A/B/C)
        let loreEval = null;
        if (config.modules?.lorebookAgent) {
            loreEval = await lorebook.evaluateTurn({
                state: fullState,
                recentMessages,
                userText,
                turn: turnCounter,
            });
        }

        // Phase 2.5: Batched Pre-Turn Decisions Pass (Lorebook O(1) expansion, Stage-1 folder routing, NPC Casting, CYOA, Combat Nudge)
        activeCyoaSlots = null;
        if (config.decisions?.enabled) {
            const loreStrategy = config.lorebook?.strategy || 'hybrid_expansion';
            const loreZeroApi = loreStrategy === 'bm25_graph';
            const wantPerEntryLore = !loreZeroApi && (
                loreStrategy === 'legacy'
                || loreStrategy === 'taxonomy'
                || config.lorebook?.decisionsExpansionEnabled === false
                || config.decisions?.tasks?.lorebookExpansion?.enabled === false
            );
            const loreFolders = (!loreZeroApi && config.modules?.lorebookAgent && config.lorebook?.taxonomyEnabled)
                ? lorebook.getTaxonomyFolders()
                : [];
            const decRes = await decisions.runPreTurnPass({
                recentText,
                userText,
                activeScripts: getActiveScripts(),
                loreEntries: loreZeroApi ? [] : lorebook.getAllEntries(),
                loreFolders,
                loreCandidateOverride: (wantPerEntryLore && loreEval?.scored?.length) ? loreEval.scored.map(r => r.entry) : null,
                pinnedLoreIds: lorebook.getPinnedIds(),
                keywordLoreIds: lorebook.getKeywordIds(),
                combatBoardActive: Boolean(activeCombat || activeLewdCombat),
                askPlan: plans.asksBefore(type),
            });
            if (decRes?.ok && !decRes.skipped) {
                plans.onPlayerVerdict(decRes.planVerdict, type);
                if (config.modules?.lorebookAgent && !loreZeroApi) {
                    const expandedTerms = [
                        ...(decRes.expandedLoreEntities || []),
                        ...(decRes.expandedLoreConcepts || []),
                    ];
                    const openedFolderIds = decRes.openedLoreFolderIds || [];
                    const activatedLoreIds = decRes.activatedLoreIds || [];
                    if (expandedTerms.length || openedFolderIds.length || activatedLoreIds.length) {
                        loreEval = await lorebook.evaluateTurn({
                            state: fullState,
                            recentMessages,
                            userText,
                            expandedTerms,
                            openedFolderIds,
                            decisionIds: activatedLoreIds,
                            turn: turnCounter,
                        });
                    }
                    // Optional Pass-2 Decisions ambiguity rerank (Proposal E)
                    if (loreStrategy !== 'legacy' && config.lorebook?.ambiguityRerankEnabled !== false && loreEval?.ambiguous && loreEval?.scored?.length >= 2) {
                        const rerankCap = Math.max(2, Math.min(12, Number(config.lorebook?.ambiguityRerankCap) || 10));
                        const rerankRes = await decisions.runLoreAmbiguityRerank({
                            candidates: loreEval.scored.slice(0, rerankCap),
                            recentText,
                            userText,
                        }).catch(() => null);
                        if (rerankRes?.ok && !rerankRes.skipped && rerankRes.selectedIds?.length) {
                            await lorebook.applyRerankResults(rerankRes.selectedIds, {
                                state: fullState,
                                recentMessages,
                                userText,
                                turn: turnCounter,
                            });
                        }
                    }
                }
                if (config.modules?.npcs && config.decisions?.tasks?.npcCasting?.enabled && Array.isArray(decRes.selectedCastNpcKeys) && decRes.selectedCastNpcKeys.length) {
                    const world = store.getState('world') || {};
                    const presentNames = Object.values(world?.cast || {})
                        .filter(c => c && (c.presence === 'present' || c.presence === 'remote'))
                        .map(c => c.name);
                    store.recordUserEdit('npcs', {
                        delta: {
                            setCasting: {
                                selected: decRes.selectedCastNpcKeys,
                                seq: turnCounter,
                                sceneSig: sceneSignature(world, presentNames),
                                note: 'Decisions pre-turn cast',
                                at: Date.now(),
                            },
                        },
                        summary: `Decisions NPC casting (${decRes.selectedCastNpcKeys.length})`,
                    });
                }
                if (decRes.selectedCyoaSlots?.length) {
                    activeCyoaSlots = decRes.selectedCyoaSlots;
                }
                const preDirectives = [
                    ...(decRes.combatPreTurnNudge ? [decRes.combatPreTurnNudge] : []),
                    ...(decRes.customDirectives || []),
                ];
                if (preDirectives.length) {
                    pendingDecisionDirectives = [...pendingDecisionDirectives, ...preDirectives];
                }
            }
        } else if (config.modules?.lorebookAgent) {
            lorebook.setDecisionActiveIds([]);
        }

        // Phase 3: Run active Card Scripts pre-turn (!commands + EventPacks)
        if (config.modules?.scripting && type !== 'continue') {
            await runScriptsPreTurn(chat, type);
        }

        // 3. Strip old inline CYOA <choices> beyond T-4 from outgoing chat copy (non-mutating)
        if (config.modules?.cyoa && Array.isArray(chat)) {
            const cleaned = stripOldCyoaFromChat(chat, config.cyoa?.keepLastTurns ?? 4);
            for (let i = 0; i < chat.length; i++) {
                if (cleaned[i] !== chat[i]) {
                    chat[i] = cleaned[i];
                }
            }
        }

        // 4. Drop XP / level from old status footers in the outgoing copy, so the narrator stops repeating them
        if (Array.isArray(chat) && isXpFreeStory(config, store.getAllState())) {
            stripXpFromChat(chat).forEach((m, i) => { if (m !== chat[i]) chat[i] = m; });
        }
    }

    // ── Two-Zone Prompt Injection ───────────────────────────────────────────
    function onPromptReady(eventData) {
        if (!eventData || !Array.isArray(eventData.chat)) return;
        if (!eventData.dryRun && claimInternalPrompt()) return;
        const config = getConfig();
        if (!config.enabled) return;

        let lastNarratorText = '';
        for (let i = eventData.chat.length - 1; i >= 0; i--) {
            const m = eventData.chat[i];
            if (m?.role === 'assistant' && typeof m.content === 'string' && m.content.trim()) {
                lastNarratorText = m.content;
                break;
            }
        }

        const composed = composePromptZones({
            config,
            state: store.getAllState(),
            modules,
            recentText: getRecentText(4),
            userText: getLastUserText(),
            userName: name1 || getContext()?.name1 || 'User',
            activeLoreEntries: lorebook.getActiveEntries(),
            lorePromptZones: lorebook.getPromptZones(),
            combatBoardActive: Boolean(activeCombat || activeLewdCombat),
            pendingCombatOutcome,
            activeScripts: getActiveScripts(),
            pendingScriptEvents,
            activeCyoaSlots,
            pendingDecisionDirectives,
            lastNarratorText,
            planAllowed: !['quiet', 'impersonate'].includes(generationType),
        });

        lastXray = composed.xray;
        lastSentBondKeys = composed.sentBondKeys || [];

        const msgs = eventData.chat;
        // Static Zone: insert right after leading system messages (prompt-cache friendly)
        if (composed.staticText) {
            let insertAt = 0;
            while (insertAt < msgs.length && msgs[insertAt]?.role === 'system') insertAt++;
            msgs.splice(insertAt, 0, { role: 'system', content: composed.staticText });
        }

        // Dynamic Zone: insert right before the final user message (or at end)
        if (composed.dynamicText) {
            let targetIdx = msgs.length;
            for (let i = msgs.length - 1; i >= 0; i--) {
                if (msgs[i]?.role === 'user') {
                    targetIdx = i;
                    break;
                }
            }
            msgs.splice(targetIdx, 0, { role: 'system', content: composed.dynamicText });
        }

        if (!eventData.dryRun) {
            plans.onPromptSent(composed.planNote);
            pendingScriptEvents = [];
            pendingDecisionDirectives = [];
            if (store.getState('economy')?.pendingPlayerActions?.length) {
                store.recordUserEdit('economy', { delta: { consumePlayerActions: true }, summary: 'Consumed HUD actions' });
            }
            refreshAllUi();
        }
    }

    // ── Post-Turn Handler ───────────────────────────────────────────────────
    function onMessageReceived(msgIndex, type) {
        const config = getConfig();
        if (!config.enabled) return;
        const chat = getContext()?.chat || [];
        const idx = typeof msgIndex === 'number' ? msgIndex : chat.length - 1;
        const msg = chat[idx];
        if (!msg || msg.is_user) return;

        store.stamp(msg);
        scriptTurns.settleReply(idx);
        replyTracker.received(msg.extra.gf_uid, type);
        uiCallbacks.onDecorateMessage?.(idx);

        // Hybrid Class Event Capture: optional inline *(Class ...)* narrator annotations
        if (config.modules?.classSystem && config.classSystem?.parseInlineAnnotations) {
            const events = parseClassSystemAnnotations(msg.mes || '');
            if (events.length) {
                store.recordEntry(idx, {
                    module: 'classSystem',
                    delta: { events },
                    summary: `Parsed ${events.length} class event(s)`,
                    source: 'inline_annotation',
                });
                syncClassToRpgSheet();
            }
        }

        const canAutoRun = shouldAutoTriggerClerk({
            chat,
            msgIndex: idx,
            clerkArmed: clerkArmedForChat,
        });

        // Counted before the post-turn checks read how long the defeat has lasted.
        if (canAutoRun) defeat.onReply(idx);
        if (canAutoRun && type !== 'continue') plans.onReply(idx);
        let checks = Promise.resolve();
        const clerkRuns = config.workers?.autoRunClerk !== false && canAutoRun;
        if (clerkRuns) {
            checks = clerk.enqueueClerkTurn({
                msgIndex: idx,
                swipe: typeof msg.swipe_id === 'number' ? msg.swipe_id : 0,
                reason: 'message_received',
            });
        } else if (canAutoRun && config.decisions?.enabled) {
            checks = handlePostTurnDecisions({ latestAssistantText: stripDialogueColors(msg.mes || ''), msgIndex: idx });
        }
        if (canAutoRun) {
            const swipe = typeof msg.swipe_id === 'number' ? msg.swipe_id : 0;
            checks.catch(() => {}).then(() => { if (getContext()?.chat?.[idx] === msg) return plans.afterReply(idx, swipe); })
                .catch(err => console.warn('[GameFramework] Story plans:', err));
            turnCounter += 1;
            const decChronicleGate = Boolean(config.decisions?.enabled && config.decisions?.tasks?.lorebookChronicleGate?.enabled);
            if (!decChronicleGate && config.modules?.lorebookAgent && turnCounter % (config.lorebook?.runEveryTurns || 2) === 0) {
                lorebook.runChroniclePass(getRecentText(4)).catch(() => {});
            }
        }
    }

    function wireEvents() {
        window.gameFrameworkInterceptor = interceptor;

        eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY, onPromptReady);
        if (event_types.MESSAGE_SENT) {
            eventSource.on(event_types.MESSAGE_SENT, () => {
                clerkArmedForChat = true;
            });
        }
        eventSource.on(event_types.MESSAGE_RECEIVED, onMessageReceived);
        eventSource.on(event_types.GENERATION_STARTED, (type, _options, dryRun) => replyTracker.started(type, dryRun));
        eventSource.on(event_types.GENERATION_ENDED, () => replyTracker.ended());

        eventSource.on(event_types.MESSAGE_SWIPED, (msgIndex) => {
            store.invalidateCache();
            store.reconcile();
            uiCallbacks.onDecorateMessage?.(msgIndex);
            refreshAllUi();
        });

        eventSource.on(event_types.MESSAGE_SWIPE_DELETED, (data) => {
            const chat = getContext()?.chat || [];
            const msg = chat[data?.messageId];
            if (msg && typeof data?.swipeId === 'number') {
                store.onSwipeDeleted(msg, data.swipeId);
            }
            refreshAllUi();
        });

        eventSource.on(event_types.MESSAGE_DELETED, () => {
            store.reconcile();
            refreshAllUi();
        });

        eventSource.on(event_types.MESSAGE_EDITED, (msgIndex) => {
            uiCallbacks.onDecorateMessage?.(msgIndex);
            refreshAllUi();
        });

        // ST emits MESSAGE_RECEIVED (non-streaming) and MESSAGE_EDITED *before* it renders the
        // message text, so decorate again once the rendered DOM exists.
        if (event_types.CHARACTER_MESSAGE_RENDERED) {
            eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, (msgIndex) => {
                if (!getConfig().enabled) return;
                const chat = getContext()?.chat || [];
                uiCallbacks.onDecorateMessage?.(typeof msgIndex === 'number' ? msgIndex : chat.length - 1);
            });
        }
        if (event_types.MESSAGE_UPDATED) {
            eventSource.on(event_types.MESSAGE_UPDATED, (msgIndex) => {
                if (!getConfig().enabled) return;
                uiCallbacks.onDecorateMessage?.(msgIndex);
            });
        }

        if (event_types.WORLD_INFO_ACTIVATED) {
            eventSource.on(event_types.WORLD_INFO_ACTIVATED, (arg) => {
                if (!getConfig().enabled) return;
                lorebook.recordNativeWorldInfoActivated(arg);
            });
        }

        const runCampaignLorebookCleanup = async (extraBooks = []) => {
            const bookNames = [...new Set([
                ...(Array.isArray(extraBooks) ? extraBooks : []),
                ...(lorebook.getExistingCampaignBookNames?.() || []),
            ].filter(n => /^GF_/i.test(String(n || ''))))];
            previousCampaignBooks = [];
            if (!bookNames.length) return { ok: true, deleted: [] };
            const res = await lorebook.deleteCampaignBooks({ bookNames });
            refreshAllUi();
            return res;
        };

        const handleChatCreated = () => {
            const cfg = getConfig();
            if (cfg.enabled && cfg.lorebook?.cleanupOnNewChat === 'on_new_chat') {
                runCampaignLorebookCleanup(previousCampaignBooks).catch(() => {});
            }
        };

        const handleChatDeleted = (deletedName) => {
            const cfg = getConfig();
            const mode = cfg.lorebook?.cleanupOnNewChat || 'off';
            if (!cfg.enabled || (mode !== 'on_chat_delete' && mode !== 'on_new_chat')) return;
            const delId = normalizeChatId(deletedName);
            if (!delId || (delId !== previousChatId && delId !== activeChatId)) return;
            runCampaignLorebookCleanup(previousCampaignBooks).catch(() => {});
        };

        if (event_types.CHAT_CREATED) eventSource.on(event_types.CHAT_CREATED, handleChatCreated);
        if (event_types.GROUP_CHAT_CREATED) eventSource.on(event_types.GROUP_CHAT_CREATED, handleChatCreated);
        if (event_types.CHAT_DELETED) eventSource.on(event_types.CHAT_DELETED, handleChatDeleted);
        if (event_types.GROUP_CHAT_DELETED) eventSource.on(event_types.GROUP_CHAT_DELETED, handleChatDeleted);

        eventSource.on(event_types.CHAT_CHANGED, (chatIdArg) => {
            const nextChatId = normalizeChatId(chatIdArg || getContext()?.chatId);
            if (activeChatId && activeChatId !== nextChatId) {
                previousChatId = activeChatId;
                previousCampaignBooks = lorebook.getExistingCampaignBookNames?.() || [];
            }
            activeChatId = nextChatId;
            clerkArmedForChat = false;
            turnCounter = 0;
            replyTracker.reset();
            initializingScriptIds.clear();
            attemptedInitIds.clear();
            clerk.stopAll('Chat switched');
            lorebook.resetCache();
            decisions.resetSessionState();
            decisions.setBranchHistory(loadChatRuntimeSlot('decisionBranchHistory', []));
            plans.reset();
            invalidateChatCommitGuards();
            store.invalidateCache();
            store.stampAll();
            store.reconcile();
            activeCombat = loadChatRuntimeSlot('activeCombat', null);
            activeLewdCombat = loadChatRuntimeSlot('activeLewdCombat', null);
            pendingCombatOutcome = restoreCombatOutcome(loadChatRuntimeSlot('pendingCombatOutcome', null));
            branchTurn = loadChatRuntimeSlot('branchTurn', null);
            decisions.setBranchRewriteBase(null);
            lewdCooldownTurns = 0;
            lastXray = null;
            lastSentBondKeys = [];
            activeCyoaSlots = null;
            pendingDecisionDirectives = [];
            setTimeout(() => {
                // Settings and scripts can belong to one character, so the tools on offer change with the chat.
                syncNativeTools(runtimeApi);
                uiCallbacks.onDecorateAll?.();
                refreshAllUi();
                ensureActiveScriptsInitialized().catch(() => {});
                try { reconcileClassWithSheet(); } catch (err) { console.warn('[GameFramework] Class seeding failed:', err); }
                raceDrafts.run();
            }, 120);
        });
    }

    /** Campaign Records (+ selected character cards) for a class-system compile. Never throws. */
    async function groundCompiler(targetName, { ownerNames = [], includePlayer = false } = {}) {
        try {
            return await buildCompilerGrounding({ store, cfg: getConfig(), targetName, ownerNames: ownerNames || [], includePlayer });
        } catch (err) {
            console.warn('[GameFramework] Compiler grounding failed:', err);
            return { text: '', sources: [] };
        }
    }

    function raceOwnerNames(raceName) {
        const reg = store.getState('skills')?.races || {};
        const hit = Object.values(reg).find(r => String(r?.name || '').toLowerCase() === String(raceName || '').toLowerCase());
        return (hit?.owners || []).map(o => o.name).filter(Boolean);
    }

    const runtimeApi = {
        modules,
        store,
        clerk,
        decisions,
        defeat,
        plans,
        lorebook,
        worldProg,
        casting,
        offscreenLife,
        raceDrafts,
        mapArchitect,
        visuals,
        companion,
        getConfig,
        getCharKey,
        getRecentText,
        getLastUserText,
        getUserName,
        getCheckSkills,
        getLastXray: () => lastXray,
        computeDryRunXray,
        refreshAllUi: () => { syncNativeTools(runtimeApi); refreshAllUi(); },
        wireEvents: () => { wireEvents(); syncNativeTools(runtimeApi); },
        getActiveCombat: () => activeCombat,
        setActiveCombat: (b) => { activeCombat = b; saveChatRuntimeSlot('activeCombat', b); uiCallbacks.onCombatChanged?.(); },
        getActiveLewdCombat: () => activeLewdCombat,
        setActiveLewdCombat: (b) => { activeLewdCombat = b; saveChatRuntimeSlot('activeLewdCombat', b); uiCallbacks.onCombatChanged?.(); },
        getLewdCooldown: () => lewdCooldownTurns,
        architectEncounter: (opts = {}) => {
            const sk = store.getState('skills') || {};
            const cs = store.getState('classSystem') || {};
            return architectEncounterWithAi({
                ...opts,
                recentText: getRecentText(4),
                location: store.getState('world')?.location || '',
                knownClasses: Object.values(cs.codex || {}).map(c => c?.name).filter(Boolean),
                knownRaces: Object.values(sk.races || {}).map(r => r?.name).filter(Boolean),
                knownForms: Object.values(sk.forms || {}).map(f => f?.name).filter(Boolean),
                profileId: getConfig().workers?.overrides?.combatAi || getConfig().workers?.defaultClerkProfileId || '',
                maxTokens: getConfig().workers?.maxTokens || 3000,
            });
        },
        chooseAiTurnWithAgent: async (opts = {}) => {
            const cfg = getConfig();
            if (cfg.decisions?.enabled && cfg.decisions?.tasks?.combatAi?.enabled) {
                const picked = await decisions.chooseCombatTurn(opts).catch(() => null);
                if (picked) return picked;
            }
            return chooseAiTurnWithAgent({
                ...opts,
                profileId: cfg.workers?.overrides?.combatAi || cfg.workers?.defaultClerkProfileId || '',
                maxTokens: cfg.workers?.maxTokens || 2000,
            });
        },
        narrateLewdBeat: (opts = {}) => narrateLewdBeat({
            ...opts,
            profileId: getConfig().workers?.overrides?.wizards || getConfig().workers?.defaultClerkProfileId || '',
            maxTokens: 800,
        }),
        compileLewdTechnique: (opts = {}) => compileLewdTechniqueWithAi({
            ...opts,
            profileId: getConfig().workers?.overrides?.wizards || getConfig().workers?.defaultClerkProfileId || '',
        }),
        generateCharacterWithAi: (opts = {}) => generateCharacterWithAi({
            ...opts,
            schema: getActiveSchema(),
            profileId: getConfig().workers?.overrides?.wizards || getConfig().workers?.defaultClerkProfileId || '',
            maxTokens: getConfig().workers?.maxTokens || 3000,
        }),
        buildQuickStartCampaign: (opts = {}) => buildQuickStartCampaign({ ...opts, schema: getActiveSchema() }),
        characterLibrary,
        commitCharacterDraft: (draft, opts = {}) => commitCharacterDraftToRuntime(runtimeApi, draft, opts),
        cartridges: { exportCartridge, validateCartridge, applyCartridgeSelective },
        startCombat,
        finishCombat,
        startLewdCombat,
        finishLewdCombat,
        getActiveScripts,
        ensureActiveScriptsInitialized,
        runScriptDirectCommand,
        invokeScriptTool,
        importActiveMvuCard,
        draftScriptWithAi: (opts) => draftScriptWithAi({
            ...opts,
            profileId: getConfig().workers?.overrides?.wizards || getConfig().workers?.defaultClerkProfileId || '',
            maxTokens: getConfig().workers?.maxTokens || 4000,
        }),
        getActiveSchema,
        syncClassToRpgSheet,
        listLorebooks: () => listAvailableLorebooks(),
        compileClassCard: async (className, opts = {}) => {
            const cfg = getConfig();
            const g = await groundCompiler(className, { ownerNames: opts.ownerNames, includePlayer: opts.includePlayer });
            return compileClassCard({
                className,
                grounding: g.text,
                briefHint: opts.briefHint || '',
                force: Boolean(opts.force),
                schema: getActiveSchema(),
                existingCodex: store.getState('classSystem')?.codex || {},
                allowLewdClasses: Boolean(cfg.classSystem?.allowLewdClasses),
                lorebookFilter: cfg.classSystem?.lorebookFilter || [],
                lorebooksEnabled: cfg.classSystem?.lorebooksEnabled !== false,
                profileId: cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '',
                maxTokens: cfg.workers?.maxTokens || 4000,
            });
        },
        discoverClassesBroadly: async (opts = {}) => {
            const cfg = getConfig();
            const cs = store.getState('classSystem')?.state;
            const g = await groundCompiler(cs?.activeClassName || '', { includePlayer: true });
            return discoverClassesBroadly({
                grounding: g.text,
                classState: store.getState('classSystem')?.state,
                rpgState: store.getState('rpgSheet'),
                recentText: getRecentText(4),
                lorebookFilter: cfg.classSystem?.lorebookFilter || [],
                lorebooksEnabled: cfg.classSystem?.lorebooksEnabled !== false,
                allowLewdClasses: Boolean(cfg.classSystem?.allowLewdClasses),
                profileId: cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '',
                maxTokens: cfg.workers?.maxTokens || 3000,
                useAi: opts.useAi !== false,
            });
        },
        compileAmbitionChecklist: async (opts = {}) => {
            const cfg = getConfig();
            const g = await groundCompiler(opts.targetName || '', { includePlayer: true });
            return compileAmbitionChecklist({
                ...opts,
                grounding: g.text,
                classState: store.getState('classSystem')?.state || {},
                lorebookFilter: cfg.classSystem?.lorebookFilter || [],
                lorebooksEnabled: cfg.classSystem?.lorebooksEnabled !== false,
                profileId: cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '',
                maxTokens: cfg.workers?.maxTokens || 2500,
            });
        },
        compilePartyCompanionClasses: async () => {
            const cfg = getConfig();
            const res = await compilePartyCompanionClasses({
                groundingFor: (name, ownerNames) => groundCompiler(name, { ownerNames }),
                rpgState: store.getState('rpgSheet') || {},
                codex: store.getState('classSystem')?.codex || {},
                schema: getActiveSchema(),
                allowLewdClasses: Boolean(cfg.classSystem?.allowLewdClasses),
                lorebookFilter: cfg.classSystem?.lorebookFilter || [],
                lorebooksEnabled: cfg.classSystem?.lorebooksEnabled !== false,
                profileId: cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '',
                maxTokens: cfg.workers?.maxTokens || 3500,
            });
            for (const card of res.cards || []) {
                store.recordUserEdit('classSystem', { delta: { upsertCard: card }, summary: `Compiled party class ${card.name}` });
            }
            return res;
        },
        compileSkill: (skillName, existing = {}) => {
            const cfg = getConfig();
            return compileSkillWithAi({
                skillName,
                existing,
                schema: getActiveSchema(),
                lorebookFilter: cfg.classSystem?.lorebookFilter || [],
                lorebooksEnabled: cfg.classSystem?.lorebooksEnabled !== false,
                profileId: cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '',
                maxTokens: cfg.workers?.maxTokens || 3000,
            });
        },
        compilePendingSkills: async () => {
            const cfg = getConfig();
            const res = await compilePendingSkills({
                registry: store.getState('skills'),
                schema: getActiveSchema(),
                lorebookFilter: cfg.classSystem?.lorebookFilter || [],
                lorebooksEnabled: cfg.classSystem?.lorebooksEnabled !== false,
                profileId: cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '',
                maxTokens: cfg.workers?.maxTokens || 3000,
            });
            if (res.compiled?.length) {
                store.recordUserEdit('skills', {
                    delta: { registerSkills: res.compiled, force: true },
                    summary: `AI-compiled ${res.compiled.length} pending skill(s)`,
                });
            }
            return res;
        },
        backfillSkillRegistry: () => {
            store.recordUserEdit('skills', {
                delta: {
                    backfillFromSheet: {
                        rpgState: store.getState('rpgSheet'),
                        classCodex: store.getState('classSystem')?.codex,
                    },
                },
                summary: 'Scanned Sheet & Class Codex into Skill Registry',
            });
        },
        getDefaultCodexBookName: () => buildDefaultCodexBookName(getCharKey()),
        mirrorCodexToLorebook: async (opts = {}) => {
            const cfg = getConfig();
            const bookName = opts.bookName || buildDefaultCodexBookName(getCharKey());
            return await mirrorCodexToLorebook({
                bookName,
                skillRegistry: store.getState('skills'),
                classCodex: store.getState('classSystem')?.codex,
                enableKeywords: Boolean(opts.enableKeywords ?? cfg.classSystem?.lorebookKeywords),
            });
        },
        compileRaceCard: async (raceName, opts = {}) => {
            const cfg = getConfig();
            const g = await groundCompiler(raceName, { ownerNames: opts.ownerNames || raceOwnerNames(raceName) });
            const res = await compileRaceCard({
                raceName,
                grounding: g.text,
                force: Boolean(opts.force),
                schema: getActiveSchema(),
                existingRaces: store.getState('skills')?.races || {},
                allowLewdClasses: Boolean(cfg.classSystem?.allowLewdClasses),
                lorebookFilter: cfg.classSystem?.lorebookFilter || [],
                lorebooksEnabled: cfg.classSystem?.lorebooksEnabled !== false,
                profileId: cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '',
                maxTokens: Math.max(3000, cfg.workers?.maxTokens || 3000),
            });
            return { ...res, groundingSources: g.sources };
        },
        compileTransformationForm: async (formName, opts = {}) => {
            const cfg = getConfig();
            const g = await groundCompiler(formName, { ownerNames: opts.ownerNames });
            const res = await compileTransformationForm({
                formName,
                grounding: g.text,
                replaceSkills: Boolean(opts.replaceSkills),
                force: Boolean(opts.force),
                existingForms: store.getState('skills')?.forms || {},
                allowLewdClasses: Boolean(cfg.classSystem?.allowLewdClasses),
                lorebookFilter: cfg.classSystem?.lorebookFilter || [],
                lorebooksEnabled: cfg.classSystem?.lorebooksEnabled !== false,
                profileId: cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '',
                maxTokens: Math.max(2500, cfg.workers?.maxTokens || 2500),
            });
            return { ...res, groundingSources: g.sources };
        },
        discoverRaceOptions: async (opts = {}) => {
            const cfg = getConfig();
            const raceName = opts.raceName ?? store.getState('classSystem')?.state?.raceName ?? '';
            const g = await groundCompiler(raceName, { ownerNames: opts.ownerNames || raceOwnerNames(raceName) });
            return discoverRaceOptions({
                raceName,
                grounding: g.text,
                recentText: getRecentText(4),
                lorebookFilter: cfg.classSystem?.lorebookFilter || [],
                lorebooksEnabled: cfg.classSystem?.lorebooksEnabled !== false,
                allowLewdClasses: Boolean(cfg.classSystem?.allowLewdClasses),
                profileId: cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '',
                maxTokens: cfg.workers?.maxTokens || 2500,
                useAi: opts.useAi !== false,
            });
        },
        hydrateCodexFromLorebook: async (opts = {}) => {
            const bookName = opts.bookName || buildDefaultCodexBookName(getCharKey());
            const res = await hydrateCodexFromLorebook({ bookName });
            if (res.ok && res.count > 0) {
                if (Object.keys(res.skills || {}).length || Object.keys(res.forms || {}).length || Object.keys(res.races || {}).length) {
                    store.recordUserEdit('skills', {
                        delta: { hydrateFromLorebook: { skills: res.skills, forms: res.forms, races: res.races } },
                        summary: `Hydrated skills/races from ${bookName}`,
                    });
                }
                if (Object.keys(res.classes || {}).length) {
                    store.recordUserEdit('classSystem', {
                        delta: { hydrateCards: res.classes },
                        summary: `Hydrated classes from ${bookName}`,
                    });
                }
            }
            return res;
        },
        generateCustomRulesetWithAi: (description) => generateCustomRulesetWithAi({
            description,
            profileId: getConfig().workers?.overrides?.wizards || getConfig().workers?.defaultClerkProfileId || '',
            maxTokens: getConfig().workers?.maxTokens || 3000,
        }),
    };

    return runtimeApi;
}
