/**
 * Core Decisions Engine (`/api/v1/decisions` protocol + batched framework tasks).
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import { cryptoRandomInt } from '../dice/dice.js';
import { extractJsonObject } from '../prompt/json-extract.js';
import { chebyshevDistance, hasLineOfSight } from '../combat/aoe.js';
import { whoIs, nameWords } from '../entities/names.js';
import { isNarratedCombatOn } from '../../modules/narrated-combat.js';
import { defeatCheckQuestion, defeatCheckState, isDefeatOn, pendingDefeatCheck } from '../../modules/defeat.js';
import { activeRun, planQuestionsAfter, planQuestionsBefore, readPlanAnswersAfter, readPlanAnswersBefore } from '../../modules/plan-run.js';
import { narrativeUnitView } from '../../modules/player-card.js';
import { computeDerivedSheetStats, getRuleset } from '../rulesets/rulesets.js';
import { checkBranchShift, difficultyQuestion } from '../rulesets/skill-check.js';

export const BUILT_IN_DECISIONS = {
    branchResolution: {
        id: 'branchResolution',
        label: 'Narrative Branch Resolution',
        description: 'Alternative/companion to dice rolling where the narrator proposes outcome paths and the Decision model weighs or selects one.',
        phase: 'tool',
        type: 'choice',
    },
    lorebookActivation: {
        id: 'lorebookActivation',
        label: 'Pre-Turn Semantic Lorebook Activation',
        description: 'Scores unpinned, non-keyword lorebook entries before prompt assembly so relevant lore arrives on the exact turn needed.',
        phase: 'pre_turn',
        type: 'noul',
    },
    lorebookExpansion: {
        id: 'lorebookExpansion',
        label: 'Pre-Turn Semantic Lorebook Query Expansion',
        description: 'Extracts implied entities and setting concepts in O(1) questions so local BM25/graph retrieval stays fast regardless of lorebook size.',
        phase: 'pre_turn',
        type: 'multi_extract_text',
    },
    lorebookChronicleGate: {
        id: 'lorebookChronicleGate',
        label: 'Lorebook Chronicle Gate',
        description: 'Gates the heavy LLM Chronicle-writing pass so it only runs when a lasting lore shift occurred.',
        phase: 'post_turn',
        type: 'noul',
    },
    cyoaTuning: {
        id: 'cyoaTuning',
        label: 'Context-Aware CYOA Tuning',
        description: 'Selects conditional CYOA choice slots matching the current scene context alongside pinned slots.',
        phase: 'pre_turn',
        type: 'noul',
    },
    combatDetection: {
        id: 'combatDetection',
        label: '3-Stage Combat & Contest Detection',
        description: 'Pre-turn prompt nudge, mid-turn tool-call verification gate, and post-turn auto-launch/confirm when hostilities break out.',
        phase: 'multi',
        type: 'noul',
    },
    npcCasting: {
        id: 'npcCasting',
        label: 'Instant NPC Casting Director',
        description: 'Scores off-screen "auto" NPCs pre-turn to pick who gets full dossier slots in <Relevant_NPCs>.',
        phase: 'pre_turn',
        type: 'noul',
    },
    clerkGatekeeper: {
        id: 'clerkGatekeeper',
        label: 'Clerk Module Gatekeeper',
        description: 'Filters post-turn Clerk extraction schemas to only modules whose state changed, or skips Clerk entirely on idle chatter.',
        phase: 'post_turn',
        type: 'noul',
    },
    combatAi: {
        id: 'combatAi',
        label: 'Tactical Combat AI Move Selector',
        description: 'Uses a choice decision over legal combat board actions for fast enemy turns without JSON parse errors.',
        phase: 'combat',
        type: 'choice',
    },
    scriptTriggers: {
        id: 'scriptTriggers',
        label: 'Semantic Card Script & EventPack Triggers',
        description: 'Evaluates EventPack decision predicates and populates hostState.decisions for JS/Python card scripts.',
        phase: 'pre_turn',
        type: 'noul',
    },
};

export const BRANCH_TONE_PRESETS = {
    grounded: {
        id: 'grounded',
        label: 'Grounded / Simulationist',
        description: 'Strictly weighs character stats, injuries, gear, and leverage with calibrated odds.',
        bias: 0,
        temperature: 0.85,
        failForwardBoost: 0,
        pacingMomentum: false,
        evaluationHint: 'Prioritize realistic capability, stats, gear, injuries, and concrete tactical/situational leverage above dramatic convenience.',
    },
    heroic: {
        id: 'heroic',
        label: 'Heroic / Pulp',
        description: 'Favors bold competence, daring saves, and heroic momentum.',
        bias: -1,
        temperature: 1.0,
        failForwardBoost: 0.35,
        pacingMomentum: true,
        evaluationHint: 'Reward bold initiative, heroic grit, and clever improvisation; reserve total defeat for reckless overreach.',
    },
    gritty: {
        id: 'gritty',
        label: 'Gritty / Noir',
        description: 'Harsh stakes where victories carry real costs and setbacks bite.',
        bias: 1.25,
        temperature: 0.9,
        failForwardBoost: 0,
        pacingMomentum: false,
        evaluationHint: 'Enforce unforgiving consequences, attrition, and real risk; clean triumphs should be rare unless leverage is overwhelming.',
    },
    fail_forward: {
        id: 'fail_forward',
        label: 'Fail-Forward Drama',
        description: 'Boosts mixed outcomes and costly twists over dead-end failures so scenes stay in motion.',
        bias: 0.25,
        temperature: 1.1,
        failForwardBoost: 0.75,
        pacingMomentum: true,
        evaluationHint: 'Favor dramatic momentum, partial wins with strings attached, and escalating complications over flat stalemates or dead-end failures.',
    },
    chaotic: {
        id: 'chaotic',
        label: 'Chaotic / Unpredictable',
        description: 'Flattens odds so wild upsets, miracles, and disasters happen more often.',
        bias: 0,
        temperature: 1.65,
        failForwardBoost: 0.25,
        pacingMomentum: false,
        evaluationHint: 'Keep unlikely twists and volatile outcomes live whenever the situation has genuine uncertainty.',
    },
    real_stakes: {
        id: 'real_stakes',
        label: 'Real Stakes',
        description: 'Losses are offered, chosen and kept. Also fills in the matching guidance, house rules and settings.',
        bias: 0.5,
        temperature: 1.0,
        failForwardBoost: 0,
        pacingMomentum: false,
        evaluationHint: 'Weigh the position as it stands. A real loss is a normal result whenever the opposition holds the advantage.',
    },
};

/** Text the Real Stakes preset adds to the player's own guidance and house rules. */
export const REAL_STAKES_TEXT = {
    proposalGuidance: 'Always include one branch tagged "failure" in which the character does not get what they wanted and loses something concrete: freedom, an ally, an item, ground, status, health or time. "Succeeds at a cost" is mixed, not failure. Write the failure branch as a finished event with a named consequence, not as a threat or a near miss. No branch may contain a rescue, a lucky interruption or a sudden change of heart unless it was already set up in the story. In context, list the opposition\'s advantages as fully as the character\'s own. If the character is beaten, restrained or hopelessly outmatched, the best branch is limiting the loss, not winning.',
    steeringNotes: 'Judge the position, not the protagonist. Being the player character is not an advantage, and a confident description of an action is not evidence that it works. When the character is outnumbered, injured, exhausted, restrained, unprepared or facing a clearly stronger opponent, failure is the most likely result. Repeating an approach that already failed is less likely to work, not more. Give success the highest probability only when the context names a specific advantage that explains it. Do not prefer mixed as a safe middle choice.',
};

export const BRANCH_CONSEQUENCE_FOCUSES = {
    tactical: {
        id: 'tactical',
        label: 'Physical / Tactical',
        promptHint: 'positioning, hazards, injuries, or combat advantage',
    },
    social: {
        id: 'social',
        label: 'Social / Political',
        promptHint: 'reputation, leverage, witnesses, faction heat, or social fallout',
    },
    relationships: {
        id: 'relationships',
        label: 'Relationship Stakes',
        promptHint: 'trust, attraction, rivalry, loyalty, or emotional shifts with NPCs',
    },
    resources: {
        id: 'resources',
        label: 'Resource & Cost',
        promptHint: 'exhaustion, spent gear/gold, time pressure, or costly bargains',
    },
    mystery: {
        id: 'mystery',
        label: 'Mystery & Plot Twists',
        promptHint: 'hidden clues, unintended revelations, secrets exposed, or third-party interference',
    },
};

export function createDefaultDecisionsConfig() {
    return {
        enabled: false,
        mode: 'hybrid', // 'hybrid' | 'direct' | 'profile'
        endpointUrl: 'https://openrouter.ai/api/v1/decisions',
        apiKey: '',
        model: 'liquid/d1.2',
        fallbackProfileId: '',
        timeoutMs: 8000,
        tasks: {
            branchResolution: {
                enabled: true,
                resolutionStyle: 'weighted_roll', // 'weighted_roll' | 'argmax'
                engineCoexistence: 'hybrid', // 'hybrid' | 'decisions_only' | 'dice_only'
                triggerFrequency: 'inherit', // 'inherit' | 'dramatic' | 'full'
                tonePreset: 'grounded', // 'grounded' | 'heroic' | 'gritty' | 'fail_forward' | 'chaotic' | 'custom'
                bias: 0, // -2 (Heroic/Forgiving) to +2 (Gritty/Dramatic)
                temperature: 1.0,
                failForwardBoost: 0,
                pacingMomentum: false,
                targetBranchCount: 3,
                enforceTierSpread: true,
                requireFailureBranch: true,
                consequenceFocuses: [],
                proposalGuidance: '',
                steeringNotes: '',
                instructions: 'Evaluate the plausibility of each candidate narrative branch given the character sheet, active statuses, and scene context.',
            },
            lorebookActivation: {
                enabled: true,
                threshold: 0.6,
                maxCandidates: 24,
                instructions: 'Is this lorebook entry directly relevant to the current scene, location, active cast, or player action?',
            },
            lorebookExpansion: {
                enabled: true,
                entityInstructions: 'List specific people, locations, factions, items, species, or proper nouns directly relevant to or implied by the upcoming turn.',
                conceptInstructions: 'List 3-6 setting concepts, laws, magic rules, cultural norms, or background lore topics the narrator needs for this turn, even if not explicitly named.',
            },
            lorebookChronicleGate: {
                enabled: true,
                threshold: 0.65,
                instructions: 'Did a lasting, chronicle-worthy lore development, world shift, or major revelation occur in the latest reply?',
            },
            cyoaTuning: {
                enabled: true,
                threshold: 0.55,
                instructions: 'Does this CYOA choice archetype fit the immediate dramatic situation and player opportunities?',
            },
            combatDetection: {
                enabled: true,
                preTurnNudge: true,
                midTurnGate: true,
                postTurnAction: 'auto_launch', // 'auto_launch' | 'confirm_toast' | 'off'
                threshold: 0.7,
                instructions: 'Have concrete physical hostilities (or an explicit intimate contest) begun in this exchange, beyond mere verbal tension?',
            },
            npcCasting: {
                enabled: true,
                threshold: 0.5,
                maxCandidates: 20,
                instructions: 'Is this off-screen NPC likely to appear, be referenced, or influence the upcoming turn?',
            },
            clerkGatekeeper: {
                enabled: true,
                threshold: 0.4,
                instructions: 'Did the latest reply change state belonging to this tracking module?',
            },
            combatAi: {
                enabled: true,
                instructions: 'Select the strongest tactical action for the active enemy unit given unit positions, HP, and ranges.',
            },
            scriptTriggers: {
                enabled: true,
                defaultThreshold: 0.65,
            },
        },
        customList: [],
    };
}

