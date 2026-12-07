/**
 * Unified Custom & Dynamic Plot-Spawned Trackers (Permanent & Temporary).
 * - Supports structured Multi-Field cards (meter, number, text, checklist, list) + single-text note mode
 * - Supports Clerk-spawned dynamic trackers under configurable maxTemporary & maxPermanent caps
 * - Supports Promote (Temp <-> Perm), Lock (prevents Clerk retirement/deletion), Archive/Restore, and Prompt Toggle
 * - Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone, clampNumber } from '../core/store/json-patch.js';

export const TRACKER_FIELD_TYPES = ['meter', 'number', 'text', 'checklist', 'list'];

export const TRACKER_TEMPLATES = {
    heist_alert: {
        id: 'heist_alert',
        name: 'Heist Alert',
        scope: 'temporary',
        kind: 'fields',
        goal: 'Escape with the vault prize before lockdown',
        expiryCondition: 'Heist concludes or alarm resets',
        fields: [
            { id: 'alert', label: 'Alarm Level', type: 'meter', min: 0, max: 100, defaultValue: 0 },
            { id: 'guards', label: 'Alerted Patrols', type: 'number', defaultValue: 0 },
            { id: 'phase', label: 'Current Phase', type: 'text', defaultValue: 'Infiltration' },
            { id: 'objectives', label: 'Objectives', type: 'checklist', defaultValue: [{ label: 'Bypass outer gate', done: false }, { label: 'Crack vault', done: false }] },
        ],
    },
    curse_corruption: {
        id: 'curse_corruption',
        name: 'Curse / Corruption',
        scope: 'permanent',
        kind: 'fields',
        goal: 'Purge or master the creeping affliction',
        expiryCondition: '',
        fields: [
            { id: 'stage', label: 'Corruption', type: 'meter', min: 0, max: 100, defaultValue: 10 },
            { id: 'symptoms', label: 'Active Symptoms', type: 'list', defaultValue: [] },
            { id: 'trigger', label: 'Trigger / Seal', type: 'text', defaultValue: 'Dormant' },
        ],
    },
    base_ship: {
        id: 'base_ship',
        name: 'Base / Ship Status',
        scope: 'permanent',
        kind: 'fields',
        goal: 'Maintain and upgrade headquarters or vessel',
        expiryCondition: '',
        fields: [
            { id: 'integrity', label: 'Integrity', type: 'meter', min: 0, max: 100, defaultValue: 100 },
            { id: 'supplies', label: 'Supplies (Days)', type: 'number', defaultValue: 10 },
            { id: 'upgrades', label: 'Installed Upgrades', type: 'list', defaultValue: [] },
            { id: 'morale', label: 'Crew Morale', type: 'text', defaultValue: 'Steady' },
        ],
    },
    investigation: {
        id: 'investigation',
        name: 'Investigation Case',
        scope: 'temporary',
        kind: 'fields',
        goal: 'Uncover the culprit and motive',
        expiryCondition: 'Case solved or trail goes cold',
        fields: [
            { id: 'progress', label: 'Case Progress', type: 'meter', min: 0, max: 100, defaultValue: 0 },
            { id: 'suspects', label: 'Suspects', type: 'list', defaultValue: [] },
            { id: 'leads', label: 'Leads', type: 'checklist', defaultValue: [{ label: 'Inspect crime scene', done: false }] },
        ],
    },
    countdown_clock: {
        id: 'countdown_clock',
        name: 'Doom / Ritual Clock',
        scope: 'temporary',
        kind: 'fields',
        goal: 'Stop the looming deadline before segments fill',
        expiryCondition: 'Clock completes or threat is neutralized',
        fields: [
            { id: 'segments', label: 'Clock Segments', type: 'meter', min: 0, max: 8, defaultValue: 0 },
            { id: 'status', label: 'Omen / Escalation', type: 'text', defaultValue: 'Quiet' },
        ],
    },
};

export function slugifyTracker(name) {
    return String(name || 'tracker')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || 'tracker';
}

export function normalizeTrackerField(raw = {}, idx = 0) {
    const label = String(raw.label || raw.name || raw.id || `Field ${idx + 1}`).trim().slice(0, 60);
    const id = String(raw.id || slugifyTracker(label));
    const type = TRACKER_FIELD_TYPES.includes(raw.type) ? raw.type : 'text';
    const field = { id, label, type };
    if (type === 'meter') {
        field.min = Number.isFinite(Number(raw.min)) ? Number(raw.min) : 0;
        field.max = Number.isFinite(Number(raw.max)) ? Number(raw.max) : 100;
        if (field.max <= field.min) field.max = field.min + 100;
    }
    if (raw.defaultValue !== undefined) field.defaultValue = deepClone(raw.defaultValue);
    return field;
}

export function normalizeTrackerSchema(raw = {}, { defaultOrigin = 'manual' } = {}) {
    const name = String(raw.name || raw.title || 'Custom Tracker').trim().slice(0, 80);
    const id = String(raw.id || slugifyTracker(name));
    const kind = raw.kind === 'text' ? 'text' : 'fields';
    const scope = raw.scope === 'temporary' ? 'temporary' : 'permanent';
    const origin = raw.origin === 'dynamic' ? 'dynamic' : defaultOrigin;
    const status = raw.status === 'archived' ? 'archived' : 'active';
    const fields = kind === 'fields'
        ? (Array.isArray(raw.fields) ? raw.fields.slice(0, 5).map((f, i) => normalizeTrackerField(f, i)) : [])
        : [];
    return {
        id,
        name,
        scope,
        origin,
        status,
        locked: Boolean(raw.locked),
        injectToPrompt: raw.injectToPrompt !== false,
        goal: String(raw.goal || '').trim().slice(0, 200),
        expiryCondition: String(raw.expiryCondition || '').trim().slice(0, 200),
        retiredReason: String(raw.retiredReason || '').trim().slice(0, 200),
        cadence: raw.cadence || 'every',
        kind,
        fields,
    };
}

/**
 * Resolves all effective trackers (manual schemas from config + dynamic trackers from state)
 * merged with any per-tracker runtime meta overrides (scope, status, locked, injectToPrompt).
 */
