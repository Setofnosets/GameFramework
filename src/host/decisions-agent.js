/**
 * Host Decisions Controller:
 * Bridges pure Decisions Engine (`src/core/decisions/decisions.js`) with
 * `/api/v1/decisions` HTTP endpoints (`sendDecisionsRequest`) and SillyTavern
 * Connection Manager fallback (`sendLlmRequest`).
 */

import {
    getContext,
    sendDecisionsRequest,
    sendLlmRequest,
    name1,
} from './st.js';
import {
    mergeDecisionsConfig,
    normalizeDecisionsResponse,
    buildFallbackDecisionMessages,
    parseFallbackDecisionResponse,
    buildPreTurnDecisionQuestions,
    applyPreTurnDecisionAnswers,
    buildLoreAmbiguityRerankQuestions,
    applyLoreAmbiguityRerankAnswers,
    buildPostTurnDecisionQuestions,
    applyPostTurnDecisionAnswers,
    buildNarrativeBranchQuestion,
    resolveNarrativeBranchDecision,
    validateProposedBranches,
    resolveBranchActorSummary,
    buildCombatAiDecisionQuestion,
    selectCombatAiMoveFromDecision,
} from '../core/decisions/decisions.js';
import { DEFAULT_DC, difficultyQuestion, readDifficulty, resolveSkillCheck } from '../core/rulesets/skill-check.js';
import { planNpcInjection, normalizeInjection } from '../core/entities/npc-casting.js';
import { resolveAllTrackers } from '../modules/custom-trackers.js';