export function mergeDecisionsConfig(raw) {
    const def = createDefaultDecisionsConfig();
    if (!raw || typeof raw !== 'object') return def;
    const mergedTasks = {};
    for (const [k, v] of Object.entries(def.tasks)) {
        mergedTasks[k] = { ...v, ...(raw.tasks?.[k] && typeof raw.tasks[k] === 'object' ? raw.tasks[k] : {}) };
    }
    const validFocusIds = new Set(Object.keys(BRANCH_CONSEQUENCE_FOCUSES));
    if (mergedTasks.branchResolution) {
        const rawFocuses = Array.isArray(mergedTasks.branchResolution.consequenceFocuses)
            ? mergedTasks.branchResolution.consequenceFocuses
            : [];
        mergedTasks.branchResolution.consequenceFocuses = [...new Set(rawFocuses.filter(id => validFocusIds.has(id)))];
    }
    return {
        ...def,
        ...raw,
        tasks: mergedTasks,
        customList: Array.isArray(raw.customList) ? deepClone(raw.customList) : [],
    };
}

export function applyBranchTonePreset(branchCfg = {}, presetId = 'grounded') {
    const preset = BRANCH_TONE_PRESETS[presetId];
    if (!preset) {
        return { ...(branchCfg || {}), tonePreset: branchCfg?.tonePreset || 'grounded' };
    }
    return {
        ...(branchCfg || {}),
        tonePreset: preset.id,
        bias: preset.bias,
        temperature: preset.temperature,
        failForwardBoost: preset.failForwardBoost,
        pacingMomentum: preset.pacingMomentum,
    };
}

/** Adds `text` after what the player wrote, unless it is already there (pasted text may differ in whitespace). */
function appendOnce(current, text) {
    const flat = (s) => String(s || '').replace(/\\/g, '').replace(/\s+/g, ' ').trim();
    if (flat(current).includes(flat(text))) return current;
    return [String(current || '').trim(), text].filter(Boolean).join('\n\n');
}

/** Everything the Real Stakes preset sets on branch resolution. The player's own text is kept. */
export function applyRealStakes(branchCfg = {}) {
    return {
        ...applyBranchTonePreset(branchCfg, 'real_stakes'),
        enabled: true,
        engineCoexistence: branchCfg?.engineCoexistence === 'decisions_only' ? 'decisions_only' : 'hybrid',
        triggerFrequency: 'full',
        targetBranchCount: 4,
        enforceTierSpread: true,
        requireFailureBranch: true,
        proposalGuidance: appendOnce(branchCfg?.proposalGuidance, REAL_STAKES_TEXT.proposalGuidance),
        steeringNotes: appendOnce(branchCfg?.steeringNotes, REAL_STAKES_TEXT.steeringNotes),
    };
}

export function resolveEffectiveBranchConfig(config = {}) {
    const dCfg = mergeDecisionsConfig(config?.decisions);
    const br = dCfg.tasks.branchResolution;
    const decisionsEnabled = Boolean(dCfg.enabled && br.enabled !== false);
    const coexistence = decisionsEnabled ? (br.engineCoexistence || 'hybrid') : 'dice_only';
    const diceStrictness = config?.diceStrictness || 'off';

    let branchStrictness = 'off';
    if (decisionsEnabled && coexistence !== 'dice_only') {
        if (br.triggerFrequency === 'dramatic' || br.triggerFrequency === 'full') {
            branchStrictness = br.triggerFrequency;
        } else {
            branchStrictness = diceStrictness !== 'off'
                ? diceStrictness
                : (coexistence === 'decisions_only' ? 'dramatic' : 'off');
        }
    }

    const diceActive = diceStrictness !== 'off' && (coexistence === 'dice_only' || coexistence === 'hybrid');
    const branchesActive = branchStrictness !== 'off' && (coexistence === 'decisions_only' || coexistence === 'hybrid');
    const decisionsBranchMode = !branchesActive ? 'off' : (diceActive ? 'hybrid' : 'decisions_only');

    return {
        decisionsEnabled,
        coexistence,
        diceStrictness,
        branchStrictness,
        diceActive,
        branchesActive,
        decisionsBranchMode,
        branchConfig: br,
    };
}

export function normalizeCustomDecisionWatcher(raw = {}, idx = 0) {
    const name = String(raw.name || `Watcher ${idx + 1}`).trim() || `Watcher ${idx + 1}`;
    const id = String(raw.id || name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `watcher_${idx + 1}`);
    const phase = raw.phase === 'post_turn' ? 'post_turn' : 'pre_turn';
    const type = ['noul', 'choice', 'score'].includes(raw.type) ? raw.type : 'noul';
    const threshold = clamp01(raw.threshold, 0.65);
    const effectType = ['prompt_directive', 'tracker_update', 'script_only'].includes(raw.effectType) ? raw.effectType : 'prompt_directive';
    const trackerOp = raw.trackerOp === 'add' ? 'add' : 'set';
    return {
        id,
        name,
        enabled: raw.enabled !== false,
        phase,
        type,
        threshold,
        instructions: String(raw.instructions || '').trim(),
        criteria: raw.criteria ?? null,
        effectType,
        directiveText: String(raw.directiveText || ''),
        trackerId: String(raw.trackerId || ''),
        trackerField: String(raw.trackerField || ''),
        trackerOp,
        trackerValue: raw.trackerValue !== undefined ? String(raw.trackerValue) : '',
    };
}

function clamp01(v, fallback = 0) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(1, n));
}

function normalizeProbMap(probs, allowedKeys = null) {
    if (!probs || typeof probs !== 'object' || Array.isArray(probs)) return null;
    const keys = Array.isArray(allowedKeys) && allowedKeys.length ? allowedKeys : Object.keys(probs);
    const out = {};
    let sum = 0;
    const lowerMap = new Map(Object.entries(probs).map(([k, v]) => [String(k).toLowerCase(), v]));
    for (const k of keys) {
        const rawVal = probs[k] !== undefined ? probs[k] : lowerMap.get(String(k).toLowerCase());
        const n = Math.max(0, Number(rawVal) || 0);
        out[k] = n;
        sum += n;
    }
    if (sum <= 0) return null;
    for (const k of keys) out[k] = Number((out[k] / sum).toFixed(6));
    return out;
}

export function buildDecisionsRequestBody({ model = 'liquid/d1.2', state = '', questions = {}, sessionId = '', provider = null } = {}) {
    const body = {
        model: String(model || 'liquid/d1.2').trim() || 'liquid/d1.2',
        state: state === undefined || state === null ? '' : state,
        questions: questions && typeof questions === 'object' ? questions : {},
    };
    if (sessionId) body.session_id = String(sessionId).slice(0, 256);
    if (provider && typeof provider === 'object') body.provider = provider;
    return body;
}