export function resolveAllTrackers(state = {}, config = {}) {
    const manualRaw = Array.isArray(config?.customTrackers?.schemas) ? config.customTrackers.schemas : [];
    const dynMap = state?.dynamicTrackers || {};
    const metaMap = state?.meta || {};
    const byId = new Map();

    for (const m of manualRaw) {
        if (!m?.name && !m?.id) continue;
        const norm = normalizeTrackerSchema(m, { defaultOrigin: 'manual' });
        const ov = metaMap[norm.id] || {};
        byId.set(norm.id, { ...norm, ...ov, id: norm.id });
    }
    for (const d of Object.values(dynMap)) {
        if (!d?.name && !d?.id) continue;
        const norm = normalizeTrackerSchema(d, { defaultOrigin: 'dynamic' });
        const ov = metaMap[norm.id] || {};
        byId.set(norm.id, { ...norm, ...ov, id: norm.id });
    }
    return [...byId.values()];
}

function coerceFieldValue(field, rawVal) {
    if (field.type === 'meter') {
        return clampNumber(rawVal, field.min ?? 0, field.max ?? 100);
    }
    if (field.type === 'number') {
        const n = Number(rawVal);
        return Number.isFinite(n) ? n : 0;
    }
    if (field.type === 'checklist') {
        if (!Array.isArray(rawVal)) return [];
        return rawVal.map(item => {
            if (typeof item === 'string') return { label: item.trim(), done: false };
            return { label: String(item?.label || item?.text || '').trim(), done: Boolean(item?.done) };
        }).filter(x => x.label);
    }
    if (field.type === 'list') {
        return Array.isArray(rawVal) ? rawVal.map(String).filter(Boolean) : [String(rawVal)].filter(Boolean);
    }
    return String(rawVal ?? '');
}

