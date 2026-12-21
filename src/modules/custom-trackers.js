/**
 * Unified Custom & Dynamic Plot-Spawned Trackers (Permanent & Temporary).
 * - Supports structured Multi-Field cards (meter, number, text, checklist, list) + single-text note mode
 * - Supports Clerk-spawned dynamic trackers under configurable maxTemporary & maxPermanent caps
 * - Supports Promote (Temp <-> Perm), Lock (prevents Clerk retirement/deletion), Archive/Restore, and Prompt Toggle
 * - Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone, clampNumber } from '../core/store/json-patch.js';

export const TRACKER_FIELD_TYPES = ['meter', 'number', 'text', 'checklist', 'list'];

/**
 * Visual styles a field can be drawn with. The first style of each type is its default.
 * - bar: colored progress bar · orbs: row of filled/empty orbs · slots: segmented boxes
 * - plain: label + value · pill: value in a colored pill · colored: value as colored text
 * - pills: each list/checklist entry as a pill
 */
export const TRACKER_DISPLAY_STYLES = {
    meter: ['bar', 'orbs', 'slots', 'pill', 'colored', 'plain'],
    number: ['plain', 'pill', 'colored', 'orbs', 'slots'],
    text: ['plain', 'pill', 'colored'],
    checklist: ['plain', 'pills'],
    list: ['plain', 'pills'],
};

/**
 * Colors a field can use. "heat" shifts green → red as the value rises (alarm, corruption);
 * "vital" shifts red → green as it rises (health, integrity). Both only change with numeric values.
 */
export const TRACKER_COLORS = ['accent', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'purple', 'pink', 'gray', 'heat', 'vital'];