export function normalizeDecisionAnswer(ans, questionDef = {}) {
    if (!ans || typeof ans !== 'object') {
        if (typeof ans === 'boolean') return { type: 'noul', noul: ans ? 1 : 0, confidence: 1 };
        if (typeof ans === 'number' && Number.isFinite(ans)) return { type: 'noul', noul: clamp01(ans), confidence: 1 };
        return { type: 'refusal', refused: true };
    }
    if (ans.type === 'refusal' || ans.refused) {
        return { type: 'refusal', refused: true };
    }

    const qType = questionDef?.type === 'predicate' ? 'noul' : (questionDef?.type || ans.type || 'noul');

    if (qType === 'noul') {
        let p = ans.noul ?? ans.probability ?? ans.score ?? ans.value;
        if (typeof p === 'boolean') p = p ? 1 : 0;
        const noul = clamp01(p, 0);
        const confidence = Number.isFinite(Number(ans.confidence)) ? clamp01(ans.confidence) : Math.max(noul, 1 - noul);
        return { type: 'noul', noul, confidence };
    }

    if (qType === 'choice') {
        const criteria = questionDef?.criteria && typeof questionDef.criteria === 'object' && !Array.isArray(questionDef.criteria)
            ? questionDef.criteria
            : null;
        const allowedKeys = criteria ? Object.keys(criteria) : null;
        const probs = normalizeProbMap(ans.probabilities, allowedKeys);
        let choice = ans.choice ?? ans.value ?? '';
        if (allowedKeys && allowedKeys.length) {
            const lowerMatch = allowedKeys.find(k => k.toLowerCase() === String(choice || '').toLowerCase());
            if (lowerMatch) {
                choice = lowerMatch;
            } else if (probs) {
                choice = Object.entries(probs).sort((a, b) => b[1] - a[1])[0]?.[0] || allowedKeys[0];
            } else {
                choice = allowedKeys[0];
            }
        } else if (!choice && probs) {
            choice = Object.entries(probs).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
        }
        const confidence = Number.isFinite(Number(ans.confidence))
            ? clamp01(ans.confidence)
            : (probs && choice && probs[choice] !== undefined ? probs[choice] : 1);
        return {
            type: 'choice',
            choice: String(choice || ''),
            ...(probs ? { probabilities: probs } : {}),
            confidence,
        };
    }

    if (qType === 'score') {
        const levels = Array.isArray(questionDef?.criteria) ? questionDef.criteria.length : 0;
        const maxIdx = Math.max(1, levels > 0 ? levels - 1 : 4);
        const levelKeys = Array.from({ length: maxIdx + 1 }, (_, i) => String(i));
        const probs = normalizeProbMap(ans.probabilities, levelKeys);
        let scoreNum = Number(ans.score ?? ans.value);
        if (!Number.isFinite(scoreNum) && probs) {
            scoreNum = Object.entries(probs).reduce((acc, [idx, p]) => acc + Number(idx) * p, 0);
        }
        if (!Number.isFinite(scoreNum)) scoreNum = 0;
        scoreNum = Math.max(0, Math.min(maxIdx, scoreNum));
        const confidence = Number.isFinite(Number(ans.confidence)) ? clamp01(ans.confidence) : 1;
        return {
            type: 'score',
            score: Number(scoreNum.toFixed(4)),
            ...(probs ? { probabilities: probs } : {}),
            confidence,
        };
    }

    if (qType.startsWith('multi_extract_')) {
        let list = [];
        if (Array.isArray(ans.value)) {
            list = ans.value.map(v => (qType === 'multi_extract_number' ? Number(v) : String(v))).filter(v => (qType === 'multi_extract_number' ? Number.isFinite(v) : Boolean(String(v).trim())));
        } else if (typeof ans.value === 'string' && ans.value.trim()) {
            list = ans.value.split(',').map(s => s.trim()).filter(Boolean);
        }
        return {
            type: qType,
            value: list,
            ...(Number.isFinite(Number(ans.p_null)) ? { p_null: clamp01(ans.p_null) } : {}),
            ...(Number.isFinite(Number(ans.confidence)) ? { confidence: clamp01(ans.confidence) } : {}),
        };
    }

    if (qType.startsWith('extract_')) {
        return {
            type: qType,
            value: ans.value ?? null,
            ...(Number.isFinite(Number(ans.p_null)) ? { p_null: clamp01(ans.p_null) } : {}),
            ...(Number.isFinite(Number(ans.confidence)) ? { confidence: clamp01(ans.confidence) } : {}),
        };
    }

    return { ...ans, type: qType };
}

export function normalizeDecisionsResponse(rawJson, questions = {}) {
    const rawAnswers = (rawJson && typeof rawJson === 'object' && rawJson.answers && typeof rawJson.answers === 'object')
        ? rawJson.answers
        : (rawJson && typeof rawJson === 'object' ? rawJson : {});
    const answers = {};
    for (const [key, qDef] of Object.entries(questions || {})) {
        answers[key] = normalizeDecisionAnswer(rawAnswers[key], qDef);
    }
    return {
        ok: true,
        id: String(rawJson?.id || ''),
        model: String(rawJson?.model || ''),
        provider: String(rawJson?.provider || ''),
        answers,
        usage: rawJson?.usage || null,
    };
}

export function buildFallbackDecisionMessages({ state = '', questions = {} } = {}) {
    const sys = [
        'You are a high-precision structured Decision Engine emulating POST /api/v1/decisions.',
        'Evaluate the provided STATE and answer EVERY question in QUESTIONS.',
        'Output ONLY a single valid JSON object with shape: { "answers": { "<questionKey>": ... } }.',
        'Answer formats by question type:',
        '- "noul" / "predicate": { "type": "noul", "noul": <float 0.0 to 1.0 probability true> }',
        '- "choice": { "type": "choice", "choice": "<exact winning option key>", "probabilities": { "<key>": <float summing to 1.0> } }',
        '- "score": { "type": "score", "score": <float 0 to N-1>, "probabilities": { "0": <float>, ... } }',
        '- "multi_extract_text": { "type": "multi_extract_text", "value": ["item1", "item2"] }',
        '- "extract_text" / "extract_number": { "type": "<type>", "value": <value or null> }',
        'No prose, no markdown explanation outside the JSON.',
    ].join('\n');

    const stateText = typeof state === 'string' ? state : JSON.stringify(state);
    const user = [
        'STATE:',
        stateText,
        '',
        'QUESTIONS:',
        JSON.stringify(questions, null, 2),
    ].join('\n');

    return [
        { role: 'system', content: sys },
        { role: 'user', content: user },
    ];
}

export function parseFallbackDecisionResponse(rawText, questions = {}) {
    const raw = String(rawText || '').trim();
    if (!raw) return { ok: false, error: 'Empty fallback decision response', answers: {} };
    const { value, error } = extractJsonObject(raw);
    if (!value || typeof value !== 'object') {
        return { ok: false, error: error || 'Decision fallback response was not a JSON object', answers: {} };
    }
    const payload = value.answers && typeof value.answers === 'object' ? value : { answers: value };
    return normalizeDecisionsResponse(payload, questions);
}

// ── Candidate Filtering & Batched Pre-Turn / Post-Turn Evaluators ──────────

function tokenizeText(text) {
    return new Set(
        String(text || '')
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter(w => w.length >= 3)
    );
}

export function selectLoreCandidates({
    allEntries = [],
    pinnedIds = [],
    keywordIds = [],
    recentText = '',
    userText = '',
    maxCandidates = 24,
} = {}) {
    const skip = new Set([...(pinnedIds || []), ...(keywordIds || [])]);
    const cap = Math.max(1, Number(maxCandidates) || 24);
    const queryTokens = tokenizeText(`${recentText}\n${userText}`);

    const scored = [];
    for (const entry of allEntries || []) {
        if (!entry?.id || skip.has(entry.id)) continue;
        const entryText = `${entry.title || ''} ${(entry.keys || []).join(' ')} ${(entry.content || '').slice(0, 260)}`;
        const entryTokens = tokenizeText(entryText);
        let overlap = 0;
        for (const t of queryTokens) {
            if (entryTokens.has(t)) overlap += 1;
        }
        const titleBoost = (entry.title && String(userText + ' ' + recentText).toLowerCase().includes(entry.title.toLowerCase())) ? 5 : 0;
        scored.push({
            entry,
            localScore: overlap + titleBoost + (entry.readOnly ? 0.1 : 0.2),
        });
    }

    scored.sort((a, b) => b.localScore - a.localScore);
    return scored.slice(0, cap).map(s => s.entry);
}

export function isCyoaSlotPinned(slot) {
    if (!slot || typeof slot !== 'object') return true;
    if (slot.mode === 'decision' || slot.pinned === false) return false;
    return true;
}