export const customTrackersModule = {
    id: 'customTrackers',
    label: 'Custom & Dynamic Trackers',

    empty() {
        return {
            values: {}, // trackerId -> string | Record<fieldId, any>
            dynamicTrackers: {}, // trackerId -> normalized TrackerSchema
            meta: {}, // trackerId -> { scope?, status?, locked?, injectToPrompt?, retiredReason? }
            lastUpdatedSeq: {},
        };
    },

    apply(prevState, delta, ctx = {}) {
        const state = deepClone(prevState || this.empty());
        state.values = state.values || {};
        state.dynamicTrackers = state.dynamicTrackers || {};
        state.meta = state.meta || {};
        state.lastUpdatedSeq = state.lastUpdatedSeq || {};

        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        const cfg = ctx.config || {};
        const ctCfg = cfg.customTrackers || {};
        const seq = ctx.seq || 0;
        const isUser = ctx.source === 'user';
        const maxTemp = Math.max(1, Number(ctCfg.maxTemporary ?? 4));
        const maxPerm = Math.max(1, Number(ctCfg.maxPermanent ?? 4));

        // 1. Spawn dynamic trackers (from Clerk or user)
        if (Array.isArray(delta.spawnTrackers)) {
            for (const raw of delta.spawnTrackers) {
                if (!raw?.name) continue;
                if (!isUser && !ctCfg.dynamicEnabled) {
                    notes.push(`Skipped dynamic spawn "${raw.name}" (dynamic trackers disabled)`);
                    continue;
                }
                const norm = normalizeTrackerSchema({ ...raw, origin: isUser ? (raw.origin || 'manual') : 'dynamic' }, { defaultOrigin: 'dynamic' });
                const existingAll = resolveAllTrackers(state, cfg);
                if (existingAll.some(t => t.id === norm.id && t.status === 'active')) {
                    notes.push(`Tracker "${norm.name}" already active`);
                    continue;
                }
                const activeDyn = existingAll.filter(t => t.origin === 'dynamic' && t.status === 'active');
                const curTemp = activeDyn.filter(t => t.scope === 'temporary').length;
                const curPerm = activeDyn.filter(t => t.scope === 'permanent').length;
                if (!isUser && norm.scope === 'temporary' && curTemp >= maxTemp) {
                    notes.push(`Skipped temporary tracker "${norm.name}" (cap ${maxTemp} reached)`);
                    continue;
                }
                if (!isUser && norm.scope === 'permanent' && curPerm >= maxPerm) {
                    notes.push(`Skipped permanent tracker "${norm.name}" (cap ${maxPerm} reached)`);
                    continue;
                }

                state.dynamicTrackers[norm.id] = norm;
                // Initialize values from raw.initialValues or field defaults
                if (norm.kind === 'text') {
                    state.values[norm.id] = String(raw.initialValue ?? raw.value ?? '').trim();
                } else {
                    const initVals = {};
                    const incomingVals = raw.initialValues || raw.values || {};
                    for (const f of norm.fields) {
                        if (incomingVals[f.id] !== undefined) {
                            initVals[f.id] = coerceFieldValue(f, incomingVals[f.id]);
                        } else if (f.defaultValue !== undefined) {
                            initVals[f.id] = coerceFieldValue(f, f.defaultValue);
                        }
                    }
                    state.values[norm.id] = initVals;
                }
                state.lastUpdatedSeq[norm.id] = seq;
                applied.push(`Spawned ${norm.scope} tracker: ${norm.name}`);
            }
        }

        // 2. Upsert full tracker definition (user editor)
        if (delta.upsertTracker && delta.upsertTracker.name) {
            const norm = normalizeTrackerSchema(delta.upsertTracker, { defaultOrigin: delta.upsertTracker.origin || 'dynamic' });
            state.dynamicTrackers[norm.id] = norm;
            state.meta[norm.id] = {
                ...(state.meta[norm.id] || {}),
                scope: norm.scope,
                status: norm.status,
                locked: norm.locked,
                injectToPrompt: norm.injectToPrompt,
            };
            applied.push(`Saved tracker: ${norm.name}`);
        }

        // 3. Retire / Archive trackers
        if (Array.isArray(delta.retireTrackers)) {
            const allMap = Object.fromEntries(resolveAllTrackers(state, cfg).map(t => [t.id, t]));
            for (const item of delta.retireTrackers) {
                const id = typeof item === 'string' ? item : item?.id;
                const reason = typeof item === 'object' ? String(item.reason || '') : '';
                const t = allMap[id];
                if (!t) continue;
                if (!isUser && t.locked) {
                    notes.push(`Refused to retire locked tracker "${t.name}"`);
                    continue;
                }
                state.meta[id] = { ...(state.meta[id] || {}), status: 'archived', retiredReason: reason };
                if (state.dynamicTrackers[id]) {
                    state.dynamicTrackers[id].status = 'archived';
                    state.dynamicTrackers[id].retiredReason = reason;
                }
                applied.push(`Archived tracker: ${t.name}`);
            }
        }

        // 4. Lifecycle toggles (Promote Temp<->Perm, Lock, Inject, Restore, Delete)
        if (delta.promoteTracker?.id) {
            const id = delta.promoteTracker.id;
            const nextScope = delta.promoteTracker.scope === 'temporary' ? 'temporary' : 'permanent';
            state.meta[id] = { ...(state.meta[id] || {}), scope: nextScope };
            if (state.dynamicTrackers[id]) state.dynamicTrackers[id].scope = nextScope;
            applied.push(`Set tracker ${id} -> ${nextScope}`);
        }
        if (delta.toggleLock) {
            const id = String(delta.toggleLock);
            const cur = resolveAllTrackers(state, cfg).find(t => t.id === id);
            if (cur) {
                const nextLocked = !cur.locked;
                state.meta[id] = { ...(state.meta[id] || {}), locked: nextLocked };
                if (state.dynamicTrackers[id]) state.dynamicTrackers[id].locked = nextLocked;
                applied.push(`${nextLocked ? 'Locked' : 'Unlocked'} tracker: ${cur.name}`);
            }
        }
        if (delta.toggleInject) {
            const id = String(delta.toggleInject);
            const cur = resolveAllTrackers(state, cfg).find(t => t.id === id);
            if (cur) {
                const nextInj = !cur.injectToPrompt;
                state.meta[id] = { ...(state.meta[id] || {}), injectToPrompt: nextInj };
                if (state.dynamicTrackers[id]) state.dynamicTrackers[id].injectToPrompt = nextInj;
                applied.push(`${nextInj ? 'Enabled' : 'Muted'} prompt injection: ${cur.name}`);
            }
        }
        if (delta.restoreTracker) {
            const id = String(delta.restoreTracker);
            state.meta[id] = { ...(state.meta[id] || {}), status: 'active', retiredReason: '' };
            if (state.dynamicTrackers[id]) {
                state.dynamicTrackers[id].status = 'active';
                state.dynamicTrackers[id].retiredReason = '';
            }
            applied.push(`Restored tracker: ${id}`);
        }
        if (delta.deleteTracker) {
            const id = String(delta.deleteTracker);
            delete state.dynamicTrackers[id];
            delete state.values[id];
            delete state.meta[id];
            applied.push(`Deleted tracker: ${id}`);
        }

        // 5. Value updates (delta.trackers or top-level trackerId keys for backwards compatibility)
        const valueUpdates = delta.trackers && typeof delta.trackers === 'object' ? delta.trackers : delta;
        const allTrackers = resolveAllTrackers(state, cfg);
        const schemaMap = Object.fromEntries(allTrackers.map(t => [t.id, t]));
        const reservedKeys = new Set(['spawnTrackers', 'retireTrackers', 'promoteTracker', 'toggleLock', 'toggleInject', 'restoreTracker', 'deleteTracker', 'upsertTracker', 'trackers']);

        for (const [tid, val] of Object.entries(valueUpdates)) {
            if (reservedKeys.has(tid)) continue;
            const schema = schemaMap[tid];
            if (!schema || schema.status === 'archived') continue;
            if (schema.kind === 'text') {
                if (typeof val === 'string') {
                    state.values[tid] = val.trim();
                    state.lastUpdatedSeq[tid] = seq;
                    applied.push(`${schema.name}`);
                }
            } else if (schema.kind === 'fields' && val && typeof val === 'object') {
                const cur = (state.values[tid] && typeof state.values[tid] === 'object')
                    ? { ...state.values[tid] }
                    : {};
                for (const f of schema.fields || []) {
                    if (val[f.id] === undefined) continue;
                    cur[f.id] = coerceFieldValue(f, val[f.id]);
                    applied.push(`${schema.name}.${f.label || f.id}`);
                }
                state.values[tid] = cur;
                state.lastUpdatedSeq[tid] = seq;
            }
        }

        return { state, applied, notes };
    },

    projectForPrompt(state, ctx = {}) {
        const all = resolveAllTrackers(state, ctx.config || {});
        const active = all.filter(s => s.status !== 'archived' && s.injectToPrompt !== false);
        if (!active.length) return null;

        const blocks = [];
        for (const s of active) {
            const v = state?.values?.[s.id];
            const tag = s.scope === 'temporary' ? '[TEMP]' : '[PERM]';
            if (s.kind === 'text') {
                if (v === undefined || v === '') continue;
                blocks.push(`${tag} [${s.name}]: ${v}`);
            } else {
                const obj = (v && typeof v === 'object') ? v : {};
                const parts = (s.fields || []).map(f => {
                    const fv = obj[f.id];
                    if (fv === undefined || fv === '') return null;
                    if (f.type === 'meter') return `${f.label}: ${fv}/${f.max ?? 100}`;
                    if (f.type === 'checklist' && Array.isArray(fv)) {
                        if (!fv.length) return null;
                        return `${f.label}: ${fv.map(i => `${i.done ? '[x]' : '[ ]'} ${i.label}`).join(', ')}`;
                    }
                    if (Array.isArray(fv)) return fv.length ? `${f.label}: ${fv.join(', ')}` : null;
                    return `${f.label}: ${fv}`;
                }).filter(Boolean);
                if (!parts.length && !s.goal) continue;
                const metaSuffix = s.goal ? ` (Goal: ${s.goal})` : '';
                blocks.push(`${tag} [${s.name}]: ${parts.join(' | ')}${metaSuffix}`);
            }
        }
        if (!blocks.length) return null;
        return {
            fullText: `<Custom_Trackers>\n${blocks.join('\n')}\n</Custom_Trackers>`,
            compactText: `<Custom_Trackers>${blocks.join(' || ')}</Custom_Trackers>`,
        };
    },
};
