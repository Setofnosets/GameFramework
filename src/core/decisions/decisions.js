/**
 * Core Decisions Engine (`/api/v1/decisions` protocol + batched framework tasks).
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import { cryptoRandomInt } from '../dice/dice.js';
import { extractJsonObject } from '../prompt/json-extract.js';
import { chebyshevDistance, hasLineOfSight } from '../combat/aoe.js';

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
                bias: 0, // -2 (Heroic/Forgiving) to +2 (Gritty/Dramatic)
                instructions: 'Evaluate the plausibility of each candidate narrative branch given the character sheet, active statuses, and scene context.',
            },
            lorebookActivation: {
                enabled: true,
                threshold: 0.6,
                maxCandidates: 24,
                instructions: 'Is this lorebook entry directly relevant to the current scene, location, active cast, or player action?',
            },
            lorebookChronicleGate: {
                enabled: true,
                threshold: 0.65,
                instructions: 'Did a lasting, chronicle-worthy lore development, world shift, or major revelation occur in the latest reply?',
            },
            cyoaTuning: {
                enabled: true,
                threshold: 0.55,
                targetCount: 4,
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
    return {
        ...def,
        ...raw,
        tasks: mergedTasks,
        customList: Array.isArray(raw.customList) ? deepClone(raw.customList) : [],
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
    pinnedLoreIds = [],
    keywordLoreIds = [],
    npcCandidates = [],
    freeNpcSlots = 0,
    combatBoardActive = false,
    activeScripts = [],
    recentText = '',
    userText = '',
    userName = 'Player',
} = {}) {
    const dCfg = mergeDecisionsConfig(config.decisions);
    const tasks = dCfg.tasks;
    const enabledMods = config.modules || {};
    const questions = {};
    const meta = {
        loreMap: {},
        castMap: {},
        cyoaMap: {},
        customMap: {},
        epMap: {},
        freeNpcSlots: Math.max(0, Number(freeNpcSlots) || 0),
    };

    // 1. Pre-Turn Semantic Lorebook Activation
    if (enabledMods.lorebookAgent && tasks.lorebookActivation.enabled && loreEntries.length) {
        const candidates = selectLoreCandidates({
            allEntries: loreEntries,
            pinnedIds: pinnedLoreIds,
            keywordIds: keywordLoreIds,
            recentText,
            userText,
            maxCandidates: tasks.lorebookActivation.maxCandidates,
        });
        candidates.forEach((entry, i) => {
            const qKey = `lore__${i}`;
            meta.loreMap[qKey] = entry.id;
            questions[qKey] = {
                type: 'noul',
                instructions: `${tasks.lorebookActivation.instructions}\nEntry: "${entry.title}" (Keys: ${(entry.keys || []).slice(0, 6).join(', ') || 'none'})\nSummary: ${String(entry.content || '').slice(0, 260)}`,
            };
        });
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

    const world = state.world || {};
    const presentCast = Object.values(world.cast || {})
        .filter(c => c && (c.presence === 'present' || c.presence === 'remote'))
        .map(c => c.name);

    const requestState = {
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

    // 1. Lorebook activations
    const loreHits = [];
    for (const [qKey, entryId] of Object.entries(meta.loreMap || {})) {
        const ans = answers[qKey];
        if (ans?.type === 'noul' && ans.noul >= (tasks.lorebookActivation.threshold ?? 0.6)) {
            loreHits.push({ id: entryId, score: ans.noul });
        }
    }
    loreHits.sort((a, b) => b.score - a.score);
    const activatedLoreIds = loreHits.map(x => x.id);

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
        activatedLoreIds,
        selectedCastNpcKeys,
        selectedCyoaSlots,
        combatPreTurnNudge,
        customDirectives,
        trackerMutations,
        hostDecisions,
    };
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
];

export function buildPostTurnDecisionQuestions({
    config = {},
    state = {},
    latestAssistantText = '',
    recentText = '',
    combatBoardActive = false,
} = {}) {
    const dCfg = mergeDecisionsConfig(config.decisions);
    const tasks = dCfg.tasks;
    const enabledMods = config.modules || {};
    const questions = {};
    const meta = {
        clerkModules: [],
        customMap: {},
        combatChecked: false,
        lewdChecked: false,
        chronicleChecked: false,
    };

    // 1. Clerk Module Gatekeeper
    if (tasks.clerkGatekeeper.enabled) {
        for (const m of CLERK_GATE_MODULES) {
            const cfgKey = m.id === 'maps' ? 'dungeonMaps' : m.id;
            if (!enabledMods[cfgKey]) continue;
            if (combatBoardActive && (m.id === 'rpgSheet' || m.id === 'economy')) continue;
            meta.clerkModules.push(m.id);
            questions[`clerk__${m.id}`] = {
                type: 'noul',
                instructions: `${tasks.clerkGatekeeper.instructions} Module "${m.id}": ${m.desc}`,
            };
        }
    }

    // 2. Post-Turn Combat / Lewd Detection
    if (enabledMods.combat && tasks.combatDetection.enabled && tasks.combatDetection.postTurnAction !== 'off' && !combatBoardActive) {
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

    const requestState = {
        location: state.world?.location || '',
        time: state.world?.time || '',
        recentContext: String(recentText || '').slice(-1500),
        latestReply: String(latestAssistantText || '').slice(0, 3000),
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

    return {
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

export function buildNarrativeBranchQuestion({
    who = 'PC',
    forAction = 'Action',
    context = '',
    branches = [],
    characterSummary = null,
    instructions = '',
} = {}) {
    const norm = normalizeBranches(branches);
    const criteria = {};
    for (const b of norm) {
        criteria[b.id] = `[Tier: ${b.tier}] ${b.label}: ${b.description}`;
    }
    const baseInstr = instructions || 'Evaluate the plausibility of each candidate narrative branch given the character sheet, active statuses, and scene context.';
    return {
        branches: norm,
        state: {
            who,
            forAction,
            context: String(context || ''),
            ...(characterSummary ? { character: characterSummary } : {}),
        },
        questions: {
            branch: {
                type: 'choice',
                instructions: `${baseInstr} Assign higher probability to outcomes that fit ${who}'s capabilities, conditions, and leverage.`,
                criteria,
            },
        },
    };
}

export function applyBiasToBranchProbabilities(probs = {}, branches = [], bias = 0) {
    const clampedBias = Math.max(-2, Math.min(2, Number(bias) || 0));
    const weighted = {};
    let sum = 0;
    for (const b of branches) {
        const baseP = Math.max(0.0001, Number(probs[b.id]) || 0);
        const tension = TIER_TENSION[b.tier] ?? 0;
        const factor = clampedBias === 0 ? 1 : Math.exp(clampedBias * 0.65 * tension);
        const w = baseP * factor;
        weighted[b.id] = w;
        sum += w;
    }
    const out = {};
    for (const b of branches) {
        out[b.id] = sum > 0 ? Number((weighted[b.id] / sum).toFixed(4)) : Number((1 / Math.max(1, branches.length)).toFixed(4));
    }
    return out;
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
    rng = null,
} = {}) {
    const norm = normalizeBranches(branches);
    if (!norm.length) {
        return { ok: false, error: 'At least 2 candidate branches are required for ResolveNarrativeBranch.' };
    }

    const rawProbs = {};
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
        for (const b of norm) {
            rawProbs[b.id] = 1 / norm.length;
        }
    }

    const probs = applyBiasToBranchProbabilities(rawProbs, norm, bias);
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

    const modeLabel = style === 'argmax' ? 'Argmax' : `Weighted Roll ${Math.round((roll ?? 0) * 100)}%`;
    const probSummary = norm.map(b => `${b.label} ${Math.round((probs[b.id] || 0) * 100)}%`).join(', ');
    const formatted = `⚖️ ${who} (${forAction}) — Decision Model [${modeLabel}]: [${probSummary}] → Chosen Path: [${chosen.tier.toUpperCase()}] ${chosen.label} — ${chosen.description}`;

    return {
        ok: true,
        who,
        forAction,
        resolutionStyle: style,
        bias: Number(bias) || 0,
        roll,
        rawProbabilities: rawProbs,
        probabilities: probs,
        chosen,
        formatted,
    };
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
