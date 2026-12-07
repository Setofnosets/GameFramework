/**
 * Schema-defined Custom User Trackers (meters/numbers/text/lists with every/changes/everyN cadence).
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone, clampNumber } from '../core/store/json-patch.js';

export const customTrackersModule = {
    id: 'customTrackers',
    label: 'Custom Schema Trackers',

    empty() {
        return {
            values: {}, // trackerId -> string | Record<fieldId, any>
            lastUpdatedSeq: {},
        };
    },

    apply(prevState, delta, ctx = {}) {
        const state = deepClone(prevState || this.empty());
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        const schemas = ctx.config?.customTrackers?.schemas || [];
        const schemaMap = Object.fromEntries(schemas.map(s => [s.id, s]));
        const seq = ctx.seq || 0;

        for (const [tid, val] of Object.entries(delta.trackers || delta)) {
            const schema = schemaMap[tid];
            if (!schema) continue;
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
                    if (f.type === 'meter') {
                        cur[f.id] = clampNumber(val[f.id], f.min ?? 0, f.max ?? 100);
                    } else if (f.type === 'number') {
                        const n = Number(val[f.id]);
                        if (Number.isFinite(n)) cur[f.id] = n;
                    } else if (f.type === 'list') {
                        cur[f.id] = Array.isArray(val[f.id]) ? val[f.id].map(String) : [String(val[f.id])];
                    } else {
                        cur[f.id] = String(val[f.id]);
                    }
                    applied.push(`${schema.name}.${f.label || f.id}`);
                }
                state.values[tid] = cur;
                state.lastUpdatedSeq[tid] = seq;
            }
        }

        return { state, applied, notes };
    },

    projectForPrompt(state, ctx = {}) {
        const schemas = ctx.config?.customTrackers?.schemas || [];
        if (!schemas.length) return null;
        const blocks = [];
        for (const s of schemas) {
            const v = state?.values?.[s.id];
            if (v === undefined || v === '' || (typeof v === 'object' && !Object.keys(v).length)) continue;
            if (s.kind === 'text') {
                blocks.push(`[${s.name}]: ${v}`);
            } else {
                const parts = (s.fields || []).map(f => {
                    const fv = v[f.id];
                    if (fv === undefined || fv === '') return null;
                    if (f.type === 'meter') return `${f.label || f.id}: ${fv}/${f.max ?? 100}`;
                    if (Array.isArray(fv)) return `${f.label || f.id}: ${fv.join(', ')}`;
                    return `${f.label || f.id}: ${fv}`;
                }).filter(Boolean);
                if (parts.length) blocks.push(`[${s.name}]: ${parts.join(' | ')}`);
            }
        }
        if (!blocks.length) return null;
        return {
            fullText: `<Custom_Trackers>\n${blocks.join('\n')}\n</Custom_Trackers>`,
            compactText: `<Custom_Trackers>${blocks.join(' || ')}</Custom_Trackers>`,
        };
    },
};