export function buildPreTurnDecisionQuestions({
    config = {},
    state = {},
    loreEntries = [],
    loreFolders = [],
    loreCandidateOverride = null,
    pinnedLoreIds = [],
    keywordLoreIds = [],
    npcCandidates = [],
    freeNpcSlots = 0,
    combatBoardActive = false,
    activeScripts = [],
    recentText = '',
    userText = '',
    userName = 'Player',
    askPlan = false,
} = {}) {
    const dCfg = mergeDecisionsConfig(config.decisions);
    const tasks = dCfg.tasks;
    const enabledMods = config.modules || {};
    const questions = {};
    const meta = {
        loreMap: {},
        loreFolderMap: {},
        castMap: {},
        cyoaMap: {},
        customMap: {},
        epMap: {},
        freeNpcSlots: Math.max(0, Number(freeNpcSlots) || 0),
    };

    // 1. Pre-Turn Semantic Lorebook Activation, O(1) Query Expansion & Folder Routing
    const loreStrategy = config.lorebook?.strategy;
    if (enabledMods.lorebookAgent && loreStrategy !== 'bm25_graph') {
        const expansionExplicitlyOn = config.lorebook?.decisionsExpansionEnabled === true;
        const expansionEnabled = Boolean(
            tasks.lorebookExpansion?.enabled &&
            config.lorebook?.decisionsExpansionEnabled !== false
        );

        // 1a. Proposal E: O(1) semantic query expansion regardless of lorebook size
        if (expansionEnabled) {
            questions.lore__entities = {
                type: 'multi_extract_text',
                instructions: tasks.lorebookExpansion.entityInstructions,
            };
            questions.lore__concepts = {
                type: 'multi_extract_text',
                instructions: tasks.lorebookExpansion.conceptInstructions,
            };
        }

        // 1b. Proposal B: Stage-1 coarse folder routing
        if (Array.isArray(loreFolders) && loreFolders.length && config.lorebook?.taxonomyEnabled) {
            const folderInstr = 'Is this lorebook folder likely to contain background entries relevant to the current scene, location, active cast, or player action?';
            loreFolders.forEach((folder, i) => {
                if (!folder?.id) return;
                const qKey = `lore_folder__${i}`;
                meta.loreFolderMap[qKey] = folder.id;
                const keysHint = Array.isArray(folder.topKeys) && folder.topKeys.length
                    ? ` (Keywords: ${folder.topKeys.slice(0, 8).join(', ')})`
                    : '';
                const desc = folder.description ? `\n${String(folder.description).slice(0, 220)}` : '';
                questions[qKey] = {
                    type: 'noul',
                    instructions: `${folderInstr}\nFolder: "${folder.label || folder.id}"${keysHint}${desc}`,
                };
            });
        }

        // 1c. Per-entry noul scoring (override candidates, legacy/taxonomy mode, or expansion disabled)
        const hasOverride = Array.isArray(loreCandidateOverride);
        const shouldEmitLoreScoring = Boolean(
            tasks.lorebookActivation.enabled && (
                hasOverride
                || !expansionEnabled
                || loreStrategy === 'legacy'
                || loreStrategy === 'taxonomy'
                || (!loreStrategy && !expansionExplicitlyOn)
            )
        );
        if (shouldEmitLoreScoring && (hasOverride ? loreCandidateOverride.length : loreEntries.length)) {
            const candidates = hasOverride
                ? loreCandidateOverride
                : selectLoreCandidates({
                    allEntries: loreEntries,
                    pinnedIds: pinnedLoreIds,
                    keywordIds: keywordLoreIds,
                    recentText,
                    userText,
                    maxCandidates: tasks.lorebookActivation.maxCandidates,
                });
            candidates.forEach((entry, i) => {
                if (!entry?.id) return;
                const qKey = `lore__${i}`;
                meta.loreMap[qKey] = entry.id;
                questions[qKey] = {
                    type: 'noul',
                    instructions: `${tasks.lorebookActivation.instructions}\nEntry: "${entry.title}" (Keys: ${(entry.keys || []).slice(0, 6).join(', ') || 'none'})\nSummary: ${String(entry.content || '').slice(0, 260)}`,
                };
            });
        }
    }

    // 2. Instant NPC Casting Director
    if (enabledMods.npcs && tasks.npcCasting.enabled && meta.freeNpcSlots > 0 && npcCandidates.length) {
        const cap = Math.max(1, Number(tasks.npcCasting.maxCandidates) || 20);
        npcCandidates.slice(0, cap).forEach(({ key, rec }, i) => {
            if (!key || !rec?.name) return;
            const qKey = `cast__${i}`;
            meta.castMap[qKey] = { key, name: rec.name };
            const hint = [rec.role, rec.hook || rec.agenda, rec.whereToFind].filter(Boolean).join(' | ').slice(0, 200);
            questions[qKey] = {
                type: 'noul',
                instructions: `${tasks.npcCasting.instructions}\nNPC: ${rec.name}${rec.aliases?.length ? ` (aka ${rec.aliases.join(', ')})` : ''}${hint ? ` — ${hint}` : ''}`,
            };
        });
    }

    // 3. Context-Aware CYOA Slot Tuning
    const slots = Array.isArray(config.cyoa?.slots) ? config.cyoa.slots : [];
    if (enabledMods.cyoa && tasks.cyoaTuning.enabled && slots.length) {
        slots.forEach((slot, idx) => {
            if (isCyoaSlotPinned(slot)) return;
            const qKey = `cyoa__${idx}`;
            meta.cyoaMap[qKey] = { idx, slot };
            const desc = String(slot.trigger || slot.label || slot.type || '').trim();
            questions[qKey] = {
                type: 'noul',
                instructions: `${tasks.cyoaTuning.instructions}\nSlot [${slot.type}] "${slot.label || slot.type}": ${desc}`,
            };
        });
    }

    // 4. Combat Pre-Turn Initiation Nudge
    if (enabledMods.combat && tasks.combatDetection.enabled && tasks.combatDetection.preTurnNudge && !combatBoardActive) {
        questions.combat__pre_turn = {
            type: 'noul',
            instructions: 'Is the player directly initiating or escalating into immediate physical combat or violence in this turn?',
        };
        if (config.combat?.lewdEnabled) {
            questions.lewd__pre_turn = {
                type: 'noul',
                instructions: config.combat?.lewdTriggerMode === 'always'
                    ? 'Is the player directly initiating an intimate sexual scene in this turn?'
                    : 'Is the player directly initiating an explicit high-stakes intimate contest or challenge?',
            };
        }
    }

    // 5. Custom Pre-Turn Watchers
    (dCfg.customList || []).forEach((rawWatcher, i) => {
        const w = normalizeCustomDecisionWatcher(rawWatcher, i);
        if (!w.enabled || w.phase !== 'pre_turn' || !w.instructions) return;
        const qKey = `custom__${w.id}`;
        meta.customMap[qKey] = w;
        const q = { type: w.type, instructions: w.instructions };
        if (w.criteria) q.criteria = deepClone(w.criteria);
        questions[qKey] = q;
    });

    // 6. Semantic EventPack Rules in Active Scripts
    if (enabledMods.scripting && tasks.scriptTriggers.enabled && Array.isArray(activeScripts)) {
        for (const script of activeScripts) {
            for (const rule of script?.eventPacks || []) {
                if (!rule || rule.disabled) continue;
                const d = rule.decision && typeof rule.decision === 'object' ? rule.decision : null;
                if (!d || !d.instructions) continue;
                const ruleId = String(d.id || rule.id || rule.name || 'rule');
                const qKey = `ep__${script.id}__${ruleId}`;
                meta.epMap[qKey] = {
                    scriptId: script.id,
                    decisionId: ruleId,
                    threshold: clamp01(d.threshold, tasks.scriptTriggers.defaultThreshold ?? 0.65),
                    type: ['noul', 'choice', 'score'].includes(d.type) ? d.type : 'noul',
                };
                const q = { type: meta.epMap[qKey].type, instructions: String(d.instructions) };
                if (d.criteria) q.criteria = deepClone(d.criteria);
                questions[qKey] = q;
            }
        }
    }

    // 7. Running story plan: did the player pick up on it?
    const plan = askPlan ? planQuestionsBefore(activeRun(config, state.planning)) : null;
    if (plan) Object.assign(questions, plan.questions);

    const world = state.world || {};
    const presentCast = Object.values(world.cast || {})
        .filter(c => c && (c.presence === 'present' || c.presence === 'remote'))
        .map(c => c.name);

    const requestState = {
        ...(plan ? { plan: plan.state } : {}),
        userName,
        location: world.location || '',
        time: world.time || '',
        weather: world.weather || '',
        arcPhase: world.arcPhase || '',
        scenePhase: world.scenePhase || '',
        presentCast,
        recentExchange: String(recentText || '').slice(-1800),
        latestUserInput: String(userText || '').slice(0, 1000),
    };

    return { state: requestState, questions, meta };
}

function isWatcherTriggered(ans, watcher) {
    if (!ans || ans.type === 'refusal' || ans.refused) return { triggered: false, probability: 0 };
    if (ans.type === 'noul') {
        const p = clamp01(ans.noul, 0);
        return { triggered: p >= (watcher.threshold ?? 0.65), probability: p };
    }
    if (ans.type === 'choice') {
        const p = clamp01(ans.confidence, 1);
        return { triggered: Boolean(ans.choice) && p >= (watcher.threshold ?? 0.5), probability: p };
    }
    if (ans.type === 'score') {
        const s = Number(ans.score || 0);
        const max = Math.max(1, Array.isArray(watcher.criteria) ? watcher.criteria.length - 1 : 4);
        const norm = clamp01(s / max, 0);
        return { triggered: norm >= (watcher.threshold ?? 0.65), probability: norm };
    }
    return { triggered: false, probability: 0 };
}

export function applyPreTurnDecisionAnswers({ answers = {}, config = {}, meta = {} } = {}) {
    const dCfg = mergeDecisionsConfig(config.decisions);
    const tasks = dCfg.tasks;

    // 1. Lorebook activations, O(1) expansion terms & Stage-1 folder routing
    const loreHits = [];
    for (const [qKey, entryId] of Object.entries(meta.loreMap || {})) {
        const ans = answers[qKey];
        if (ans?.type === 'noul' && ans.noul >= (tasks.lorebookActivation.threshold ?? 0.6)) {
            loreHits.push({ id: entryId, score: ans.noul });
        }
    }
    loreHits.sort((a, b) => b.score - a.score);
    const activatedLoreIds = loreHits.map(x => x.id);

    const extractTerms = (ans) => {
        if (!ans || ans.type === 'refusal' || ans.refused) return [];
        const raw = Array.isArray(ans.value)
            ? ans.value
            : (typeof ans.value === 'string' && ans.value.trim() ? ans.value.split(',') : []);
        const seen = new Set();
        const out = [];
        for (const item of raw) {
            const cleaned = String(item || '').trim();
            if (!cleaned) continue;
            const norm = cleaned.toLowerCase();
            if (seen.has(norm)) continue;
            seen.add(norm);
            out.push(cleaned);
        }
        return out;
    };
    const expandedLoreEntities = extractTerms(answers.lore__entities);
    const expandedLoreConcepts = extractTerms(answers.lore__concepts);

    const folderHits = [];
    const folderThreshold = config.lorebook?.folderThreshold ?? 0.5;
    const maxFoldersOpen = Math.max(1, Number(config.lorebook?.maxFoldersOpen) || 3);
    for (const [qKey, folderId] of Object.entries(meta.loreFolderMap || {})) {
        const ans = answers[qKey];
        if (ans?.type === 'noul' && ans.noul >= folderThreshold) {
            folderHits.push({ id: folderId, score: ans.noul });
        }
    }
    folderHits.sort((a, b) => b.score - a.score);
    const openedLoreFolderIds = folderHits.slice(0, maxFoldersOpen).map(x => x.id);

    // 2. NPC casting picks
    const castHits = [];
    for (const [qKey, info] of Object.entries(meta.castMap || {})) {
        const ans = answers[qKey];
        if (ans?.type === 'noul' && ans.noul >= (tasks.npcCasting.threshold ?? 0.5)) {
            castHits.push({ key: info.key, score: ans.noul });
        }
    }
    castHits.sort((a, b) => b.score - a.score);
    const freeSlots = Math.max(0, Number(meta.freeNpcSlots) || 0);
    const selectedCastNpcKeys = castHits
        .slice(0, freeSlots)
        .map(x => ({ key: x.key, why: `decision (${Math.round(x.score * 100)}%)`, score: x.score }));

    // 3. CYOA slots (Pinned + top conditional up to targetCount)
    const rawSlots = Array.isArray(config.cyoa?.slots) ? config.cyoa.slots : [];
    let selectedCyoaSlots = null;
    if (config.modules?.cyoa && tasks.cyoaTuning.enabled && rawSlots.length) {
        const targetCount = Math.max(1, Number(config.cyoa?.targetCount ?? tasks.cyoaTuning.targetCount ?? rawSlots.length) || 4);
        const threshold = tasks.cyoaTuning.threshold ?? 0.55;
        const pinned = [];
        const condScored = [];
        rawSlots.forEach((slot, idx) => {
            if (isCyoaSlotPinned(slot)) {
                pinned.push({ idx, slot });
            } else {
                const ans = answers[`cyoa__${idx}`];
                const score = ans?.type === 'noul' ? clamp01(ans.noul, 0) : 0;
                const refused = !ans || ans.type === 'refusal' || ans.refused;
                condScored.push({ idx, slot, score, refused });
            }
        });
        const remaining = Math.max(0, targetCount - pinned.length);
        const passing = condScored.filter(c => !c.refused && c.score >= threshold).sort((a, b) => b.score - a.score);
        const fallback = condScored.filter(c => !passing.includes(c)).sort((a, b) => b.score - a.score);
        const pickedCond = [...passing, ...fallback].slice(0, remaining);
        const chosenIndices = new Set([...pinned.map(p => p.idx), ...pickedCond.map(c => c.idx)]);
        selectedCyoaSlots = rawSlots.filter((_, idx) => chosenIndices.has(idx));
    }

    // 4. Combat Pre-Turn Nudge
    let combatPreTurnNudge = '';
    const combatThresh = tasks.combatDetection.threshold ?? 0.7;
    if (answers.combat__pre_turn?.type === 'noul' && answers.combat__pre_turn.noul >= combatThresh) {
        const style = config.combat?.style || 'tactical';
        const toolName = style === 'traditional' ? 'StartTraditionalCombat' : (style === 'tactical' ? 'StartTacticalCombat' : '');
        combatPreTurnNudge = toolName
            ? `<Decision_Combat_Nudge>Hostilities appear imminent (confidence ${Math.round(answers.combat__pre_turn.noul * 100)}%). If concrete combat begins in this beat, call ${toolName}.</Decision_Combat_Nudge>`
            : '<Decision_Combat_Nudge>Hostilities appear imminent. Adjudicate combat strictly using [RNG_QUEUE] and RPG Sheet stats.</Decision_Combat_Nudge>';
    } else if (answers.lewd__pre_turn?.type === 'noul' && answers.lewd__pre_turn.noul >= combatThresh) {
        combatPreTurnNudge = '<Decision_Combat_Nudge>An intimate contest appears imminent. Call StartLewdCombat if an explicit contest begins.</Decision_Combat_Nudge>';
    }

    // 5. Custom watchers & Script EventPack predicates
    const customDirectives = [];
    const trackerMutations = [];
    const hostDecisions = {};

    for (const [qKey, w] of Object.entries(meta.customMap || {})) {
        const ans = answers[qKey];
        const ev = isWatcherTriggered(ans, w);
        hostDecisions[w.id] = {
            triggered: ev.triggered,
            probability: ev.probability,
            type: ans?.type || w.type,
            choice: ans?.choice ?? null,
            score: ans?.score ?? null,
            probabilities: ans?.probabilities ?? null,
            value: ans?.value ?? null,
        };
        if (!ev.triggered) continue;
        if (w.effectType === 'prompt_directive' && w.directiveText) {
            customDirectives.push(`<Decision_Directive name="${w.name}">${w.directiveText}</Decision_Directive>`);
        } else if (w.effectType === 'tracker_update' && w.trackerId) {
            trackerMutations.push({
                trackerId: w.trackerId,
                field: w.trackerField || '',
                op: w.trackerOp || 'set',
                value: w.trackerValue,
                reason: `Decision watcher: ${w.name}`,
            });
        }
    }

    for (const [qKey, epInfo] of Object.entries(meta.epMap || {})) {
        const ans = answers[qKey];
        const ev = isWatcherTriggered(ans, { threshold: epInfo.threshold, criteria: null });
        hostDecisions[epInfo.decisionId] = {
            triggered: ev.triggered,
            probability: ev.probability,
            type: ans?.type || epInfo.type,
            choice: ans?.choice ?? null,
            score: ans?.score ?? null,
            probabilities: ans?.probabilities ?? null,
        };
    }

    if (answers.combat__pre_turn && answers.combat__pre_turn.type === 'noul') {
        hostDecisions.combat_pre_turn = {
            triggered: answers.combat__pre_turn.noul >= combatThresh,
            probability: answers.combat__pre_turn.noul,
            type: 'noul',
        };
    }

    return {
        planVerdict: readPlanAnswersBefore(answers),
        activatedLoreIds,
        expandedLoreEntities,
        expandedLoreConcepts,
        openedLoreFolderIds,
        selectedCastNpcKeys,
        selectedCyoaSlots,
        combatPreTurnNudge,
        customDirectives,
        trackerMutations,
        hostDecisions,
    };
}