export const TRACKER_TEMPLATES = {
    heist_alert: {
        id: 'heist_alert',
        name: 'Heist Alert',
        scope: 'temporary',
        kind: 'fields',
        goal: 'Escape with the vault prize before lockdown',
        expiryCondition: 'Heist concludes or alarm resets',
        fields: [
            { id: 'alert', label: 'Alarm Level', type: 'meter', min: 0, max: 100, defaultValue: 0, color: 'heat' },
            { id: 'guards', label: 'Alerted Patrols', type: 'number', defaultValue: 0, display: 'pill', color: 'red' },
            { id: 'phase', label: 'Current Phase', type: 'text', defaultValue: 'Infiltration', display: 'colored', color: 'amber' },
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
            { id: 'stage', label: 'Corruption', type: 'meter', min: 0, max: 100, defaultValue: 10, color: 'purple' },
            { id: 'symptoms', label: 'Active Symptoms', type: 'list', defaultValue: [], display: 'pills', color: 'pink' },
            { id: 'trigger', label: 'Trigger / Seal', type: 'text', defaultValue: 'Dormant', display: 'colored', color: 'purple' },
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
            { id: 'integrity', label: 'Integrity', type: 'meter', min: 0, max: 100, defaultValue: 100, color: 'vital' },
            { id: 'supplies', label: 'Supplies (Days)', type: 'number', defaultValue: 10 },
            { id: 'upgrades', label: 'Installed Upgrades', type: 'list', defaultValue: [], display: 'pills', color: 'teal' },
            { id: 'morale', label: 'Crew Morale', type: 'text', defaultValue: 'Steady', display: 'pill', color: 'blue' },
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
            { id: 'progress', label: 'Case Progress', type: 'meter', min: 0, max: 100, defaultValue: 0, color: 'blue' },
            { id: 'suspects', label: 'Suspects', type: 'list', defaultValue: [], display: 'pills', color: 'orange' },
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
            { id: 'segments', label: 'Clock Segments', type: 'meter', min: 0, max: 8, defaultValue: 0, display: 'slots', color: 'red' },
            { id: 'status', label: 'Omen / Escalation', type: 'text', defaultValue: 'Quiet', display: 'colored', color: 'red' },
        ],
    },
    resource_orbs: {
        id: 'resource_orbs',
        name: 'Resource Orbs',
        scope: 'permanent',
        kind: 'fields',
        goal: 'Spend and recover a limited personal resource (mana, ki, luck)',
        expiryCondition: '',
        fields: [
            { id: 'charges', label: 'Charges', type: 'meter', min: 0, max: 5, defaultValue: 5, display: 'orbs', color: 'blue' },
            { id: 'overflow', label: 'Overflow', type: 'meter', min: 0, max: 3, defaultValue: 0, display: 'orbs', color: 'purple' },
            { id: 'state', label: 'State', type: 'text', defaultValue: 'Rested', display: 'pill', color: 'teal' },
        ],
    },
    supply_slots: {
        id: 'supply_slots',
        name: 'Supply Slots',
        scope: 'temporary',
        kind: 'fields',
        goal: 'Make the expedition supplies last until the objective',
        expiryCondition: 'Expedition ends or party resupplies',
        fields: [
            { id: 'rations', label: 'Rations', type: 'meter', min: 0, max: 6, defaultValue: 6, display: 'slots', color: 'amber' },
            { id: 'torches', label: 'Torches / Light', type: 'meter', min: 0, max: 4, defaultValue: 4, display: 'slots', color: 'orange' },
            { id: 'lost', label: 'Lost / Spent', type: 'list', defaultValue: [], display: 'pills', color: 'gray' },
        ],
    },
    standing_pills: {
        id: 'standing_pills',
        name: 'Standing & Reputation',
        scope: 'permanent',
        kind: 'fields',
        goal: 'Track how a town, court or crew sees the party',
        expiryCondition: '',
        fields: [
            { id: 'standing', label: 'Standing', type: 'meter', min: 0, max: 100, defaultValue: 50, color: 'vital' },
            { id: 'title', label: 'Known As', type: 'text', defaultValue: 'Strangers', display: 'pill', color: 'accent' },
            { id: 'favors', label: 'Favors Owed', type: 'number', defaultValue: 0, display: 'orbs', color: 'green' },
            { id: 'rumors', label: 'Rumors', type: 'list', defaultValue: [], display: 'pills', color: 'pink' },
        ],
    },
    hunt_tracker: {
        id: 'hunt_tracker',
        name: 'The Hunt',
        scope: 'temporary',
        kind: 'fields',
        goal: 'Run the quarry down before it escapes',
        expiryCondition: 'Quarry caught, slain or lost',
        fields: [
            { id: 'trail', label: 'Trail Freshness', type: 'meter', min: 0, max: 100, defaultValue: 70, color: 'vital' },
            { id: 'wounds', label: 'Wounds on Quarry', type: 'meter', min: 0, max: 4, defaultValue: 0, display: 'orbs', color: 'red' },
            { id: 'mood', label: 'Quarry Behavior', type: 'text', defaultValue: 'Wary', display: 'colored', color: 'orange' },
            { id: 'signs', label: 'Signs Found', type: 'checklist', defaultValue: [{ label: 'Tracks', done: false }, { label: 'Lair', done: false }], display: 'pills', color: 'green' },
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
    const styles = TRACKER_DISPLAY_STYLES[type];
    const display = String(raw.display || raw.style || '').trim().toLowerCase();
    if (display && styles.includes(display) && display !== styles[0]) field.display = display;
    const color = String(raw.color || '').trim().toLowerCase();
    if (color && TRACKER_COLORS.includes(color)) field.color = color;
    if (raw.defaultValue !== undefined) field.defaultValue = deepClone(raw.defaultValue);
    return field;
}

export function normalizeTrackerSchema(raw = {}, { defaultOrigin = 'manual' } = {}) {
    const name = String(raw.name || raw.title || 'Custom Tracker').trim().slice(0, 80);
    const id = String(raw.id || slugifyTracker(name));
    const kind = raw.kind === 'text' ? 'text' : 'fields';
    const scope = raw.scope === 'temporary' ? 'temporary' : 'permanent';
    // A character's own trackers are the user's, so they never use up the Clerk's dynamic caps.
    const origin = raw.origin === 'dynamic' ? 'dynamic' : (raw.owner ? 'manual' : defaultOrigin);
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
        // Set on trackers seeded for one character by the Character Creator.
        ...(raw.owner ? { owner: String(raw.owner).trim().slice(0, 80), ownerRole: raw.ownerRole === 'party' ? 'party' : 'pc' } : {}),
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

export function coerceFieldValue(field, rawVal) {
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

const XP_NAME = /^(?:(?:total|current|character|player|hero|pc|party)\s+)?(?:xp|exp|experience(?:\s+points?)?)(?:\s+(?:points?|progress|tracker|total|to next(?: level)?))?$/i;
const LEVEL_NAME = /^(?:(?:current|character|player|hero|pc|class|party)\s+)?level(?:\s*-?\s*up)?(?:\s+(?:progress|progression|tracker))?$/i;

/** True for "XP", "Character Level", "Level & XP"... but not "Alarm Level" or "Threat Level". */
export function isXpOrLevelName(name) {
    const parts = String(name || '').replace(/_/g, ' ').split(/\s*(?:&|\/|\+|,|\band\b)\s*/i).map(s => s.trim()).filter(Boolean);
    return parts.length > 0 && parts.every(p => XP_NAME.test(p) || LEVEL_NAME.test(p));
}

/**
 * Removes XP / character-level trackers from a Clerk delta before it is recorded. Those belong to the
 * RPG Sheet when it is on and are not wanted when it is off. Trackers the player makes are untouched.
 */
export function dropXpTrackerSpawns(delta) {
    if (!Array.isArray(delta?.spawnTrackers)) return { delta, notes: [] };
    const notes = [];
    const label = (f) => f?.label || f?.name || f?.id;
    const spawnTrackers = [];
    for (const t of delta.spawnTrackers) {
        const name = t?.name || t?.title;
        const fields = Array.isArray(t?.fields) ? t.fields : [];
        // A "Level" field alone can mean anything; next to an XP field it is the character's level.
        const hasXp = fields.some(f => isXpOrLevelName(label(f)) && !LEVEL_NAME.test(String(label(f)).trim()));
        const kept = hasXp ? fields.filter(f => !isXpOrLevelName(label(f))) : fields;
        if (isXpOrLevelName(name) || (hasXp && !kept.length)) {
            notes.push(`Skipped tracker "${name}" (XP and levels belong to the RPG Sheet)`);
            continue;
        }
        spawnTrackers.push(hasXp ? { ...t, fields: kept } : t);
    }
    return { delta: { ...delta, spawnTrackers }, notes };
}

/**
 * Copies the dynamic-spawn policy (on/off and caps) into a Clerk delta at record time, so replaying
 * the journal later gives the same result even if the settings changed since.
 */
export function stampSpawnPolicy(delta, config = {}) {
    if (!delta || typeof delta !== 'object' || !Array.isArray(delta.spawnTrackers) || !delta.spawnTrackers.length) return delta;
    const ct = config.customTrackers || {};
    return {
        ...delta,
        _spawnPolicy: {
            dynamicEnabled: Boolean(ct.dynamicEnabled),
            maxTemporary: Math.max(1, Number(ct.maxTemporary ?? 4)),
            maxPermanent: Math.max(1, Number(ct.maxPermanent ?? 4)),
        },
    };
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
        // State is rebuilt by replaying the journal with the *current* config. A spawn recorded while
        // dynamic trackers were on must survive turning them off (or lowering a cap) later, so the
        // policy in force when it was recorded wins over the live one.
        const policy = delta && typeof delta === 'object' && delta._spawnPolicy && typeof delta._spawnPolicy === 'object'
            ? delta._spawnPolicy
            : ctCfg;
        const dynamicAllowed = Boolean(policy.dynamicEnabled);
        const maxTemp = Math.max(1, Number(policy.maxTemporary ?? 4));
        const maxPerm = Math.max(1, Number(policy.maxPermanent ?? 4));

        // 1. Spawn dynamic trackers (from Clerk or user)
        if (Array.isArray(delta.spawnTrackers)) {
            for (const rawIn of delta.spawnTrackers) {
                // Models sometimes say "title" instead of "name".
                const raw = rawIn && !rawIn.name && rawIn.title ? { ...rawIn, name: rawIn.title } : rawIn;
                if (!raw?.name) {
                    if (raw && typeof raw === 'object') notes.push('Skipped tracker spawn with no name');
                    continue;
                }
                if (!isUser && !dynamicAllowed) {
                    notes.push(`Skipped dynamic spawn "${raw.name}" (dynamic trackers disabled)`);
                    continue;
                }
                const norm = normalizeTrackerSchema({ ...raw, origin: isUser ? (raw.origin || 'manual') : 'dynamic' }, { defaultOrigin: 'dynamic' });
                const existingAll = resolveAllTrackers(state, cfg);
                // The Character Creator re-seeds a character's own trackers from the reviewed draft.
                const overwrite = isUser && raw.overwrite === true;
                if (!overwrite && existingAll.some(t => t.id === norm.id && t.status === 'active')) {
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

                if (overwrite) delete state.meta[norm.id];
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
        const reservedKeys = new Set(['_spawnPolicy', 'spawnTrackers', 'retireTrackers', 'promoteTracker', 'toggleLock', 'toggleInject', 'restoreTracker', 'deleteTracker', 'upsertTracker', 'trackers']);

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
            const title = s.owner ? `${s.name} (${s.owner})` : s.name;
            if (s.kind === 'text') {
                if (v === undefined || v === '') continue;
                blocks.push(`${tag} [${title}]: ${v}`);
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
                blocks.push(`${tag} [${title}]: ${parts.join(' | ')}${metaSuffix}`);
            }
        }
        if (!blocks.length) return null;
        return {
            fullText: `<Custom_Trackers>\n${blocks.join('\n')}\n</Custom_Trackers>`,
            compactText: `<Custom_Trackers>${blocks.join(' || ')}</Custom_Trackers>`,
        };
    },
};