export function createDecisionsController({ store, getConfig, logPrompt = null, onBranchHistoryChanged = null, onBranchFallback = null } = {}) {
    // Set while a swipe or regeneration rewrites a turn: the tiers from before that turn.
    let rewriteBase = null;

    let lastDecisionsState = {
        updatedAt: 0,
        hostDecisions: {},
        preTurn: null,
        postTurn: null,
        branchHistory: [],
        lastLatencyMs: 0,
        lastTransport: '',
        lastError: '',
    };

    function resetSessionState() {
        lastDecisionsState = {
            updatedAt: 0,
            hostDecisions: {},
            preTurn: null,
            postTurn: null,
            branchHistory: [],
            lastLatencyMs: 0,
            lastTransport: '',
            lastError: '',
        };
    }

    function hasDirectTarget(dCfg) {
        const url = String(dCfg?.endpointUrl || '').trim();
        if (!url) return false;
        if (String(dCfg?.apiKey || '').trim()) return true;
        // Local / custom gateways (SGLang, vLLM, LiteLLM) may not require a Bearer key.
        return !/openrouter\.ai|api\.openai\.com/i.test(url);
    }

    async function runDecisionsRequest({
        job = 'decisions',
        state = '',
        questions = {},
        sessionId = '',
        signal = null,
        allowFallback = true,
        maxTokens = 0, // for the fallback model; 0 = the usual limit
    } = {}) {
        const cfg = getConfig();
        const dCfg = mergeDecisionsConfig(cfg.decisions);
        const qKeys = Object.keys(questions || {});
        if (!qKeys.length) {
            return { ok: true, answers: {}, transport: 'none', latencyMs: 0 };
        }

        const t0 = Date.now();
        const mode = dCfg.mode || 'hybrid';
        const tryDirect = mode === 'direct' || (mode === 'hybrid' && hasDirectTarget(dCfg));
        const canFallback = allowFallback && mode !== 'direct';

        const log = (messages) => {
            try { logPrompt?.(job, messages); } catch { /* ignore */ }
        };

        if (tryDirect) {
            try {
                log([
                    { role: 'system', content: `POST ${dCfg.endpointUrl} (model=${dCfg.model})` },
                    { role: 'user', content: JSON.stringify({ state, questions }, null, 2) },
                ]);
                const rawJson = await sendDecisionsRequest({
                    endpointUrl: dCfg.endpointUrl,
                    apiKey: dCfg.apiKey,
                    model: dCfg.model,
                    state,
                    questions,
                    sessionId,
                    signal,
                    timeoutMs: dCfg.timeoutMs || 8000,
                });
                const normalized = normalizeDecisionsResponse(rawJson, questions);
                const latencyMs = Date.now() - t0;
                lastDecisionsState.lastLatencyMs = latencyMs;
                lastDecisionsState.lastTransport = 'direct';
                lastDecisionsState.lastError = '';
                return { ...normalized, transport: 'direct', latencyMs };
            } catch (err) {
                if (err?.name === 'AbortError' && signal?.aborted) throw err;
                lastDecisionsState.lastError = String(err?.message || err);
                if (!canFallback) {
                    return { ok: false, error: lastDecisionsState.lastError, answers: {}, transport: 'direct', latencyMs: Date.now() - t0 };
                }
            }
        }

        // Fallback / Profile emulation via ST Connection Manager
        try {
            const messages = buildFallbackDecisionMessages({ state, questions });
            log(messages);
            const rawText = await sendLlmRequest({
                profileId: dCfg.fallbackProfileId || cfg.workers?.defaultClerkProfileId || '',
                messages,
                maxTokens: maxTokens || Math.min(2000, Number(cfg.workers?.maxTokens) || 1200),
                signal,
            });
            const parsed = parseFallbackDecisionResponse(rawText, questions);
            const latencyMs = Date.now() - t0;
            if (!parsed.ok) {
                lastDecisionsState.lastError = parsed.error || 'Fallback parse error';
                return { ok: false, error: lastDecisionsState.lastError, answers: {}, transport: 'profile_fallback', latencyMs };
            }
            lastDecisionsState.lastLatencyMs = latencyMs;
            lastDecisionsState.lastTransport = 'profile_fallback';
            lastDecisionsState.lastError = '';
            return { ...parsed, transport: 'profile_fallback', latencyMs };
        } catch (err) {
            if (err?.name === 'AbortError' && signal?.aborted) throw err;
            const msg = String(err?.message || err);
            lastDecisionsState.lastError = msg;
            return { ok: false, error: msg, answers: {}, transport: 'profile_fallback', latencyMs: Date.now() - t0 };
        }
    }

    function applyTrackerMutations(mutations = []) {
        if (!Array.isArray(mutations) || !mutations.length) return;
        const cfg = getConfig();
        const ctState = store.getState('customTrackers') || {};
        const schemas = resolveAllTrackers(ctState, cfg);
        const byId = new Map(schemas.map(s => [s.id, s]));

        const trackersDelta = {};
        const reasons = [];
        for (const m of mutations) {
            const schema = byId.get(m.trackerId);
            if (!schema || schema.status === 'archived') continue;
            if (schema.kind === 'text') {
                trackersDelta[m.trackerId] = String(m.value ?? '');
                reasons.push(m.reason || schema.name);
            } else if (schema.kind === 'fields' && m.field) {
                const curVals = ctState.values?.[m.trackerId] || {};
                const fieldDef = schema.fields?.find(f => f.id === m.field);
                let nextVal = m.value;
                if (m.op === 'add' || (fieldDef && (fieldDef.type === 'number' || fieldDef.type === 'meter') && m.op === 'add')) {
                    nextVal = (Number(curVals[m.field]) || 0) + (Number(m.value) || 0);
                } else if (fieldDef && (fieldDef.type === 'number' || fieldDef.type === 'meter')) {
                    nextVal = Number(m.value);
                }
                trackersDelta[m.trackerId] = { ...(trackersDelta[m.trackerId] || {}), [m.field]: nextVal };
                reasons.push(m.reason || `${schema.name}.${m.field}`);
            }
        }
        if (Object.keys(trackersDelta).length) {
            store.recordUserEdit('customTrackers', {
                delta: { trackers: trackersDelta },
                summary: reasons.join('; ').slice(0, 120),
            });
        }
    }

    function collectNpcCandidates() {
        const cfg = getConfig();
        const npcs = store.getState('npcs') || { records: {} };
        const world = store.getState('world') || {};
        const presentNames = Object.values(world?.cast || {})
            .filter(c => c && (c.presence === 'present' || c.presence === 'remote'))
            .map(c => c.name);
        const limit = cfg.npcs?.injectionLimit ?? 3;
        const base = planNpcInjection(npcs.records, { presentNames, limit, maxStubs: 0 });
        const fixedKeys = new Set(base.full.filter(f => f.why === 'pinned' || f.why === 'on screen').map(f => f.key));
        const candidates = Object.entries(npcs.records || {})
            .filter(([k, r]) => r && r.name && !r.imageOnly && normalizeInjection(r.injection) === 'auto' && !fixedKeys.has(k))
            .map(([key, rec]) => ({ key, rec }));
        return {
            candidates,
            freeNpcSlots: Math.max(0, limit - fixedKeys.size),
        };
    }

    async function runPreTurnPass({
        recentText = '',
        userText = '',
        activeScripts = [],
        loreEntries = [],
        loreFolders = [],
        loreCandidateOverride = null,
        pinnedLoreIds = [],
        keywordLoreIds = [],
        combatBoardActive = false,
        askPlan = false,
        signal = null,
    } = {}) {
        const cfg = getConfig();
        const dCfg = mergeDecisionsConfig(cfg.decisions);
        if (!cfg.enabled || !dCfg.enabled) {
            return { ok: true, skipped: true };
        }

        const { candidates: npcCandidates, freeNpcSlots } = cfg.modules?.npcs
            ? collectNpcCandidates()
            : { candidates: [], freeNpcSlots: 0 };

        const built = buildPreTurnDecisionQuestions({
            config: cfg,
            state: store.getAllState(),
            loreEntries,
            loreFolders,
            loreCandidateOverride,
            pinnedLoreIds,
            keywordLoreIds,
            npcCandidates,
            freeNpcSlots,
            combatBoardActive,
            activeScripts,
            recentText,
            userText,
            userName: name1 || getContext()?.name1 || 'Player',
            askPlan,
        });

        if (!Object.keys(built.questions).length) {
            return { ok: true, skipped: true };
        }

        const res = await runDecisionsRequest({
            job: 'decisions_pre_turn',
            state: built.state,
            questions: built.questions,
            sessionId: getContext()?.chatId || '',
            signal,
        });
        if (!res.ok) {
            return { ok: false, error: res.error, transport: res.transport };
        }

        const applied = applyPreTurnDecisionAnswers({
            answers: res.answers,
            config: cfg,
            meta: built.meta,
        });

        if (applied.trackerMutations.length) {
            applyTrackerMutations(applied.trackerMutations);
        }

        lastDecisionsState = {
            ...lastDecisionsState,
            updatedAt: Date.now(),
            hostDecisions: { ...lastDecisionsState.hostDecisions, ...applied.hostDecisions },
            preTurn: {
                at: Date.now(),
                transport: res.transport,
                latencyMs: res.latencyMs,
                activatedLoreCount: applied.activatedLoreIds.length,
                expandedTermsCount: (applied.expandedLoreEntities?.length || 0) + (applied.expandedLoreConcepts?.length || 0),
                openedFolderCount: applied.openedLoreFolderIds?.length || 0,
                castNpcCount: applied.selectedCastNpcKeys.length,
                cyoaCount: applied.selectedCyoaSlots?.length ?? null,
                combatNudge: Boolean(applied.combatPreTurnNudge),
            },
        };

        return { ok: true, ...applied, transport: res.transport, latencyMs: res.latencyMs };
    }

    async function runLoreAmbiguityRerank({
        candidates = [],
        recentText = '',
        userText = '',
        signal = null,
    } = {}) {
        const cfg = getConfig();
        const dCfg = mergeDecisionsConfig(cfg.decisions);
        if (!cfg.enabled || !dCfg.enabled || cfg.lorebook?.ambiguityRerankEnabled === false || cfg.lorebook?.strategy === 'bm25_graph' || cfg.lorebook?.strategy === 'legacy') {
            return { ok: true, skipped: true, selectedIds: [], scores: {}, ranked: [] };
        }

        const built = buildLoreAmbiguityRerankQuestions({
            candidates,
            state: store.getAllState(),
            recentText,
            userText,
            config: cfg,
        });
        if (!Object.keys(built.questions).length) {
            return { ok: true, skipped: true, selectedIds: [], scores: {}, ranked: [] };
        }

        const res = await runDecisionsRequest({
            job: 'decisions_lore_rerank',
            state: built.state,
            questions: built.questions,
            sessionId: getContext()?.chatId || '',
            signal,
        });
        if (!res.ok) {
            return { ok: false, error: res.error, transport: res.transport, selectedIds: [], scores: {}, ranked: [] };
        }

        const applied = applyLoreAmbiguityRerankAnswers({
            answers: res.answers,
            meta: built.meta,
            threshold: dCfg.tasks?.lorebookActivation?.threshold ?? cfg.lorebook?.activateThreshold ?? 0.6,
        });
        return { ok: true, ...applied, transport: res.transport, latencyMs: res.latencyMs };
    }

    async function runPostTurnPass({
        latestAssistantText = '',
        recentText = '',
        combatBoardActive = false,
        askPlan = false,
        signal = null,
    } = {}) {
        const cfg = getConfig();
        const dCfg = mergeDecisionsConfig(cfg.decisions);
        if (!cfg.enabled || !dCfg.enabled) {
            return { ok: true, skipped: true };
        }

        const built = buildPostTurnDecisionQuestions({
            config: cfg,
            state: store.getAllState(),
            latestAssistantText,
            recentText,
            combatBoardActive,
            askPlan,
        });

        if (!Object.keys(built.questions).length) {
            return { ok: true, skipped: true };
        }

        const res = await runDecisionsRequest({
            job: 'decisions_post_turn',
            state: built.state,
            questions: built.questions,
            sessionId: getContext()?.chatId || '',
            signal,
        });
        if (!res.ok) {
            return { ok: false, error: res.error, transport: res.transport };
        }

        const applied = applyPostTurnDecisionAnswers({
            answers: res.answers,
            config: cfg,
            meta: built.meta,
        });

        if (applied.trackerMutations.length) {
            applyTrackerMutations(applied.trackerMutations);
        }

        lastDecisionsState = {
            ...lastDecisionsState,
            updatedAt: Date.now(),
            hostDecisions: { ...lastDecisionsState.hostDecisions, ...applied.hostDecisions },
            postTurn: {
                at: Date.now(),
                transport: res.transport,
                latencyMs: res.latencyMs,
                shouldSkipClerk: applied.shouldSkipClerk,
                triggeredClerkModules: applied.triggeredClerkModules,
                combatStart: applied.combatTrigger?.startCombat || false,
                lewdStart: applied.combatTrigger?.startLewdCombat || false,
                shouldRunChronicleAgent: applied.shouldRunChronicleAgent,
            },
        };

        return { ok: true, ...applied, transport: res.transport, latencyMs: res.latencyMs };
    }

    async function resolveNarrativeBranch({
        who = 'PC',
        forAction = 'Action',
        context = '',
        skill = '',
        branches = [],
        rng = null,
    } = {}) {
        const cfg = getConfig();
        const dCfg = mergeDecisionsConfig(cfg.decisions);
        const brCfg = dCfg.tasks.branchResolution;

        const validation = validateProposedBranches(branches, {
            enforceTierSpread: brCfg.enforceTierSpread !== false,
            requireFailureBranch: brCfg.requireFailureBranch !== false,
        });
        if (!validation.ok) {
            return { ok: false, error: validation.error, rejectedByGuardrail: true };
        }

        // The rewritten turn gets a new verdict, so the one it replaces no longer counts.
        if (rewriteBase) {
            lastDecisionsState.branchHistory = [...rewriteBase];
            rewriteBase = null;
        }

        const actor = { who, state: store.getAllState(), userName: name1 || getContext()?.name1 || '', config: cfg };
        const characterSummary = resolveBranchActorSummary(actor);
        const check = resolveSkillCheck({ ...actor, skill });

        const built = buildNarrativeBranchQuestion({
            who,
            forAction,
            context,
            branches: validation.branches,
            characterSummary,
            instructions: brCfg.instructions,
            tonePreset: brCfg.tonePreset || '',
            steeringNotes: brCfg.steeringNotes || '',
            pacingMomentum: Boolean(brCfg.pacingMomentum),
            recentTiers: lastDecisionsState.branchHistory,
            check,
        });

        const res = await runDecisionsRequest({
            job: 'decisions_branch',
            state: built.state,
            questions: built.questions,
            sessionId: getContext()?.chatId || '',
        });

        const answer = res.ok ? res.answers?.branch : null;
        const unanswered = answer?.type !== 'choice';
        if (unanswered) {
            try { onBranchFallback?.({ forAction, error: res.ok ? 'the model gave no answer' : (res.error || 'request failed') }); } catch { /* ignore */ }
        }

        const resolved = resolveNarrativeBranchDecision({
            who,
            forAction,
            branches: built.branches,
            answer,
            resolutionStyle: brCfg.resolutionStyle || 'weighted_roll',
            bias: brCfg.bias ?? 0,
            temperature: brCfg.temperature ?? 1.0,
            failForwardBoost: brCfg.failForwardBoost ?? 0,
            pacingMomentum: Boolean(brCfg.pacingMomentum),
            recentTiers: lastDecisionsState.branchHistory,
            check,
            dc: check ? ((res.ok && readDifficulty(res.answers?.difficulty)) || DEFAULT_DC) : null,
            rng,
        });

        if (resolved.ok && resolved.chosen?.tier) {
            lastDecisionsState.branchHistory = [...lastDecisionsState.branchHistory, resolved.chosen.tier].slice(-10);
            try { onBranchHistoryChanged?.([...lastDecisionsState.branchHistory]); } catch { /* ignore */ }
        }

        return { ...resolved, unanswered, transport: res.transport, latencyMs: res.latencyMs };
    }

    /** How hard the scene makes an action, as a DC; null when the model gave no answer. */
    async function judgeDifficulty({ who = 'PC', forAction = '', recentText = '' } = {}) {
        const res = await runDecisionsRequest({
            job: 'decisions_difficulty',
            state: { who, forAction, recentScene: String(recentText || '').slice(-1600) },
            questions: { difficulty: difficultyQuestion() },
            sessionId: getContext()?.chatId || '',
        });
        return res.ok ? readDifficulty(res.answers?.difficulty) : null;
    }

    async function verifyCombatToolCall({ kind = 'combat', participants = [], recentText = '' } = {}) {
        const cfg = getConfig();
        const dCfg = mergeDecisionsConfig(cfg.decisions);
        const detCfg = dCfg.tasks.combatDetection;
        if (!dCfg.enabled || !detCfg.enabled || !detCfg.midTurnGate) {
            return { allowed: true };
        }

        const isLewd = kind === 'lewd';
        const question = isLewd
            ? {
                type: 'noul',
                instructions: cfg.combat?.lewdTriggerMode === 'always'
                    ? 'Has an intimate sexual encounter concretely begun in the current scene?'
                    : 'Has an explicit intimate contest with stakes or a winner concretely begun in the current scene?',
            }
            : {
                type: 'noul',
                instructions: detCfg.instructions,
            };

        const res = await runDecisionsRequest({
            job: `decisions_combat_gate_${kind}`,
            state: {
                proposedAction: isLewd ? 'StartLewdCombat' : 'StartCombat',
                participants,
                recentScene: String(recentText || '').slice(-1600),
            },
            questions: { gate: question },
            sessionId: getContext()?.chatId || '',
        });

        // Fail-open if request failed or refused so tool calling isn't deadlocked by transient API errors
        if (!res.ok || !res.answers?.gate || res.answers.gate.type === 'refusal') {
            return { allowed: true, bypassed: true };
        }
        const prob = res.answers.gate.noul ?? 0;
        const threshold = detCfg.threshold ?? 0.7;
        return {
            allowed: prob >= threshold,
            probability: prob,
            threshold,
        };
    }

    async function chooseCombatTurn({ board, unitId } = {}) {
        const cfg = getConfig();
        const dCfg = mergeDecisionsConfig(cfg.decisions);
        if (!dCfg.enabled || !dCfg.tasks.combatAi.enabled) return null;

        const built = buildCombatAiDecisionQuestion({
            board,
            unitId,
            instructions: dCfg.tasks.combatAi.instructions,
        });
        if (!built.questions || !built.candidates.length) return null;

        const res = await runDecisionsRequest({
            job: 'decisions_combat_ai',
            state: built.state,
            questions: built.questions,
            sessionId: getContext()?.chatId || '',
        });
        if (!res.ok) return null;

        return selectCombatAiMoveFromDecision({
            answer: res.answers?.move,
            candidates: built.candidates,
        });
    }

    async function testDecisionsConnection(overrideCfg = null) {
        const cfg = getConfig();
        const dCfg = mergeDecisionsConfig(overrideCfg || cfg.decisions);
        const testQuestions = {
            is_valid: { type: 'noul', instructions: 'Is the sword made of steel?' },
            material: {
                type: 'choice',
                instructions: 'Pick the primary material.',
                criteria: { steel: 'Metal steel blade', wood: 'Wooden training sword' },
            },
        };
        const t0 = Date.now();
        const prevMode = dCfg.mode;
        try {
            if (prevMode === 'direct' || (prevMode === 'hybrid' && hasDirectTarget(dCfg))) {
                const raw = await sendDecisionsRequest({
                    endpointUrl: dCfg.endpointUrl,
                    apiKey: dCfg.apiKey,
                    model: dCfg.model,
                    state: 'The knight draws a tempered steel longsword.',
                    questions: testQuestions,
                    timeoutMs: dCfg.timeoutMs || 8000,
                });
                const norm = normalizeDecisionsResponse(raw, testQuestions);
                const ms = Date.now() - t0;
                return {
                    ok: true,
                    transport: 'direct',
                    ms,
                    model: norm.model || dCfg.model,
                    answers: norm.answers,
                    message: `Connected via /v1/decisions (${ms}ms): noul=${norm.answers.is_valid?.noul ?? '?'}, choice=${norm.answers.material?.choice ?? '?'}`,
                };
            }
        } catch (err) {
            if (prevMode === 'direct') {
                return { ok: false, transport: 'direct', ms: Date.now() - t0, message: String(err?.message || err) };
            }
        }

        // Profile fallback test
        try {
            const messages = buildFallbackDecisionMessages({
                state: 'The knight draws a tempered steel longsword.',
                questions: testQuestions,
            });
            const rawText = await sendLlmRequest({
                profileId: dCfg.fallbackProfileId || cfg.workers?.defaultClerkProfileId || '',
                messages,
                maxTokens: 256,
            });
            const parsed = parseFallbackDecisionResponse(rawText, testQuestions);
            const ms = Date.now() - t0;
            if (!parsed.ok) {
                return { ok: false, transport: 'profile_fallback', ms, message: parsed.error || 'Fallback parse failed' };
            }
            return {
                ok: true,
                transport: 'profile_fallback',
                ms,
                answers: parsed.answers,
                message: `Connected via ST Profile Fallback (${ms}ms): noul=${parsed.answers.is_valid?.noul ?? '?'}, choice=${parsed.answers.material?.choice ?? '?'}`,
            };
        } catch (err) {
            return { ok: false, transport: 'profile_fallback', ms: Date.now() - t0, message: String(err?.message || err) };
        }
    }

    return {
        runDecisionsRequest,
        runPreTurnPass,
        runLoreAmbiguityRerank,
        runPostTurnPass,
        resolveNarrativeBranch,
        judgeDifficulty,
        verifyCombatToolCall,
        chooseCombatTurn,
        testDecisionsConnection,
        /** Call when a generation starts; pass the earlier tiers when it rewrites a turn, else null. */
        setBranchRewriteBase: (tiers) => { rewriteBase = Array.isArray(tiers) ? [...tiers] : null; },
        getBranchHistory: () => [...lastDecisionsState.branchHistory],
        setBranchHistory: (arr) => { lastDecisionsState.branchHistory = Array.isArray(arr) ? arr.map(String).slice(-10) : []; },
        getLastDecisionsState: () => lastDecisionsState.hostDecisions,
        getLastTelemetry: () => lastDecisionsState,
        resetSessionState,
    };
}
