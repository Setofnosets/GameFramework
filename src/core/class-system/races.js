/**
 * Pure Race Registry, Racial Evolutions, Transformations & Lineage Ambition Engine.
 * Zero DOM / SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import {
    CLASS_AMBITION_MAX_HOOKS_PER_STEP,
    CLASS_AMBITION_MAX_GENERAL_HOOKS,
    CLASS_RACE_DEFAULT_AWAKEN_LEVEL,
    LEWD_DISCOVERY_RE,
    RACE_KINDS,
} from './constants.js';
import { normalizeSkillRace, normalizeSkillForm, slugifySkill } from '../rulesets/skill-registry.js';

export function slugifyRace(name) {
    return slugifySkill(name || 'human');
}

export function createEmptyLineageFields(initialRaceName = '') {
    const raceName = String(initialRaceName || '').trim();
    const raceId = raceName ? slugifyRace(raceName) : '';
    const raceHistory = raceId
        ? {
            [raceId]: {
                raceId,
                name: raceName,
                kind: 'base',
                awakened: false,
                reclaimLocked: false,
                reclaimSealedBy: '',
                reclaimReason: '',
                reclaimUnlocked: false,
                lastActiveAt: Date.now(),
            },
        }
        : {};
    return {
        raceId,
        raceName,
        bloodlineAwakened: false,
        raceHistory,
        forcedRaceArc: null,
        raceRoster: {
            evolutions: [],
            transformations: [],
        },
        activeFormId: '',
        activeFormName: '',
        raceAmbition: null,
    };
}

export function ensureLineageFields(state) {
    if (!state || typeof state !== 'object') return state;
    if (typeof state.raceId !== 'string') state.raceId = '';
    if (typeof state.raceName !== 'string') state.raceName = '';
    if (typeof state.bloodlineAwakened !== 'boolean') state.bloodlineAwakened = false;
    if (!state.raceHistory || typeof state.raceHistory !== 'object') state.raceHistory = {};
    if (state.forcedRaceArc === undefined) state.forcedRaceArc = null;
    if (!state.raceRoster || typeof state.raceRoster !== 'object') {
        state.raceRoster = { evolutions: [], transformations: [] };
    }
    if (!Array.isArray(state.raceRoster.evolutions)) state.raceRoster.evolutions = [];
    if (!Array.isArray(state.raceRoster.transformations)) state.raceRoster.transformations = [];
    if (typeof state.activeFormId !== 'string') state.activeFormId = '';
    if (typeof state.activeFormName !== 'string') state.activeFormName = '';
    if (state.raceAmbition === undefined) state.raceAmbition = null;
    return state;
}

// ── Shared Hardened Ambition Hook & Checklist Helpers ───────────────────────

const AMBITION_STOP_WORDS = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'onto', 'over', 'under',
    'your', 'their', 'his', 'her', 'its', 'you', 'are', 'was', 'were', 'has', 'have', 'had',
    'class', 'step', 'milestone', 'ambition', 'progress', 'lineage', 'race', 'form', 'trial',
    'complete', 'completed', 'reach', 'unlock', 'gain', 'find', 'prove', 'achieve', 'become',
]);

export function tokenizeAmbitionText(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(w => w.length >= 3 && !AMBITION_STOP_WORDS.has(w));
}

export function normalizeAmbitionHook(raw, index = 0, now = Date.now()) {
    if (typeof raw === 'string') {
        const summary = raw.trim().slice(0, 240);
        if (!summary) return null;
        return {
            id: `hook-${now.toString(36)}-${index}`,
            summary,
            status: 'active',
            plantedAt: now,
            updatedAt: now,
            closedReason: '',
        };
    }
    if (!raw || typeof raw !== 'object') return null;
    const summary = String(raw.summary || raw.text || '').trim().slice(0, 240);
    if (!summary) return null;
    const status = ['active', 'resolved', 'closed'].includes(raw.status) ? raw.status : 'active';
    return {
        id: String(raw.id || `hook-${now.toString(36)}-${index}`).trim().slice(0, 60),
        summary,
        status,
        plantedAt: Number(raw.plantedAt || now),
        updatedAt: Number(raw.updatedAt || now),
        closedReason: String(raw.closedReason || '').trim().slice(0, 200),
    };
}

export function normalizeAmbitionHookList(rawHooks, maxTotal = CLASS_AMBITION_MAX_HOOKS_PER_STEP * 3) {
    if (!Array.isArray(rawHooks)) return [];
    const out = [];
    const seen = new Set();
    for (let i = 0; i < rawHooks.length; i++) {
        const h = normalizeAmbitionHook(rawHooks[i], i);
        if (!h || seen.has(h.id)) continue;
        seen.add(h.id);
        out.push(h);
    }
    if (out.length <= maxTotal) return out;
    const active = out.filter(h => h.status === 'active');
    const inactive = out.filter(h => h.status !== 'active').slice(-(Math.max(0, maxTotal - active.length)));
    return [...active, ...inactive].slice(-maxTotal);
}

function hooksOverlap(aSummary, bSummary) {
    const a = String(aSummary || '').toLowerCase().trim();
    const b = String(bSummary || '').toLowerCase().trim();
    if (!a || !b) return false;
    if (a === b) return true;
    const shorter = a.length <= b.length ? a : b;
    const longer = a.length <= b.length ? b : a;
    if (shorter.length >= 12 && longer.includes(shorter)) return true;
    const ta = new Set(tokenizeAmbitionText(a));
    const tb = new Set(tokenizeAmbitionText(b));
    if (!ta.size || !tb.size) return false;
    let hits = 0;
    for (const t of ta) if (tb.has(t)) hits++;
    const ratio = hits / Math.min(ta.size, tb.size);
    return hits >= 2 && ratio >= 0.65;
}

function scoreStepMatch(query, step) {
    const q = String(query || '').toLowerCase().trim();
    if (!q) return 0;
    const candidates = [
        String(step.label || '').toLowerCase().trim(),
        String(step.completedNote || '').toLowerCase().trim(),
        ...(Array.isArray(step.hooks) ? step.hooks.filter(h => h.status === 'active').map(h => String(h.summary || '').toLowerCase().trim()) : []),
    ].filter(Boolean);

    let best = 0;
    const qToks = tokenizeAmbitionText(q);
    for (const c of candidates) {
        if (c === q) return 1000;
        if (q.length >= 6 && (c.includes(q) || q.includes(c))) {
            best = Math.max(best, 500);
            continue;
        }
        if (!qToks.length) continue;
        const cSet = new Set(tokenizeAmbitionText(c));
        if (!cSet.size) continue;
        let hits = 0;
        for (const t of qToks) if (cSet.has(t)) hits++;
        if (hits > 0) {
            const ratio = hits / Math.min(qToks.length, cSet.size);
            best = Math.max(best, hits * 10 + Math.round(ratio * 10));
        }
    }
    return best;
}

export function resolveStepActiveHooks(step, now = Date.now(), reason = 'Milestone completed') {
    if (!step || !Array.isArray(step.hooks)) return;
    for (const h of step.hooks) {
        if (h && h.status === 'active') {
            h.status = 'resolved';
            h.updatedAt = now;
            h.closedReason = reason;
        }
    }
}

export function recordAmbitionHookForField(prevState, summary, {
    targetField = 'ambition',
    className = '',
    stepId = '',
    now = Date.now(),
} = {}) {
    const state = deepClone(prevState);
    const ambition = state?.[targetField];
    const cleanSummary = String(summary || '').trim().slice(0, 240);
    if (!ambition || !cleanSummary) return { state, ok: false, reason: 'no_ambition' };

    if (className) {
        const wanted = slugifyRace(className);
        const activeTarget = slugifyRace(ambition.targetName || ambition.targetClassId || '');
        if (wanted && activeTarget && wanted !== activeTarget) {
            return { state, ok: false, mismatchedClass: true };
        }
    }

    ambition.steps = Array.isArray(ambition.steps) ? ambition.steps : [];
    ambition.hooks = normalizeAmbitionHookList(ambition.hooks, CLASS_AMBITION_MAX_GENERAL_HOOKS * 3);

    let targetStep = null;
    if (stepId) {
        const found = ambition.steps.find(s => String(s.id || '').toLowerCase() === String(stepId).toLowerCase());
        if (!found) return { state, ok: false, unmatched: true };
        if (found.done) return { state, ok: false, alreadyDone: true };
        if (found.type === 'mechanical') return { state, ok: false, mechanicalStep: true };
        targetStep = found;
    } else {
        const unmetNarrative = ambition.steps.filter(s => !s.done && s.type !== 'mechanical');
        let best = null;
        let bestScore = 0;
        for (const s of unmetNarrative) {
            const sc = scoreStepMatch(cleanSummary, s);
            if (sc > bestScore) { bestScore = sc; best = s; }
        }
        if (bestScore > 0) targetStep = best;
        else if (unmetNarrative.length === 1) targetStep = unmetNarrative[0];
    }

    const maxActive = targetStep ? CLASS_AMBITION_MAX_HOOKS_PER_STEP : CLASS_AMBITION_MAX_GENERAL_HOOKS;
    const maxTotal = maxActive * 3;
    const list = targetStep
        ? (targetStep.hooks = normalizeAmbitionHookList(targetStep.hooks, maxTotal))
        : ambition.hooks;

    const existing = list.find(h => h.status === 'active' && hooksOverlap(h.summary, cleanSummary));
    if (existing) {
        existing.summary = cleanSummary;
        existing.updatedAt = now;
        return { state, ok: true, deduplicated: true, hook: existing, stepId: targetStep?.id || '' };
    }

    const activeHooks = list.filter(h => h.status === 'active');
    while (activeHooks.length >= maxActive) {
        const oldest = activeHooks.shift();
        if (oldest) {
            oldest.status = 'closed';
            oldest.updatedAt = now;
            oldest.closedReason = 'Superseded by newer lead';
        }
    }

    const created = normalizeAmbitionHook({ summary: cleanSummary, status: 'active', plantedAt: now, updatedAt: now }, list.length, now);
    list.push(created);
    if (targetStep) targetStep.hooks = normalizeAmbitionHookList(list, maxTotal);
    else ambition.hooks = normalizeAmbitionHookList(list, maxTotal);

    return { state, ok: true, deduplicated: false, hook: created, stepId: targetStep?.id || '' };
}

export function closeAmbitionHookForField(prevState, queryOrId, {
    targetField = 'ambition',
    className = '',
    stepId = '',
    reason = 'Closed',
    now = Date.now(),
} = {}) {
    const state = deepClone(prevState);
    const ambition = state?.[targetField];
    if (!ambition) return { state, ok: false };

    if (className) {
        const wanted = slugifyRace(className);
        const activeTarget = slugifyRace(ambition.targetName || ambition.targetClassId || '');
        if (wanted && activeTarget && wanted !== activeTarget) {
            return { state, ok: false, mismatchedClass: true };
        }
    }

    const q = String(queryOrId || '').trim();
    const pools = [];
    if (stepId) {
        const st = (ambition.steps || []).find(s => String(s.id || '').toLowerCase() === String(stepId).toLowerCase());
        if (st && Array.isArray(st.hooks)) pools.push(st.hooks);
    } else {
        for (const st of ambition.steps || []) {
            if (Array.isArray(st.hooks)) pools.push(st.hooks);
        }
        if (Array.isArray(ambition.hooks)) pools.push(ambition.hooks);
    }

    for (const pool of pools) {
        const active = pool.filter(h => h && h.status === 'active');
        let hit = active.find(h => h.id === q);
        if (!hit && q) hit = active.find(h => hooksOverlap(h.summary, q) || h.summary.toLowerCase().includes(q.toLowerCase()));
        if (!hit && stepId && active.length === 1) hit = active[0];
        if (hit) {
            hit.status = 'closed';
            hit.updatedAt = now;
            hit.closedReason = String(reason || 'Closed').trim().slice(0, 200);
            return { state, ok: true, hook: hit };
        }
    }
    return { state, ok: false };
}

export function removeAmbitionHookForField(prevState, hookId, stepId = '', { targetField = 'ambition' } = {}) {
    const state = deepClone(prevState);
    const ambition = state?.[targetField];
    if (!ambition || !hookId) return { state, ok: false };
    let removed = false;
    if (stepId) {
        const st = (ambition.steps || []).find(s => s.id === stepId);
        if (st && Array.isArray(st.hooks)) {
            const before = st.hooks.length;
            st.hooks = st.hooks.filter(h => h.id !== hookId);
            removed = st.hooks.length < before;
        }
    } else {
        for (const st of ambition.steps || []) {
            if (Array.isArray(st.hooks)) {
                const before = st.hooks.length;
                st.hooks = st.hooks.filter(h => h.id !== hookId);
                if (st.hooks.length < before) removed = true;
            }
        }
        if (Array.isArray(ambition.hooks)) {
            const before = ambition.hooks.length;
            ambition.hooks = ambition.hooks.filter(h => h.id !== hookId);
            if (ambition.hooks.length < before) removed = true;
        }
    }
    return { state, ok: removed };
}

export function advanceAmbitionStepForField(prevState, milestoneText, {
    targetField = 'ambition',
    className = '',
    stepId = '',
    now = Date.now(),
} = {}) {
    const state = deepClone(prevState);
    const ambition = state?.[targetField];
    if (!ambition || !Array.isArray(ambition.steps) || !ambition.steps.length) {
        return { state, ok: false, unmatched: true };
    }

    if (className) {
        const wanted = slugifyRace(className);
        const activeTarget = slugifyRace(ambition.targetName || ambition.targetClassId || '');
        if (wanted && activeTarget && wanted !== activeTarget) {
            return { state, ok: false, mismatchedClass: true };
        }
    }

    let chosen = null;
    if (stepId) {
        const exact = ambition.steps.find(s => String(s.id || '').toLowerCase() === String(stepId).toLowerCase());
        if (!exact) return { state, ok: false, unmatched: true };
        if (exact.done) return { state, ok: false, alreadyDone: true };
        if (exact.type === 'mechanical') return { state, ok: false, mechanicalStep: true };
        chosen = exact;
    } else {
        const doneSteps = ambition.steps.filter(s => s.done);
        const unmetNarrative = ambition.steps.filter(s => !s.done && s.type !== 'mechanical');
        let bestDoneScore = 0;
        for (const s of doneSteps) bestDoneScore = Math.max(bestDoneScore, scoreStepMatch(milestoneText, s));
        let bestUnmet = null;
        let bestUnmetScore = 0;
        for (const s of unmetNarrative) {
            const sc = scoreStepMatch(milestoneText, s);
            if (sc > bestUnmetScore) { bestUnmetScore = sc; bestUnmet = s; }
        }
        if (bestDoneScore > 0 && bestDoneScore >= bestUnmetScore) {
            return { state, ok: false, alreadyDone: true };
        }
        if (bestUnmetScore > 0) {
            chosen = bestUnmet;
        } else if (unmetNarrative.length === 1 && bestDoneScore === 0) {
            chosen = unmetNarrative[0];
        } else {
            return { state, ok: false, unmatched: true };
        }
    }

    chosen.done = true;
    chosen.completedNote = String(milestoneText || '').trim().slice(0, 240);
    resolveStepActiveHooks(chosen, now, 'Milestone completed');
    if (ambition.steps.every(s => s.done)) {
        ambition.status = 'ready';
    }
    return { state, ok: true, step: chosen };
}

// ── Race & Form Lifecycle ───────────────────────────────────────────────────

export function setCharacterRace(prevState, raceName, { kind = 'base', codexRaces = {} } = {}) {
    const state = ensureLineageFields(deepClone(prevState));
    const name = String(raceName || '').trim();
    if (!name) return { state, toasts: [] };
    const raceId = slugifyRace(name);
    const prev = state.raceHistory[raceId];
    state.raceId = raceId;
    state.raceName = name;
    state.bloodlineAwakened = Boolean(prev?.awakened);
    state.raceHistory[raceId] = {
        ...(prev || { raceId, name, kind: RACE_KINDS.includes(kind) ? kind : 'base', awakened: false, reclaimLocked: false, reclaimSealedBy: '', reclaimReason: '', reclaimUnlocked: false }),
        name,
        lastActiveAt: Date.now(),
    };

    const card = codexRaces?.[raceId];
    if (Array.isArray(card?.evolutionSeeds)) {
        for (const seed of card.evolutionSeeds) {
            if (!seed?.name) continue;
            const sid = slugifyRace(seed.name);
            if (sid === raceId || state.raceRoster.evolutions.some(e => e.raceId === sid)) continue;
            state.raceRoster.evolutions.push({
                id: `evo_${sid}`,
                raceId: sid,
                name: seed.name,
                condition: seed.condition || '',
                brief: seed.brief || '',
                parents: [name],
                status: 'available',
                gmReady: false,
                reason: '',
                fromRaceId: raceId,
                addedAt: Date.now(),
            });
        }
    }
    return { state, toasts: [{ level: 'info', text: `Race set: ${name}` }] };
}

export function awakenCharacterBloodline(prevState, { raceName = '', reason = '' } = {}) {
    const state = ensureLineageFields(deepClone(prevState));
    if (!state.raceId && raceName) {
        state.raceId = slugifyRace(raceName);
        state.raceName = raceName;
    }
    if (!state.raceId) return { state, toasts: [] };
    state.bloodlineAwakened = true;
    state.raceHistory[state.raceId] = {
        ...(state.raceHistory[state.raceId] || { raceId: state.raceId, name: state.raceName, kind: 'base' }),
        awakened: true,
        lastActiveAt: Date.now(),
    };
    evaluateLineageAmbitionStatus(state);
    return {
        state,
        toasts: [{ level: 'success', text: `Bloodline Awakened: ${state.raceName}${reason ? ` — ${reason}` : ''}` }],
    };
}

export function evolveCharacterRace(prevState, { newRace, reason = '', codexRaces = {} } = {}) {
    const state = ensureLineageFields(deepClone(prevState));
    const targetName = String(newRace || '').trim();
    if (!targetName) return { state, toasts: [] };
    const oldId = state.raceId;
    const oldName = state.raceName || 'Origin';
    const newId = slugifyRace(targetName);

    if (oldId) {
        state.raceHistory[oldId] = {
            ...(state.raceHistory[oldId] || { raceId: oldId, name: oldName, kind: 'base' }),
            awakened: state.bloodlineAwakened,
            lastActiveAt: Date.now(),
        };
    }

    state.raceId = newId;
    state.raceName = targetName;
    state.bloodlineAwakened = Boolean(state.raceHistory[newId]?.awakened);
    state.forcedRaceArc = null;
    state.raceHistory[newId] = {
        ...(state.raceHistory[newId] || { raceId: newId, name: targetName, kind: 'evolution', awakened: false, reclaimLocked: false, reclaimSealedBy: '', reclaimReason: '', reclaimUnlocked: false }),
        name: targetName,
        kind: 'evolution',
        lastActiveAt: Date.now(),
    };

    state.raceRoster.evolutions = state.raceRoster.evolutions.filter(e => e.fromRaceId !== oldId && e.raceId !== newId);
    const card = codexRaces?.[newId];
    if (Array.isArray(card?.evolutionSeeds)) {
        for (const seed of card.evolutionSeeds) {
            if (!seed?.name) continue;
            const sid = slugifyRace(seed.name);
            if (sid === newId || state.raceRoster.evolutions.some(e => e.raceId === sid)) continue;
            state.raceRoster.evolutions.push({
                id: `evo_${sid}`,
                raceId: sid,
                name: seed.name,
                condition: seed.condition || '',
                brief: seed.brief || '',
                parents: [targetName],
                status: 'available',
                gmReady: false,
                reason: '',
                fromRaceId: newId,
                addedAt: Date.now(),
            });
        }
    }

    if (state.raceAmbition && slugifyRace(state.raceAmbition.targetName) === newId) {
        state.raceAmbition = null;
    }

    return {
        state,
        toasts: [{ level: 'success', text: `Racial Evolution: ${oldName} → ${targetName}${reason ? ` (${reason})` : ''}` }],
    };
}

export function applyForcedRaceChange(prevState, { newRace, cause = '' } = {}) {
    const state = ensureLineageFields(deepClone(prevState));
    const targetName = String(newRace || '').trim();
    if (!targetName) return { state, toasts: [] };
    const oldId = state.raceId;
    const oldName = state.raceName || 'Original Form';
    const newId = slugifyRace(targetName);

    if (oldId && oldId !== newId) {
        state.raceHistory[oldId] = {
            ...(state.raceHistory[oldId] || { raceId: oldId, name: oldName, kind: 'base' }),
            awakened: state.bloodlineAwakened,
            reclaimLocked: true,
            reclaimSealedBy: newId,
            reclaimReason: String(cause || 'Forced species transformation').slice(0, 200),
            reclaimUnlocked: false,
            lastActiveAt: Date.now(),
        };
    }

    state.raceId = newId;
    state.raceName = targetName;
    state.bloodlineAwakened = false;
    state.forcedRaceArc = {
        raceId: newId,
        raceName: targetName,
        priorRaceId: oldId,
        priorRaceName: oldName,
        cause: String(cause || 'Forced species transformation').slice(0, 240),
        startedAt: Date.now(),
    };
    state.raceHistory[newId] = {
        ...(state.raceHistory[newId] || { raceId: newId, name: targetName, kind: 'forced', awakened: false }),
        name: targetName,
        kind: 'forced',
        reclaimLocked: false,
        lastActiveAt: Date.now(),
    };

    return {
        state,
        toasts: [{ level: 'warning', text: `Forced Race Change: ${oldName} → ${targetName}!` }],
    };
}

export function unlockReclaimRace(prevState, raceName) {
    const state = ensureLineageFields(deepClone(prevState));
    const rid = slugifyRace(raceName);
    if (state.raceHistory[rid]) {
        state.raceHistory[rid].reclaimLocked = false;
        state.raceHistory[rid].reclaimUnlocked = true;
    }
    return { state, toasts: [] };
}

export function reclaimCharacterRace(prevState, raceName, { reason = '' } = {}) {
    const state = ensureLineageFields(deepClone(prevState));
    const rid = slugifyRace(raceName);
    const hist = state.raceHistory[rid];
    const targetName = hist?.name || String(raceName || '').trim();
    if (!targetName) return { state, toasts: [] };

    if (hist) {
        hist.reclaimLocked = false;
        hist.reclaimUnlocked = true;
        hist.lastActiveAt = Date.now();
    }
    state.raceId = rid;
    state.raceName = targetName;
    state.bloodlineAwakened = Boolean(hist?.awakened);
    state.forcedRaceArc = null;
    if (state.raceAmbition && slugifyRace(state.raceAmbition.targetName) === rid) {
        state.raceAmbition = null;
    }
    return {
        state,
        toasts: [{ level: 'success', text: `Race Reclaimed: ${targetName}${reason ? ` — ${reason}` : ''}` }],
    };
}

export function upsertEvolutionOption(prevState, option = {}, { allowLewdClasses = false } = {}) {
    const state = ensureLineageFields(deepClone(prevState));
    const name = String(option.name || '').trim();
    if (!name || (!allowLewdClasses && LEWD_DISCOVERY_RE.test(name))) return { state, added: false };
    const raceId = slugifyRace(name);
    const existing = state.raceRoster.evolutions.find(e => e.raceId === raceId);
    if (existing) {
        if (option.condition) existing.condition = String(option.condition).slice(0, 240);
        if (option.status) existing.status = option.status;
        if (option.gmReady !== undefined) existing.gmReady = Boolean(option.gmReady);
        if (option.reason !== undefined) existing.reason = String(option.reason).slice(0, 240);
        return { state, added: false };
    }
    state.raceRoster.evolutions.push({
        id: `evo_${raceId}`,
        raceId,
        name,
        condition: String(option.condition || '').slice(0, 240),
        brief: String(option.brief || '').slice(0, 240),
        parents: Array.isArray(option.parents) ? option.parents.map(String) : (state.raceName ? [state.raceName] : []),
        status: option.status || 'available',
        gmReady: Boolean(option.gmReady),
        reason: String(option.reason || '').slice(0, 240),
        fromRaceId: state.raceId,
        addedAt: Date.now(),
    });
    return { state, added: true };
}

export function upsertTransformationOption(prevState, option = {}, { allowLewdClasses = false } = {}) {
    const state = ensureLineageFields(deepClone(prevState));
    const name = String(option.name || '').trim();
    if (!name || (!allowLewdClasses && LEWD_DISCOVERY_RE.test(name))) return { state, added: false };
    const formId = slugifyRace(name);
    const existing = state.raceRoster.transformations.find(t => t.formId === formId);
    if (existing) {
        if (option.condition) existing.condition = String(option.condition).slice(0, 240);
        if (option.status) existing.status = option.status;
        if (option.gmReady !== undefined) existing.gmReady = Boolean(option.gmReady);
        if (option.reason !== undefined) existing.reason = String(option.reason).slice(0, 240);
        if (option.replaceSkills !== undefined) existing.replaceSkills = Boolean(option.replaceSkills);
        return { state, added: false };
    }
    state.raceRoster.transformations.push({
        id: `form_${formId}`,
        formId,
        name,
        condition: String(option.condition || '').slice(0, 240),
        status: option.status || 'available',
        gmReady: Boolean(option.gmReady),
        reason: String(option.reason || '').slice(0, 240),
        replaceSkills: Boolean(option.replaceSkills),
        addedAt: Date.now(),
    });
    return { state, added: true };
}

export function setActiveTransformationForm(prevState, formName, { forms = {} } = {}) {
    const state = ensureLineageFields(deepClone(prevState));
    const name = String(formName || '').trim();
    if (!name) return { state, toasts: [] };
    const formId = slugifyRace(name);
    const resolved = forms?.[formId] || Object.values(forms || {}).find(f => String(f?.name || '').toLowerCase() === name.toLowerCase());
    state.activeFormId = resolved?.id || formId;
    state.activeFormName = resolved?.name || name;
    return {
        state,
        toasts: [{ level: 'info', text: `Transformation Active: ${state.activeFormName}` }],
    };
}

export function clearActiveTransformationForm(prevState) {
    const state = ensureLineageFields(deepClone(prevState));
    const prevName = state.activeFormName;
    state.activeFormId = '';
    state.activeFormName = '';
    return {
        state,
        toasts: prevName ? [{ level: 'info', text: `Transformation Ended: ${prevName}` }] : [],
    };
}

export function evaluateRaceTransitionEligibility(state, item = {}, { inCombat = false, sandboxBypass = false } = {}) {
    if (sandboxBypass) return { allowed: true, softWarning: '', reason: '', bypassActive: true };
    if (inCombat) return { allowed: false, reason: 'Cannot evolve race during active combat.' };
    if (item.status === 'lost') return { allowed: false, reason: 'This lineage option was lost.' };
    if (state?.forcedRaceArc && item.kind !== 'reclaim_race') {
        return { allowed: false, reason: `Blocked by Forced Race Arc (${state.forcedRaceArc.raceName}).` };
    }
    const isPinned = state?.raceAmbition && slugifyRace(state.raceAmbition.targetName) === slugifyRace(item.name);
    const ambitionReady = isPinned && state.raceAmbition.status === 'ready';
    if (item.status === 'ready' || item.gmReady || ambitionReady) {
        return { allowed: true, softWarning: '', reason: '' };
    }
    if (item.condition) {
        return { allowed: false, reason: isPinned ? 'Lineage Ambition milestones incomplete.' : `Condition not yet met: ${item.condition}` };
    }
    return { allowed: true, softWarning: '', reason: '' };
}

// ── Lineage Ambition APIs ───────────────────────────────────────────────────

export function setLineageAmbition(prevState, { targetName, kind = 'evolution', condition = '', steps = null } = {}) {
    const state = ensureLineageFields(deepClone(prevState));
    const name = String(targetName || '').trim();
    if (!name) return { state, toasts: [] };
    const defaultSteps = Array.isArray(steps) && steps.length
        ? steps.map((s, i) => ({
            id: String(s.id || `ls${i + 1}`),
            label: String(s.label || `Step ${i + 1}`).trim(),
            type: s.type === 'mechanical' ? 'mechanical' : 'narrative',
            rule: s.rule || null,
            done: Boolean(s.done),
            hooks: normalizeAmbitionHookList(s.hooks),
        }))
        : [
            { id: 'lm1', label: `Awaken your bloodline or reach Level ${CLASS_RACE_DEFAULT_AWAKEN_LEVEL}`, type: 'mechanical', rule: { kind: 'bloodline_awakened' }, done: Boolean(state.bloodlineAwakened), hooks: [] },
            { id: 'ln1', label: condition || `Fulfill the narrative catalyst for ${name}`, type: 'narrative', done: false, hooks: [] },
        ];
    state.raceAmbition = {
        targetName: name,
        targetClassId: slugifyRace(name),
        kind: ['evolution', 'transformation', 'reclaim_race', 'custom'].includes(kind) ? kind : 'evolution',
        steps: defaultSteps,
        hooks: [],
        status: defaultSteps.every(s => s.done) ? 'ready' : 'active',
    };
    return { state, toasts: [{ level: 'info', text: `Pinned Lineage Ambition: ${name}` }] };
}

export function clearLineageAmbition(prevState) {
    const state = ensureLineageFields(deepClone(prevState));
    state.raceAmbition = null;
    return { state, toasts: [] };
}

export function evaluateLineageAmbitionStatus(state, { level = 1 } = {}) {
    if (!state?.raceAmbition || !Array.isArray(state.raceAmbition.steps)) return state?.raceAmbition || null;
    const masteredCount = Object.values(state.history || {}).filter(h => h.mastered).length;
    for (const step of state.raceAmbition.steps) {
        if (step.type !== 'mechanical' || !step.rule) continue;
        const r = step.rule;
        if (r.kind === 'level') step.done = (Number(level) || 1) >= (Number(r.min) || 1);
        else if (r.kind === 'has_race') step.done = state.raceId === slugifyRace(r.raceId || '') || Boolean(state.raceHistory?.[slugifyRace(r.raceId || '')]);
        else if (r.kind === 'bloodline_awakened') step.done = Boolean(state.bloodlineAwakened) || (Number(level) || 1) >= CLASS_RACE_DEFAULT_AWAKEN_LEVEL;
        else if (r.kind === 'mastered_count') step.done = masteredCount >= (Number(r.min) || 1);
    }
    if (state.raceAmbition.steps.length && state.raceAmbition.steps.every(s => s.done)) {
        state.raceAmbition.status = 'ready';
    }
    return state.raceAmbition;
}

export function advanceLineageAmbitionStep(state, milestoneText, opts = {}) {
    return advanceAmbitionStepForField(state, milestoneText, { ...opts, targetField: 'raceAmbition' });
}
export function recordLineageHook(state, summary, opts = {}) {
    return recordAmbitionHookForField(state, summary, { ...opts, targetField: 'raceAmbition' });
}
export function closeLineageHook(state, queryOrId, opts = {}) {
    return closeAmbitionHookForField(state, queryOrId, { ...opts, targetField: 'raceAmbition' });
}
export function removeLineageHook(state, hookId, stepId = '') {
    return removeAmbitionHookForField(state, hookId, stepId, { targetField: 'raceAmbition' });
}

// ── Fallback Compilers & LLM Prompt Builders ────────────────────────────────

export function buildFallbackRaceCard(raceName = 'Human', schema = null, { allowLewdClasses = false } = {}) {
    const name = String(raceName || 'Human').trim();
    const id = slugifyRace(name);
    const skillPool = Array.isArray(schema?.skills) && schema.skills.length ? schema.skills : ['Perception', 'Athletics', 'Persuasion'];
    const sigSkill = skillPool[0] || 'Perception';
    return normalizeSkillRace({
        id,
        name,
        brief: `Canonical lineage traits and heritage abilities of the ${name} species.`,
        kind: 'base',
        lewdCompatible: allowLewdClasses && LEWD_DISCOVERY_RE.test(name),
        traits: {
            summary: `Distinctive physical heritage and instincts of ${name}.`,
            affinities: [],
            weaknesses: [],
        },
        innateSkills: [
            {
                id: `${id}_heritage`,
                name: `${name} Heritage`,
                type: 'trait',
                category: 'Passive',
                passive: true,
                description: `Innate physiological and cultural instincts shared by all ${name}.`,
                effect: `Passive: +1 to ${sigSkill} checks tied to ${name} senses or upbringing.`,
            },
            {
                id: `${id}_instinct`,
                name: `${name} Surge`,
                type: 'ability',
                category: 'Utility',
                passive: false,
                uses: 1,
                maxUses: 1,
                description: `Tap briefly into ancestral vitality or reflexes in a clutch moment.`,
                effect: `Bonus Action (1/encounter): Gain +2 to your next check or saving throw.`,
            },
        ],
        bonus: { type: 'skill', target: sigSkill, value: 1 },
        awakened: {
            minLevel: CLASS_RACE_DEFAULT_AWAKEN_LEVEL,
            awakeningTrigger: `Channel the latent strength of your ${name} bloodline in a moment of peril.`,
            skill: {
                id: `${id}_awakened`,
                name: `${name} Bloodline Awakening`,
                type: 'ability',
                category: 'Active',
                uses: 1,
                maxUses: 1,
                description: `Awakened ancestral power unique to seasoned ${name}.`,
                effect: `Action (1/encounter): Gain advantage on your next attack or save and deal +1d8 resonance impact.`,
            },
        },
        evolutionSeeds: [
            { name: `Elder ${name}`, condition: `Awaken your ${name} bloodline and undergo a defining lineage trial.`, brief: `Refined, ascendant evolution of ${name}.` },
        ],
        compiled: true,
        source: 'fallback',
    });
}

export function validateCompiledRaceCard(rawCard, { raceName = '', schema = null, allowLewdClasses = false } = {}) {
    const name = String(rawCard?.name || raceName || 'Human').trim();
    const fb = buildFallbackRaceCard(name, schema, { allowLewdClasses });
    if (!rawCard || typeof rawCard !== 'object') return { ok: false, errors: ['Race card must be JSON object'], raceCard: fb };
    const merged = normalizeSkillRace({
        ...fb,
        ...rawCard,
        name,
        lewdCompatible: allowLewdClasses ? Boolean(rawCard.lewdCompatible) : false,
        innateSkills: Array.isArray(rawCard.innateSkills) && rawCard.innateSkills.length ? rawCard.innateSkills : fb.innateSkills,
        awakened: rawCard.awakened?.skill ? rawCard.awakened : fb.awakened,
        compiled: true,
        source: rawCard.source || 'compiler',
    });
    return { ok: true, errors: [], raceCard: merged };
}

export function buildFallbackTransformationForm(formName = 'Aspect Form', { replaceSkills = false, allowLewdClasses = false } = {}) {
    const name = String(formName || 'Aspect Form').trim();
    const id = slugifyRace(name);
    return normalizeSkillForm({
        id,
        name,
        brief: replaceSkills ? `Full-shift transformation into ${name}, temporarily replacing normal abilities.` : `Additive aspect form channeling ${name} power alongside normal skills.`,
        replaceSkills: Boolean(replaceSkills),
        lewdCompatible: allowLewdClasses && LEWD_DISCOVERY_RE.test(name),
        compiled: true,
        source: 'fallback',
        skills: [
            {
                id: `${id}_strike`,
                name: `${name} Strike`,
                category: 'Active',
                description: `Signature attack channeled through ${name}.`,
                effect: `Action: Deal 1d10+3 form-empowered damage.`,
                sourceFormId: id,
            },
        ],
    });
}

export function validateCompiledFormCard(rawForm, { formName = '', allowLewdClasses = false } = {}) {
    const name = String(rawForm?.name || formName || 'Aspect Form').trim();
    const fb = buildFallbackTransformationForm(name, { replaceSkills: Boolean(rawForm?.replaceSkills), allowLewdClasses });
    if (!rawForm || typeof rawForm !== 'object') return { ok: false, errors: ['Form must be JSON object'], form: fb };
    const form = normalizeSkillForm({
        ...fb,
        ...rawForm,
        name,
        lewdCompatible: allowLewdClasses ? Boolean(rawForm.lewdCompatible) : false,
        skills: Array.isArray(rawForm.skills) && rawForm.skills.length ? rawForm.skills : fb.skills,
        compiled: true,
        source: rawForm.source || 'compiler',
    });
    return { ok: true, errors: [], form };
}

export function buildFallbackRaceDiscoveries({ raceName = '', lorebookEntries = [], allowLewdClasses = false } = {}) {
    const evolutions = [];
    const transformations = [];
    const base = String(raceName || 'Lineage').trim();
    for (const e of lorebookEntries || []) {
        const text = `${e.title || ''} ${e.content || ''}`;
        if (!allowLewdClasses && LEWD_DISCOVERY_RE.test(text)) continue;
        if (/\b(aspect|form|shift|avatar|beastform|trance|wrath)\b/i.test(e.title || '')) {
            transformations.push({ name: e.title, condition: `Unlock the rite of ${e.title}.`, replaceSkills: false });
        }
    }
    if (!evolutions.length && base) {
        evolutions.push({ name: `High ${base}`, condition: `Awaken your ${base} bloodline and complete a lineage trial.` });
    }
    if (!transformations.length) {
        transformations.push({ name: `${base} Aspect`, condition: `Channel ${base} resonance at peak focus.`, replaceSkills: false });
    }
    return { evolutions: evolutions.slice(0, 3), transformations: transformations.slice(0, 3) };
}

export function buildRaceCardCompilerMessages({ raceName, schema, lorebookText = '', allowLewdClasses = false }) {
    const skills = (schema?.skills || []).join(', ');
    const saves = (schema?.saves || []).map(s => typeof s === 'string' ? s : s.id).join(', ');
    return [
        {
            role: 'system',
            content: [
                'You are the GameFramework Race Card Compiler. Return ONLY a valid JSON Race Card.',
                `Available Skills: ${skills} | Saves: ${saves}`,
                allowLewdClasses ? 'Adult/lewd lineage themes are permitted if fitting.' : 'STRICT: No NSFW/lewd traits or skills.',
                'JSON shape: { "name": "...", "brief": "...", "kind": "base|evolution|forced|hybrid", "traits": { "summary": "...", "affinities": ["..."], "weaknesses": ["..."] }, "innateSkills": [{ "name": "...", "type": "trait|ability", "category": "Passive|Active|Utility", "passive": true, "description": "...", "effect": "..." }], "bonus": { "type": "skill|save", "target": "...", "value": 1 }, "awakened": { "minLevel": 5, "awakeningTrigger": "...", "skill": { "name": "...", "category": "Active", "description": "...", "effect": "...", "uses": 1, "maxUses": 1 } }, "evolutionSeeds": [{ "name": "...", "condition": "...", "brief": "..." }] }',
            ].join('\n'),
        },
        {
            role: 'user',
            content: `Compile canonical Race Card for: ${raceName}${lorebookText ? `\n\nRelevant Lore:\n${lorebookText.slice(0, 3000)}` : ''}`,
        },
    ];
}

export function buildFormCompilerMessages({ formName, replaceSkills = false, lorebookText = '', allowLewdClasses = false }) {
    return [
        {
            role: 'system',
            content: [
                'You are the GameFramework Transformation Form Compiler. Return ONLY a valid JSON Form Card.',
                allowLewdClasses ? 'Adult/lewd forms are permitted if fitting.' : 'STRICT: No NSFW/lewd forms.',
                'JSON shape: { "name": "...", "brief": "...", "condition": "...", "replaceSkills": false, "statNotes": "...", "ac": 14, "attackBonus": 5, "damage": "1d10+3", "skills": [{ "name": "...", "category": "Active|Passive|Utility", "description": "...", "effect": "..." }] }',
            ].join('\n'),
        },
        {
            role: 'user',
            content: `Compile Transformation Form: ${formName} (preferred mode: ${replaceSkills ? 'Full-Shift replaceSkills=true' : 'Additive Aspect replaceSkills=false'})${lorebookText ? `\n\nRelevant Lore:\n${lorebookText.slice(0, 2500)}` : ''}`,
        },
    ];
}

export function buildRaceDiscoveryMessages({ raceName = '', lorebookText = '', recentText = '', allowLewdClasses = false }) {
    return [
        {
            role: 'system',
            content: [
                'You are the GameFramework Lineage Discovery Architect. Propose lore-grounded racial evolutions and transformation forms.',
                allowLewdClasses ? 'Adult/lewd themes allowed if fitting.' : 'STRICT: No NSFW/lewd proposals.',
                'Return ONLY valid JSON: { "evolutions": [{ "name": "...", "condition": "...", "brief": "..." }], "transformations": [{ "name": "...", "condition": "...", "replaceSkills": false }] }',
            ].join('\n'),
        },
        {
            role: 'user',
            content: [
                `Current Race: ${raceName || 'Unknown'}`,
                recentText ? `Recent Story:\n${recentText.slice(0, 1500)}` : '',
                lorebookText ? `Lorebook:\n${lorebookText.slice(0, 3000)}` : '',
            ].filter(Boolean).join('\n\n'),
        },
    ];
}