// ── Proposal E Pass-2: Optional Tight Ambiguity Rerank ─────────────────────

export function buildLoreAmbiguityRerankQuestions({
    candidates = [],
    state = {},
    recentText = '',
    userText = '',
    config = {},
} = {}) {
    const dCfg = mergeDecisionsConfig(config.decisions);
    const baseInstr = dCfg.tasks?.lorebookActivation?.instructions
        || 'Is this lorebook entry directly relevant to the current scene, location, active cast, or player action?';
    const cap = Math.max(1, Math.min(12, Number(config.lorebook?.ambiguityRerankCap) || 10));

    const questions = {};
    const meta = { rerankMap: {} };
    let emitted = 0;

    for (const raw of Array.isArray(candidates) ? candidates : []) {
        if (emitted >= cap) break;
        const entry = raw?.entry && typeof raw.entry === 'object' ? raw.entry : raw;
        if (!entry?.id) continue;
        const qKey = `rerank__${emitted}`;
        meta.rerankMap[qKey] = entry.id;
        const keysHint = Array.isArray(entry.keys) && entry.keys.length
            ? entry.keys.slice(0, 6).join(', ')
            : 'none';
        questions[qKey] = {
            type: 'noul',
            instructions: `${baseInstr}\nEntry: "${entry.title || entry.id}" (Keys: ${keysHint})\nSummary: ${String(entry.content || '').slice(0, 320)}`,
        };
        emitted += 1;
    }

    const world = state?.world || {};
    const presentCast = Object.values(world.cast || {})
        .filter(c => c && (c.presence === 'present' || c.presence === 'remote'))
        .map(c => c.name);

    const requestState = {
        location: world.location || '',
        time: world.time || '',
        arcPhase: world.arcPhase || '',
        presentCast,
        recentExchange: String(recentText || '').slice(-1400),
        latestUserInput: String(userText || '').slice(0, 800),
    };

    return { state: requestState, questions, meta };
}

export function applyLoreAmbiguityRerankAnswers({
    answers = {},
    meta = {},
    threshold = 0.6,
} = {}) {
    const scores = {};
    const ranked = [];
    for (const [qKey, entryId] of Object.entries(meta.rerankMap || {})) {
        const ans = answers[qKey];
        if (!ans || ans.type !== 'noul') continue;
        const score = clamp01(ans.noul, 0);
        scores[entryId] = score;
        ranked.push({ id: entryId, score });
    }
    ranked.sort((a, b) => b.score - a.score);
    const selectedIds = ranked.filter(x => x.score >= threshold).map(x => x.id);
    return { selectedIds, scores, ranked };
}

export const CLERK_GATE_MODULES = [
    { id: 'world', desc: 'Did location, time, weather, outfits, positions, present cast, threads, or timers change?' },
    { id: 'bonds', desc: 'Did an NPC experience an emotional shift, bonding moment, attraction, trust, or tension change?' },
    { id: 'notebook', desc: 'Was a major plot truth hidden, clued, or revealed?' },
    { id: 'npcs', desc: 'Did a new named NPC appear, or did an NPC reveal new bio/goals/status/form changes?' },
    { id: 'customTrackers', desc: 'Did any custom plot tracker, clock, alarm, or meter value change?' },
    { id: 'rpgSheet', desc: 'Did PC HP, willpower, XP, abilities, statuses, or quests change?' },
    { id: 'economy', desc: 'Did PC inventory items, gear, or currency/gold change?' },
    { id: 'factions', desc: 'Did faction reputation, heat, or territory control change?' },
    { id: 'classSystem', desc: 'Did PC/party class mastery, promotions, races, or form evolution progress?' },
    { id: 'maps', desc: 'Did the party discover, connect, or move between dungeon map areas?' },
    { id: 'narratedCombat', desc: 'Did a fight start, end, or did any enemy take damage, heal, use a skill, or change status?' },
];

/** Gate question for customTrackers while the Clerk may spawn trackers: a brand-new arc must count, or the first tracker can never appear. */
export const CLERK_GATE_DYNAMIC_TRACKERS_DESC = 'Did any custom plot tracker, clock, alarm, or meter value change, OR did a new multi-turn pressure begin (a countdown, alarm, heist, ritual, investigation, hunt, curse or other lasting condition) that deserves its own tracker, OR did a tracked arc resolve?';

/** True when dynamic spawning is on and nothing is being tracked yet (manual schemas or active dynamic trackers). */
export function trackerSpawnOpen(config = {}, state = {}) {
    if (!config.modules?.customTrackers || !config.customTrackers?.dynamicEnabled) return false;
    const manual = (config.customTrackers?.schemas || []).filter(s => s && (s.name || s.id));
    const metaMap = state.customTrackers?.meta || {};
    const dyn = Object.values(state.customTrackers?.dynamicTrackers || {})
        .filter(t => t && (metaMap[t.id]?.status || t.status) !== 'archived');
    return manual.length === 0 && dyn.length === 0;
}

