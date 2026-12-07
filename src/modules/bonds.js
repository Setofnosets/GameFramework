/**
 * Bonds & Relationships module:
 * - Per-NPC customizable axes (defaults: Mood, Affection, Trust + mergeable packs Romance/Rivalry/Social)
 * - Clamps meters to [min, max], enforces per-turn delta cap, and includes Megumin's unsent-NPC hallucination guard.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone, clampNumber } from '../core/store/json-patch.js';
import { whoIs, namedIn } from '../core/entities/names.js';

export const BOND_DEFAULT_FIELDS = [
    { id: 'mood', label: 'Mood', type: 'text', defaultValue: 'Neutral' },
    { id: 'affection', label: 'Affection', type: 'meter', min: 0, max: 100, defaultValue: 20 },
    { id: 'trust', label: 'Trust', type: 'meter', min: 0, max: 100, defaultValue: 30 },
];

export const BOND_PACKS = {
    romance: [
        { id: 'desire', label: 'Desire', type: 'meter', min: 0, max: 100, defaultValue: 0 },
        { id: 'tension', label: 'Tension', type: 'meter', min: 0, max: 100, defaultValue: 0 },
    ],
    rivalry: [
        { id: 'respect', label: 'Respect', type: 'meter', min: 0, max: 100, defaultValue: 20 },
        { id: 'fear', label: 'Fear', type: 'meter', min: 0, max: 100, defaultValue: 0 },
        { id: 'grudge', label: 'Grudge', type: 'meter', min: 0, max: 100, defaultValue: 0 },
    ],
    social: [
        { id: 'reputation', label: 'Reputation', type: 'meter', min: 0, max: 100, defaultValue: 50 },
        { id: 'suspicion', label: 'Suspicion', type: 'meter', min: 0, max: 100, defaultValue: 0 },
    ],
};

export function resolveBondFields(bondsConfig = {}) {
    const fields = [...BOND_DEFAULT_FIELDS];
    const seen = new Set(fields.map(f => f.id));
    for (const packId of bondsConfig.packs || []) {
        for (const f of BOND_PACKS[packId] || []) {
            if (!seen.has(f.id)) {
                fields.push(f);
                seen.add(f.id);
            }
        }
    }
    for (const f of bondsConfig.customFields || []) {
        if (f?.id && !seen.has(f.id)) {
            fields.push(f);
            seen.add(f.id);
        }
    }
    return fields;
}

function slugKey(name) {
    return String(name || 'npc')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || 'npc';
}

export const bondsModule = {
    id: 'bonds',
    label: 'Bonds & Relationships',

    empty() {
        return {
            characters: {},
        };
    },

    apply(prevState, delta, ctx = {}) {
        const state = deepClone(prevState || this.empty());
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        const fields = resolveBondFields(ctx.config?.bonds);
        const fieldMap = Object.fromEntries(fields.map(f => [f.id, f]));
        const maxDelta = ctx.config?.bonds?.maxDeltaPerTurn ?? 15;
        const sentBondKeys = Array.isArray(ctx.sentBondKeys) ? new Set(ctx.sentBondKeys) : null;
        const seq = ctx.seq || 0;

        const updates = Array.isArray(delta.updates) ? delta.updates : [];
        for (const u of updates) {
            const name = String(u?.name || '').trim();
            if (!name) continue;
            let key = whoIs(state.characters, name, { nickname: true });

            // Unsent-NPC hallucination guard: if an existing NPC's bonds weren't sent this turn
            // and this isn't a user edit, skip overwriting their meters to prevent hallucinated resets.
            if (key && ctx.source !== 'user' && sentBondKeys && sentBondKeys.size > 0 && !sentBondKeys.has(key)) {
                notes.push(`Skipped unsent NPC bond write for ${state.characters[key].name}`);
                continue;
            }

            if (!key) {
                key = slugKey(name);
                while (state.characters[key]) key += '_2';
                const initVals = {};
                for (const f of fields) initVals[f.id] = f.defaultValue;
                state.characters[key] = {
                    name,
                    aliases: [],
                    values: initVals,
                    lastChangedSeq: seq,
                    recentReason: '',
                };
            }

            const rec = state.characters[key];
            const changes = u.changes || {};
            for (const [fid, val] of Object.entries(changes)) {
                const def = fieldMap[fid];
                if (!def) continue;
                if (def.type === 'meter') {
                    const prev = Number(rec.values[fid] ?? def.defaultValue ?? 0);
                    let nextVal;
                    if (typeof val === 'object' && val !== null && typeof val.delta === 'number') {
                        const clampedDelta = ctx.source === 'user'
                            ? val.delta
                            : clampNumber(val.delta, -maxDelta, maxDelta);
                        nextVal = clampNumber(prev + clampedDelta, def.min ?? 0, def.max ?? 100);
                    } else if (typeof val === 'number') {
                        const rawDelta = val - prev;
                        const clampedDelta = ctx.source === 'user'
                            ? rawDelta
                            : clampNumber(rawDelta, -maxDelta, maxDelta);
                        nextVal = clampNumber(prev + clampedDelta, def.min ?? 0, def.max ?? 100);
                    } else {
                        continue;
                    }
                    if (nextVal !== prev) {
                        rec.values[fid] = nextVal;
                        applied.push(`${rec.name}.${def.label}: ${prev} -> ${nextVal}`);
                    }
                } else if (typeof val === 'string' && val.trim()) {
                    rec.values[fid] = val.trim();
                    applied.push(`${rec.name}.${def.label}: ${rec.values[fid]}`);
                }
            }
            if (u.reason) rec.recentReason = String(u.reason).trim();
            rec.lastChangedSeq = seq;
        }

        return { state, applied, notes };
    },

    projectForPrompt(state, ctx = {}) {
        const chars = state?.characters || {};
        const keys = Object.keys(chars);
        if (!keys.length) return null;

        const fields = resolveBondFields(ctx.config?.bonds);
        const selected = new Set();

        for (const name of ctx.presentNames || []) {
            const k = whoIs(chars, name, { nickname: true });
            if (k) selected.add(k);
        }
        if (ctx.recentText) {
            for (const k of namedIn(ctx.recentText, chars)) selected.add(k);
        }
        // Fallback: include up to 4 most recently changed if none matched
        if (!selected.size) {
            keys.sort((a, b) => (chars[b].lastChangedSeq || 0) - (chars[a].lastChangedSeq || 0))
                .slice(0, 4)
                .forEach(k => selected.add(k));
        }

        const sentKeys = [...selected];
        const lines = sentKeys.map(k => {
            const c = chars[k];
            const parts = fields.map(f => {
                const v = c.values?.[f.id];
                if (v === undefined || v === '') return null;
                return f.type === 'meter' ? `${f.label}: ${v}/${f.max ?? 100}` : `${f.label}: ${v}`;
            }).filter(Boolean);
            return `- ${c.name}: ${parts.join(' | ')}`;
        });

        const compactLines = sentKeys.map(k => {
            const c = chars[k];
            const meters = fields
                .filter(f => f.type === 'meter')
                .map(f => `${f.label}:${c.values?.[f.id] ?? f.defaultValue}`)
                .join(' ');
            return `- ${c.name} (${meters})`;
        });

        return {
            sentKeys,
            fullText: `<Bonds>\n${lines.join('\n')}\n</Bonds>`,
            compactText: `<Bonds>\n${compactLines.join('\n')}\n</Bonds>`,
        };
    },
};