export function buildPostTurnDecisionQuestions({
    config = {},
    state = {},
    latestAssistantText = '',
    recentText = '',
    combatBoardActive = false,
    askPlan = false,
} = {}) {
    const dCfg = mergeDecisionsConfig(config.decisions);
    const tasks = dCfg.tasks;
    const enabledMods = config.modules || {};
    const questions = {};
    const meta = {
        clerkModules: [],
        trackerSpawnOpen: trackerSpawnOpen(config, state),
        customMap: {},
        combatChecked: false,
        lewdChecked: false,
        chronicleChecked: false,
        defeatCheck: combatBoardActive ? '' : pendingDefeatCheck(config, state.defeat),
    };

    // 1. Clerk Module Gatekeeper
    if (tasks.clerkGatekeeper.enabled) {
        for (const m of CLERK_GATE_MODULES) {
            const cfgKey = m.id === 'maps' ? 'dungeonMaps' : m.id;
            if (m.id === 'narratedCombat') {
                if (!isNarratedCombatOn(config, { combatBoardActive })) continue;
            } else if (!enabledMods[cfgKey]) continue;
            if (combatBoardActive && (m.id === 'rpgSheet' || m.id === 'economy')) continue;
            meta.clerkModules.push(m.id);
            const desc = m.id === 'customTrackers' && config.customTrackers?.dynamicEnabled
                ? CLERK_GATE_DYNAMIC_TRACKERS_DESC
                : m.desc;
            questions[`clerk__${m.id}`] = {
                type: 'noul',
                instructions: `${tasks.clerkGatekeeper.instructions} Module "${m.id}": ${desc}`,
            };
        }
    }

    // 2. Post-Turn Combat / Lewd Detection (not while a defeat still has to land)
    const defeatPending = isDefeatOn(config) && state.defeat?.active && state.defeat.phase !== 'aftermath';
    if (enabledMods.combat && tasks.combatDetection.enabled && tasks.combatDetection.postTurnAction !== 'off' && !combatBoardActive && !defeatPending) {
        meta.combatChecked = true;
        questions.combat__post_turn = {
            type: 'noul',
            instructions: tasks.combatDetection.instructions,
        };
        questions.combat__enemies = {
            type: 'multi_extract_text',
            instructions: 'List the names of active hostile enemies/opponents engaging in combat in this reply, if any.',
        };
        if (config.combat?.lewdEnabled) {
            meta.lewdChecked = true;
            questions.lewd__post_turn = {
                type: 'noul',
                instructions: config.combat?.lewdTriggerMode === 'always'
                    ? 'Has an intimate sexual encounter begun in the latest reply?'
                    : 'Has an explicit intimate contest with stakes or a winner begun in the latest reply?',
            };
            questions.lewd__partners = {
                type: 'multi_extract_text',
                instructions: 'List the names of intimate partners involved in this reply, if any.',
            };
        }
    }

    // 3. Lorebook Chronicle Gate
    if (enabledMods.lorebookAgent && tasks.lorebookChronicleGate.enabled) {
        meta.chronicleChecked = true;
        questions.lore__chronicle_gate = {
            type: 'noul',
            instructions: tasks.lorebookChronicleGate.instructions,
        };
    }

    // 4. Custom Post-Turn Watchers
    (dCfg.customList || []).forEach((rawWatcher, i) => {
        const w = normalizeCustomDecisionWatcher(rawWatcher, i);
        if (!w.enabled || w.phase !== 'post_turn' || !w.instructions) return;
        const qKey = `custom__${w.id}`;
        meta.customMap[qKey] = w;
        const q = { type: w.type, instructions: w.instructions };
        if (w.criteria) q.criteria = deepClone(w.criteria);
        questions[qKey] = q;
    });

    // 5. Defeat State check (one question, for the phase it is in)
    if (meta.defeatCheck) questions.defeat__check = { type: 'noul', instructions: defeatCheckQuestion(meta.defeatCheck) };

    // 6. Running story plan: is the hint on the page, and does the plan still hold?
    const plan = askPlan ? planQuestionsAfter(activeRun(config, state.planning)) : null;
    if (plan) Object.assign(questions, plan.questions);

    const defeat = meta.defeatCheck ? defeatCheckState(state.defeat) : null;
    const requestState = {
        ...(defeat ? { defeat } : {}),
        ...(plan ? { plan: plan.state } : {}),
        location: state.world?.location || '',
        time: state.world?.time || '',
        recentContext: String(recentText || '').slice(-1500),
        // A hint or a first move can sit anywhere in a long reply.
        latestReply: String(latestAssistantText || '').slice(0, plan?.questions.plan__shown ? 12000 : 3000),
    };

    return { state: requestState, questions, meta };
}

export function applyPostTurnDecisionAnswers({ answers = {}, config = {}, meta = {} } = {}) {
    const dCfg = mergeDecisionsConfig(config.decisions);
    const tasks = dCfg.tasks;

    // 1. Clerk Gatekeeper
    let triggeredClerkModules = null;
    let shouldSkipClerk = false;
    if (tasks.clerkGatekeeper.enabled && meta.clerkModules?.length) {
        const threshold = tasks.clerkGatekeeper.threshold ?? 0.4;
        const allRefused = meta.clerkModules.every(mid => {
            const a = answers[`clerk__${mid}`];
            return !a || a.type === 'refusal' || a.refused;
        });
        if (!allRefused) {
            triggeredClerkModules = meta.clerkModules.filter(mid => {
                const a = answers[`clerk__${mid}`];
                // Fail-open on single refused module check so we don't drop updates silently
                if (!a || a.type === 'refusal' || a.refused) return true;
                return a.type === 'noul' && a.noul >= threshold;
            });
            // Chicken-and-egg guard: with dynamic spawning on and nothing tracked yet, keep the spawn
            // schema in any Clerk pass that runs anyway, so the first tracker can be created.
            if (meta.trackerSpawnOpen && triggeredClerkModules.length && meta.clerkModules.includes('customTrackers') && !triggeredClerkModules.includes('customTrackers')) {
                triggeredClerkModules.push('customTrackers');
            }
            shouldSkipClerk = triggeredClerkModules.length === 0;
        }
    }

    // 2. Combat Auto-Trigger
    const combatThresh = tasks.combatDetection.threshold ?? 0.7;
    const combatProb = answers.combat__post_turn?.type === 'noul' ? answers.combat__post_turn.noul : 0;
    const lewdProb = answers.lewd__post_turn?.type === 'noul' ? answers.lewd__post_turn.noul : 0;
    const enemies = Array.isArray(answers.combat__enemies?.value) && answers.combat__enemies.value.length
        ? answers.combat__enemies.value
        : ['Hostile Opponent'];
    const partners = Array.isArray(answers.lewd__partners?.value) && answers.lewd__partners.value.length
        ? answers.lewd__partners.value
        : ['Partner'];

    const startCombat = Boolean(meta.combatChecked && combatProb >= combatThresh);
    const startLewdCombat = Boolean(!startCombat && meta.lewdChecked && lewdProb >= combatThresh);
    const combatTrigger = {
        startCombat,
        startLewdCombat,
        action: tasks.combatDetection.postTurnAction || 'auto_launch',
        enemies,
        partners,
        probability: combatProb,
        lewdProbability: lewdProb,
    };

    // 3. Lorebook Chronicle Gate
    let shouldRunChronicleAgent = null;
    if (meta.chronicleChecked) {
        const ca = answers.lore__chronicle_gate;
        if (ca && ca.type === 'noul') {
            shouldRunChronicleAgent = ca.noul >= (tasks.lorebookChronicleGate.threshold ?? 0.65);
        }
    }

    // 4. Custom Post-Turn Watchers
    const customDirectives = [];
    const trackerMutations = [];
    const hostDecisions = {};
    for (const [qKey, w] of Object.entries(meta.customMap || {})) {
        const ans = answers[qKey];
        const ev = isWatcherTriggered(ans, w);
        hostDecisions[w.id] = {
            triggered: ev.triggered,
            probability: ev.probability,
            type: ans?.type || w.type,
            choice: ans?.choice ?? null,
            score: ans?.score ?? null,
            probabilities: ans?.probabilities ?? null,
            value: ans?.value ?? null,
        };
        if (!ev.triggered) continue;
        if (w.effectType === 'prompt_directive' && w.directiveText) {
            customDirectives.push(`<Decision_Directive name="${w.name}">${w.directiveText}</Decision_Directive>`);
        } else if (w.effectType === 'tracker_update' && w.trackerId) {
            trackerMutations.push({
                trackerId: w.trackerId,
                field: w.trackerField || '',
                op: w.trackerOp || 'set',
                value: w.trackerValue,
                reason: `Decision watcher: ${w.name}`,
            });
        }
    }

    const defeatAnswer = answers.defeat__check;
    const defeatVerdict = meta.defeatCheck && defeatAnswer?.type === 'noul'
        ? { check: meta.defeatCheck, probability: defeatAnswer.noul }
        : null;

    return {
        planVerdict: readPlanAnswersAfter(answers),
        defeatVerdict,
        triggeredClerkModules,
        shouldSkipClerk,
        combatTrigger,
        shouldRunChronicleAgent,
        customDirectives,
        trackerMutations,
        hostDecisions,
    };
}

// ── Narrative Branch Resolution (Dice Alternative) ─────────────────────────

const TIER_TENSION = {
    triumph: -2,
    success: -1,
    mixed: 0,
    complication: 1,
    failure: 2,
};

export function normalizeBranches(branches = []) {
    return (Array.isArray(branches) ? branches : [])
        .filter(b => b && (b.label || b.description || b.id))
        .slice(0, 6)
        .map((b, i) => {
            const tier = TIER_TENSION[String(b.tier || '').toLowerCase()] !== undefined
                ? String(b.tier).toLowerCase()
                : 'mixed';
            const id = String(b.id || `branch_${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_') || `branch_${i + 1}`;
            return {
                id,
                label: String(b.label || `Option ${i + 1}`),
                tier,
                description: String(b.description || b.label || ''),
            };
        });
}

export function buildNarrativeBranchRubric(branchCfg = {}) {
    const targetCount = Math.max(2, Math.min(5, Math.round(Number(branchCfg?.targetBranchCount) || 3)));
    const lines = [
        `Propose ${targetCount} distinct, concrete outcome branches that meaningfully change the scene (avoid filler duplicates or unearned instant wins).`,
    ];
    if (branchCfg?.enforceTierSpread !== false) {
        lines.push('Include genuine risk: span at least 2 tiers with at least one setback or costly path (mixed, complication, or failure) — single-tier or all-positive branch sets will be rejected. Add a positive outcome (triumph/success) only when the character has a realistic path to it; from a lost position, every branch may be a setback.');
    } else {
        lines.push('Vary branch tiers honestly across genuine stakes and risk (triumph, success, mixed, complication, failure).');
    }
    if (branchCfg?.requireFailureBranch !== false) {
        lines.push('Always include at least one "failure" branch: the character does not get what they wanted and loses something concrete (freedom, an ally, an item, ground, status, health or time). "Succeeds at a cost" is mixed, not failure. Write it as a finished event, not a threat or a near miss. Sets without a failure branch will be rejected.');
    }
    if (Array.isArray(branchCfg?.consequenceFocuses)) {
        const parts = branchCfg.consequenceFocuses
            .map(id => BRANCH_CONSEQUENCE_FOCUSES[id])
            .filter(Boolean)
            .map(f => `${f.label} (${f.promptHint})`);
        if (parts.length) {
            lines.push(`Consequence focus: ${parts.join('; ')}.`);
        }
    }
    const guidance = String(branchCfg?.proposalGuidance || '').trim();
    if (guidance) {
        lines.push(`Branch proposal guidance: ${guidance}`);
    }
    return lines.join('\n');
}

export function validateProposedBranches(branches = [], { enforceTierSpread = true, requireFailureBranch = false } = {}) {
    const norm = normalizeBranches(branches);
    if (norm.length < 2) {
        return { ok: false, branches: norm, error: 'ResolveNarrativeBranch requires at least 2 candidate branches.' };
    }
    if (enforceTierSpread) {
        const POSITIVE = new Set(['triumph', 'success']);
        if (new Set(norm.map(b => b.tier)).size < 2) {
            return {
                ok: false,
                branches: norm,
                error: `Tier spread guardrail: all proposed branches share the same tier ("${norm[0].tier}"). Re-call ResolveNarrativeBranch with distinct tiers including at least one setback/costly path (mixed, complication, or failure) alongside a success path.`,
            };
        }
        if (norm.every(b => POSITIVE.has(b.tier))) {
            return {
                ok: false,
                branches: norm,
                error: 'Tier spread guardrail: all proposed branches are positive (triumph/success) with no genuine risk. Re-call ResolveNarrativeBranch including at least one mixed, complication, or failure branch.',
            };
        }
    }
    if (requireFailureBranch && !norm.some(b => b.tier === 'failure')) {
        return {
            ok: false,
            branches: norm,
            error: 'Failure guardrail: no proposed branch has the tier "failure". Re-call ResolveNarrativeBranch with a branch where the character does not get what they wanted and loses something concrete.',
        };
    }
    return { ok: true, branches: norm };
}

export function computePacingMomentumShift(recentTiers = []) {
    if (!Array.isArray(recentTiers) || !recentTiers.length) return 0;
    const tierSign = (tier) => {
        const t = String(tier || '').toLowerCase();
        if (t === 'triumph' || t === 'success') return 1;
        if (t === 'complication' || t === 'failure') return -1;
        return 0;
    };
    const streakSign = tierSign(recentTiers[recentTiers.length - 1]);
    if (streakSign === 0) return 0;
    let streakLen = 0;
    for (let i = recentTiers.length - 1; i >= 0; i--) {
        if (tierSign(recentTiers[i]) !== streakSign) break;
        streakLen += 1;
    }
    if (streakLen < 2) return 0;
    return Number((streakSign * Math.min(1.0, (streakLen - 1) * 0.45)).toFixed(2));
}

export function buildNarrativeBranchQuestion({
    who = 'PC',
    forAction = 'Action',
    context = '',
    branches = [],
    characterSummary = null,
    instructions = '',
    tonePreset = '',
    steeringNotes = '',
    pacingMomentum = false,
    recentTiers = [],
    check = null, // a resolved skill check: its bonus is applied to the odds afterwards
} = {}) {
    const norm = normalizeBranches(branches);
    const criteria = {};
    for (const b of norm) {
        criteria[b.id] = `[Tier: ${b.tier}] ${b.label}: ${b.description}`;
    }
    const baseInstr = instructions || 'Evaluate the plausibility of each candidate narrative branch given the character sheet, active statuses, and scene context.';
    const instrParts = [check
        ? baseInstr
        : `${baseInstr} Assign higher probability to outcomes that fit ${who}'s capabilities, conditions, and leverage.`,
    ];
    if (tonePreset && BRANCH_TONE_PRESETS[tonePreset]?.evaluationHint) {
        instrParts.push(BRANCH_TONE_PRESETS[tonePreset].evaluationHint);
    }
    const trimmedNotes = String(steeringNotes || '').trim();
    if (trimmedNotes) {
        instrParts.push(`User house rules & steering priorities: ${trimmedNotes}`);
    }
    if (check) {
        // Last, so it wins over hints that mention stats: the bonus must not count twice.
        instrParts.push(`Judge the situation only: conditions, opposition and leverage. ${who}'s ${check.name} skill is added to the odds separately, so do not count how skilled they are.`);
    }
    let character = characterSummary;
    if (check && character) {
        character = { ...character };
        delete character.attributes;
        delete character.skills;
    }
    const state = {
        who,
        forAction,
        context: String(context || ''),
        ...(character ? { character } : {}),
        ...(pacingMomentum && Array.isArray(recentTiers) && recentTiers.length
            ? { recentBranchOutcomes: recentTiers.slice(-5) }
            : {}),
    };
    return {
        branches: norm,
        state,
        questions: {
            branch: {
                type: 'choice',
                instructions: instrParts.join(' '),
                criteria,
            },
            ...(check ? { difficulty: difficultyQuestion() } : {}),
        },
    };
}

export function applyBranchSteeringProbabilities(
    probs = {},
    branches = [],
    { bias = 0, temperature = 1.0, failForwardBoost = 0, momentumShift = 0 } = {}
) {
    const T = Math.max(0.35, Math.min(2.5, Number(temperature) || 1.0));
    const effBias = Math.max(-2.5, Math.min(2.5, (Number(bias) || 0) + (Number(momentumShift) || 0)));
    const ff = Math.max(0, Math.min(1, Number(failForwardBoost) || 0));
    const weighted = {};
    let sum = 0;
    for (const b of branches) {
        const baseP = Math.max(0.0001, Number(probs[b.id]) || 0);
        const tempP = T === 1 ? baseP : Math.pow(baseP, 1 / T);
        const tension = TIER_TENSION[b.tier] ?? 0;
        const biasFactor = effBias === 0 ? 1 : Math.exp(effBias * 0.65 * tension);
        let ffFactor = 1;
        if (ff !== 0) {
            if (b.tier === 'mixed') ffFactor = Math.exp(ff * 0.85);
            else if (b.tier === 'complication') ffFactor = Math.exp(ff * 0.65);
            else if (b.tier === 'failure') ffFactor = Math.exp(-ff * 0.75);
        }
        const w = tempP * biasFactor * ffFactor;
        weighted[b.id] = w;
        sum += w;
    }
    const out = {};
    for (const b of branches) {
        out[b.id] = sum > 0
            ? Number((weighted[b.id] / sum).toFixed(4))
            : Number((1 / Math.max(1, branches.length)).toFixed(4));
    }
    return out;
}

export function applyBiasToBranchProbabilities(probs = {}, branches = [], bias = 0) {
    return applyBranchSteeringProbabilities(probs, branches, { bias });
}

function drawUnitFloat(rng) {
    if (rng && typeof rng.nextFloat === 'function') return rng.nextFloat();
    if (typeof rng === 'function') return rng();
    return cryptoRandomInt(0, 999999) / 1000000;
}

export function resolveNarrativeBranchDecision({
    who = 'PC',
    forAction = 'Action',
    branches = [],
    answer = null,
    resolutionStyle = 'weighted_roll',
    bias = 0,
    temperature = 1.0,
    failForwardBoost = 0,
    pacingMomentum = false,
    recentTiers = [],
    check = null,
    dc = null,
    rng = null,
} = {}) {
    const norm = normalizeBranches(branches);
    if (!norm.length) {
        return { ok: false, error: 'At least 2 candidate branches are required for ResolveNarrativeBranch.' };
    }

    const rawProbs = {};
    let modelAnswered = true;
    if (answer && answer.type === 'choice' && answer.probabilities) {
        for (const b of norm) {
            rawProbs[b.id] = Math.max(0, Number(answer.probabilities[b.id]) || 0);
        }
    } else if (answer && answer.type === 'choice' && answer.choice) {
        const otherShare = norm.length > 1 ? 0.15 / (norm.length - 1) : 0;
        for (const b of norm) {
            rawProbs[b.id] = b.id === answer.choice ? 0.85 : otherShare;
        }
    } else {
        modelAnswered = false;
        for (const b of norm) {
            rawProbs[b.id] = 1 / norm.length;
        }
    }

    const clampedTemp = Math.max(0.35, Math.min(2.5, Number(temperature) || 1.0));
    const clampedFf = Math.max(0, Math.min(1, Number(failForwardBoost) || 0));
    const momentumShift = pacingMomentum ? computePacingMomentumShift(recentTiers) : 0;
    const steered = applyBranchSteeringProbabilities(rawProbs, norm, {
        bias,
        temperature: clampedTemp,
        failForwardBoost: clampedFf,
        momentumShift,
    });
    // The skill check tilts the finished odds, so tone and bias settings can't crowd it out.
    const checkShift = checkBranchShift(check, dc);
    const probs = checkShift ? applyBranchSteeringProbabilities(steered, norm, { bias: checkShift }) : steered;
    const style = resolutionStyle === 'argmax' ? 'argmax' : 'weighted_roll';

    let chosen = norm[0];
    let roll = null;
    if (style === 'argmax') {
        chosen = [...norm].sort((a, b) => (probs[b.id] || 0) - (probs[a.id] || 0))[0];
    } else {
        roll = drawUnitFloat(rng);
        let acc = 0;
        for (const b of norm) {
            acc += probs[b.id] || 0;
            if (roll <= acc) {
                chosen = b;
                break;
            }
        }
        if (!chosen) chosen = norm[norm.length - 1];
    }

    const baseModeLabel = style === 'argmax' ? 'Argmax' : `Weighted Roll ${Math.round((roll ?? 0) * 100)}%`;
    const modeLabel = momentumShift !== 0
        ? `${baseModeLabel} · Momentum ${momentumShift > 0 ? '+' : ''}${momentumShift}`
        : baseModeLabel;
    const probSummary = norm.map(b => `${b.label} ${Math.round((probs[b.id] || 0) * 100)}%`).join(', ');
    const checkLabel = check ? `, ${check.label} vs difficulty ${dc}` : '';
    const formatted = `⚖️ ${who} (${forAction}${checkLabel}) — ${modelAnswered ? 'Decision Model' : 'Even odds, the Decision Model did not answer'} [${modeLabel}]: [${probSummary}] → Chosen Path: [${chosen.tier.toUpperCase()}] ${chosen.label} — ${chosen.description}`;

    return {
        ok: true,
        who,
        forAction,
        resolutionStyle: style,
        bias: Number(bias) || 0,
        temperature: clampedTemp,
        failForwardBoost: clampedFf,
        momentumShift,
        check,
        dc,
        checkShift,
        roll,
        rawProbabilities: rawProbs,
        probabilities: probs,
        chosen,
        formatted,
    };
}

/** Pass `config` so the hidden sheet's level, class and stats stay out while the RPG Sheet module is off. */
export function resolveBranchActorSummary({ who = 'PC', state = {}, userName = '', config = null } = {}) {
    const rpg = state?.rpgSheet;
    const world = state?.world;
    const npcs = state?.npcs;
    const bonds = state?.bonds;

    const sheetOn = !config?.modules || Boolean(config.modules.rpgSheet);

    const schema = getRuleset(config?.rpg?.rulesetId || rpg?.rulesetId, config?.rpg?.customSchemas);
    const signed = (n) => `${n >= 0 ? '+' : ''}${n}`;

    const summarizeUnit = (u, role, extra = {}) => (!sheetOn ? {
        role,
        ...narrativeUnitView(config, u),
        name: role === 'PC' && userName && (!u.name || u.name === 'Hero') ? userName : (u.name || who),
        ...extra,
    } : {
        role,
        name: u.name || who,
        level: u.level || 1,
        className: u.className || '',
        hp: `${u.hp ?? 25}/${u.maxHp ?? 25}`,
        willpower: `${u.willpower ?? 20}/${u.maxWillpower ?? 20}`,
        attributes: u.attributes || {},
        // Same totals as the sheet and the narrator's prompt: training + attribute + class bonus.
        skills: computeDerivedSheetStats(u, schema, {}, u.classBonuses || {}).skills.map(s => `${s.name}(${signed(s.total)})`),
        statuses: (u.statuses || []).map(s => (typeof s === 'string' ? s : s.name)).filter(Boolean),
        ...extra,
    });

    const pcAliases = [userName, 'PC', 'Player', 'You', 'User', '{{user}}'].filter(Boolean);
    const isPcMatch = !nameWords(who) || Boolean(
        whoIs({ pc: { name: rpg?.pc?.name || userName || 'PC', aliases: pcAliases } }, who)
    );
    if (isPcMatch) {
        if (rpg?.pc) {
            return summarizeUnit(rpg.pc, 'PC', {
                outfit: world?.pc?.outfit || '',
                condition: world?.pc?.visibleCondition || '',
            });
        }
        if (world?.pc) {
            return {
                role: 'PC',
                name: userName || who || 'PC',
                outfit: world.pc.outfit || '',
                condition: world.pc.visibleCondition || '',
            };
        }
        return null;
    }

    const partyKey = whoIs(rpg?.party, who, { nickname: true });
    if (partyKey && rpg?.party?.[partyKey]) {
        const castKey = whoIs(world?.cast, who, { nickname: true });
        const npcKey = whoIs(npcs?.records, who, { nickname: true });
        const cast = castKey ? world?.cast?.[castKey] : null;
        const npc = npcKey ? npcs?.records?.[npcKey] : null;
        const extra = {};
        if (cast?.outfit) extra.outfit = cast.outfit;
        if (cast?.position) extra.position = cast.position;
        if (cast?.visibleCondition) extra.condition = cast.visibleCondition;
        if (npc?.role) extra.npcRole = npc.role;
        if (npc?.personality) extra.personality = npc.personality;
        if (npc?.agenda) extra.agenda = npc.agenda;
        return summarizeUnit(rpg.party[partyKey], 'Party Companion', extra);
    }

    const npcKey = whoIs(npcs?.records, who, { nickname: true });
    const castKey = whoIs(world?.cast, who, { nickname: true });
    const bondKey = whoIs(bonds?.characters, who, { nickname: true });
    if (npcKey || castKey || bondKey) {
        const npc = npcKey ? npcs?.records?.[npcKey] : null;
        const cast = castKey ? world?.cast?.[castKey] : null;
        const bond = bondKey ? bonds?.characters?.[bondKey] : null;
        const summary = {
            role: npc?.role || 'NPC',
            name: npc?.name || cast?.name || bond?.name || String(who),
        };
        if (npc) {
            if (npc.species) summary.species = npc.species;
            if (npc.alignment) summary.alignment = npc.alignment;
            if (npc.personality) summary.personality = npc.personality;
            if (npc.agenda) summary.agenda = npc.agenda;
            if (npc.readOnPc) summary.readOnPc = npc.readOnPc;
            if (npc.notes) summary.notes = String(npc.notes).slice(0, 300);
        }
        if (cast) {
            if (cast.presence) summary.presence = cast.presence;
            if (cast.outfit) summary.outfit = cast.outfit;
            if (cast.position) summary.position = cast.position;
            if (cast.visibleCondition) summary.condition = cast.visibleCondition;
        }
        if (bond) {
            const bondParts = [];
            const mood = bond.mood || bond.values?.mood;
            if (mood) bondParts.push(`Mood: ${mood}`);
            const meters = bond.meters || bond.values;
            if (meters && typeof meters === 'object') {
                const meterList = Object.entries(meters)
                    .filter(([k, v]) => k !== 'mood' && v !== undefined && v !== null && v !== '')
                    .map(([k, v]) => `${k}: ${v}`);
                if (meterList.length) bondParts.push(meterList.join(', '));
            }
            if (bond.notes) bondParts.push(String(bond.notes).slice(0, 200));
            if (bondParts.length) summary.bond = bondParts.join(' | ');
        }
        return summary;
    }

    return { role: 'Unregistered Actor', name: String(who || 'Unknown') };
}

// ── Tactical Combat AI Move Selector ───────────────────────────────────────

export function enumerateLegalCombatMoves(board, unitId) {
    if (!board || !unitId) return { actor: null, candidates: [] };
    const actor = board.units?.find(u => u.id === unitId && !u.defeated);
    if (!actor) return { actor: null, candidates: [] };

    const foes = board.units.filter(u => !u.defeated && !u.observing && u.side !== actor.side);
    const allies = board.units.filter(u => !u.defeated && !u.observing && u.side === actor.side);
    const candidates = [];

    // 1. Direct attacks / multiattacks against in-range foes
    for (const foe of foes) {
        const dist = board.mode === 'tactical' ? chebyshevDistance(actor, foe) : 1;
        const los = board.mode !== 'tactical' || !board.grid || hasLineOfSight(board.grid, actor, foe);
        if (dist <= (actor.range || 1) && los) {
            const type = (actor.attacksPerRound || 1) > 1 ? 'multiattack' : 'attack';
            candidates.push({
                id: `atk_${foe.id}`,
                label: `${type === 'multiattack' ? 'Multiattack' : 'Attack'} ${foe.name}`,
                description: `Strike ${foe.name} (${foe.hp}/${foe.maxHp} HP, AC ${foe.ac}) at distance ${dist}.`,
                action: { actorId: actor.id, type, targetId: foe.id },
            });
        }
    }

    // 2. Available skills
    for (const sid of actor.skillIds || []) {
        const sk = board.skills?.[sid];
        if (!sk) continue;
        if (sk.slotLevel && (actor.spellSlots?.[sk.slotLevel]?.cur ?? 0) <= 0) continue;
        if (sk.intent === 'heal') {
            const hurtAlly = [...allies].sort((a, b) => (a.hp / a.maxHp) - (b.hp / b.maxHp))[0];
            if (hurtAlly && hurtAlly.hp < hurtAlly.maxHp) {
                candidates.push({
                    id: `skill_${sid}_${hurtAlly.id}`,
                    label: `Use ${sk.name} on ${hurtAlly.name}`,
                    description: `Heal ${hurtAlly.name} (${hurtAlly.hp}/${hurtAlly.maxHp} HP) using ${sk.name}.`,
                    action: { actorId: actor.id, type: 'skill', skillId: sid, targetId: hurtAlly.id, targetCell: { x: hurtAlly.x, y: hurtAlly.y } },
                });
            }
        } else if (foes.length) {
            const nearest = [...foes].sort((a, b) => chebyshevDistance(actor, a) - chebyshevDistance(actor, b))[0];
            const dist = board.mode === 'tactical' ? chebyshevDistance(actor, nearest) : 1;
            if (dist <= (sk.range || actor.range || 3)) {
                candidates.push({
                    id: `skill_${sid}_${nearest.id}`,
                    label: `Use ${sk.name} on ${nearest.name}`,
                    description: `Cast/use ${sk.name} targeting ${nearest.name} (${nearest.hp}/${nearest.maxHp} HP).`,
                    action: { actorId: actor.id, type: 'skill', skillId: sid, targetId: nearest.id, targetCell: { x: nearest.x, y: nearest.y } },
                });
            }
        }
    }

    // 3. Tactical advance toward nearest foe (when tactical mode)
    if (board.mode === 'tactical' && foes.length) {
        const nearest = [...foes].sort((a, b) => chebyshevDistance(actor, a) - chebyshevDistance(actor, b))[0];
        const dx = Math.sign(nearest.x - actor.x);
        const dy = Math.sign(nearest.y - actor.y);
        const step = { x: actor.x + dx, y: actor.y + dy };
        if (step.x !== actor.x || step.y !== actor.y) {
            candidates.push({
                id: `move_${nearest.id}`,
                label: `Advance toward ${nearest.name}`,
                description: `Move to (${step.x}, ${step.y}) to close distance with ${nearest.name} (dist ${chebyshevDistance(actor, nearest)}).`,
                action: { actorId: actor.id, type: 'move', targetCell: step },
            });
        }
    }

    // 4. Defend
    candidates.push({
        id: 'defend',
        label: 'Defend (+2 AC)',
        description: `Take a defensive stance (+2 AC) at ${actor.hp}/${actor.maxHp} HP.`,
        action: { actorId: actor.id, type: 'defend' },
    });

    return { actor, candidates: candidates.slice(0, 12) };
}

export function buildCombatAiDecisionQuestion({ board, unitId, instructions = '' } = {}) {
    const { actor, candidates } = enumerateLegalCombatMoves(board, unitId);
    if (!actor || !candidates.length) return { actor: null, candidates: [], state: null, questions: null };

    const criteria = {};
    for (const c of candidates) {
        criteria[c.id] = `${c.label}: ${c.description}`;
    }

    const state = {
        round: board.round,
        mode: board.mode,
        actor: { id: actor.id, name: actor.name, hp: actor.hp, maxHp: actor.maxHp, x: actor.x, y: actor.y, range: actor.range },
        units: (board.units || []).filter(u => !u.defeated).map(u => ({
            id: u.id, name: u.name, side: u.side, hp: u.hp, maxHp: u.maxHp, ac: u.ac, x: u.x, y: u.y,
        })),
    };

    const questions = {
        move: {
            type: 'choice',
            instructions: instructions || 'Select the strongest tactical action for the active enemy unit given unit positions, HP, and ranges.',
            criteria,
        },
    };

    return { actor, candidates, state, questions };
}

export function selectCombatAiMoveFromDecision({ answer, candidates = [] } = {}) {
    if (!answer || answer.type !== 'choice' || !answer.choice) return null;
    const picked = candidates.find(c => c.id === answer.choice);
    return picked ? picked.action : null;
}
