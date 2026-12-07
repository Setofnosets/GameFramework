/**
 * Unified 16-field schema-driven NPC Registry (modeled on Megumin-Suite's NPC Bank + Multihog portable library).
 * - imageTags are strictly withheld from story prose projection (reserved for image gen / portraits).
 * - canonLock is immutable (Clerk updates refused).
 * - Supports +, -, ~ delta updates, per-edit undo history, and TF-IDF context recall.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';
import { whoIs } from '../core/entities/names.js';

export const NPC_DEFAULT_FIELDS = [
    { id: 'name', label: 'Name', type: 'text', system: 'name', fixed: true, persistent: true, updatable: false },
    { id: 'age', label: 'Age', type: 'text', system: 'vitals', fixed: true, persistent: true, updatable: false },
    { id: 'sex', label: 'Sex', type: 'text', system: 'vitals', fixed: true, persistent: true, updatable: false },
    { id: 'orientation', label: 'Orientation', type: 'text', system: 'vitals', fixed: true, persistent: true, updatable: false },
    { id: 'role', label: 'Role', type: 'text', fixed: true, persistent: true, updatable: true },
    { id: 'whereToFind', label: 'Where to Find Them', type: 'text', fixed: true, persistent: true, updatable: false },
    { id: 'appearance', label: 'Appearance', type: 'longtext', fixed: true, persistent: true, updatable: false },
    { id: 'imageTags', label: 'Image Tags', type: 'text', system: 'imageTags', fixed: true, persistent: true, updatable: false },
    { id: 'voice', label: 'Voice', type: 'text', fixed: true, persistent: true, updatable: false },
    { id: 'background', label: 'Background', type: 'longtext', fixed: true, persistent: true, updatable: false },
    { id: 'innerCircle', label: 'Inner Circle', type: 'list', fixed: true, persistent: true, updatable: true },
    { id: 'personality', label: 'Personality', type: 'longtext', fixed: true, persistent: true, updatable: false },
    { id: 'readOnPc', label: 'Read on PC', type: 'longtext', fixed: false, persistent: false, updatable: true },
    { id: 'agenda', label: 'Agenda', type: 'text', fixed: false, persistent: false, updatable: true },
    { id: 'secrets', label: 'Secrets', type: 'list', fixed: false, persistent: true, updatable: true },
    { id: 'canonLock', label: 'Canon Lock', type: 'list', fixed: false, persistent: true, updatable: false },
];

const FIELD_MAP = Object.fromEntries(NPC_DEFAULT_FIELDS.map(f => [f.id, f]));

function slugKey(name) {
    return String(name || 'npc')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || 'npc';
}

function tokenize(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(w => w.length >= 3);
}

function fuzzyMatchLine(lines, needle) {
    const n = String(needle || '').toLowerCase().trim();
    if (!n) return -1;
    const exact = lines.findIndex(l => l.toLowerCase().trim() === n);
    if (exact !== -1) return exact;
    const contains = lines.findIndex(l => l.toLowerCase().includes(n) || n.includes(l.toLowerCase()));
    if (contains !== -1) return contains;
    const nWords = tokenize(n).filter(w => w.length > 3);
    if (!nWords.length) return -1;
    return lines.findIndex(l => {
        const lw = new Set(tokenize(l));
        const hits = nWords.filter(w => lw.has(w)).length;
        return hits / nWords.length >= 0.5;
    });
}

export function createNpcRecord(data = {}, seq = 0) {
    const rec = {
        name: String(data.name || '').trim(),
        aliases: Array.isArray(data.aliases) ? data.aliases.map(String) : [],
        age: String(data.age || ''),
        sex: String(data.sex || ''),
        orientation: String(data.orientation || ''),
        role: String(data.role || ''),
        whereToFind: String(data.whereToFind || ''),
        appearance: String(data.appearance || ''),
        imageTags: String(data.imageTags || ''),
        voice: String(data.voice || ''),
        background: String(data.background || ''),
        innerCircle: Array.isArray(data.innerCircle) ? data.innerCircle.map(String) : [],
        personality: String(data.personality || ''),
        readOnPc: String(data.readOnPc || ''),
        agenda: String(data.agenda || ''),
        secrets: Array.isArray(data.secrets) ? data.secrets.map(String) : [],
        canonLock: Array.isArray(data.canonLock) ? data.canonLock.map(String) : [],
        portrait: data.portrait || '',
        imageOnly: Boolean(data.imageOnly),
        lastSeenSeq: seq,
        history: [],
    };
    return rec;
}

/**
 * TF-IDF context recall + +50 name-match bonus (modeled on Megumin-Suite).
 */
export function selectRelevantNpcs(records, recentText = '', presentNames = [], limit = 3) {
    const list = Object.entries(records || {})
        .filter(([, r]) => r && r.name && !r.imageOnly);
    if (!list.length) return [];

    const queryTokens = new Set(tokenize(recentText));
    const presentLower = new Set((presentNames || []).map(n => String(n).toLowerCase()));

    // Document frequency across NPCs
    const docFreq = new Map();
    const npcTokens = list.map(([key, rec]) => {
        const text = [
            rec.name, ...(rec.aliases || []), rec.role, rec.whereToFind,
            rec.appearance, rec.background, rec.personality, rec.agenda,
            ...(rec.innerCircle || []),
        ].join(' ');
        const set = new Set(tokenize(text));
        for (const t of set) docFreq.set(t, (docFreq.get(t) || 0) + 1);
        return { key, rec, set };
    });

    const nDocs = list.length;
    const scored = npcTokens.map(({ key, rec, set }) => {
        let score = 0;
        if (presentLower.has(rec.name.toLowerCase())) score += 80;
        const nameToks = tokenize(rec.name);
        if (nameToks.some(t => queryTokens.has(t))) score += 50;
        for (const qt of queryTokens) {
            if (!set.has(qt)) continue;
            const df = docFreq.get(qt) || 1;
            if (nDocs > 2 && df / nDocs > 0.5) continue;
            score += Math.log((nDocs + 1) / df) + 1;
        }
        return { key, rec, score };
    });

    scored.sort((a, b) => (b.score - a.score) || ((b.rec.lastSeenSeq || 0) - (a.rec.lastSeenSeq || 0)));
    return scored.slice(0, Math.max(1, limit)).filter(x => x.score > 0 || presentLower.size === 0);
}

export function sanitizePortraitUrl(url) {
    const s = String(url || '').trim();
    if (!s) return '';
    if (/^(https?:\/\/|\/|data:image\/)/i.test(s)) return s;
    return '';
}

export function exportPortableNpcs(records = {}) {
    const list = Object.values(records || {})
        .filter(r => r && r.name)
        .map(r => ({
            name: r.name,
            aliases: Array.isArray(r.aliases) ? [...r.aliases] : [],
            age: r.age || '',
            sex: r.sex || '',
            orientation: r.orientation || '',
            role: r.role || '',
            whereToFind: r.whereToFind || '',
            appearance: r.appearance || '',
            imageTags: r.imageTags || '',
            voice: r.voice || '',
            background: r.background || '',
            innerCircle: Array.isArray(r.innerCircle) ? [...r.innerCircle] : [],
            personality: r.personality || '',
            readOnPc: r.readOnPc || '',
            agenda: r.agenda || '',
            secrets: Array.isArray(r.secrets) ? [...r.secrets] : [],
            canonLock: Array.isArray(r.canonLock) ? [...r.canonLock] : [],
            portrait: sanitizePortraitUrl(r.portrait),
            imageOnly: Boolean(r.imageOnly),
        }));
    return JSON.stringify({ format: 'gameframework-npcs-v1', exportedAt: new Date().toISOString(), npcs: list }, null, 2);
}

export function importPortableNpcs(json, { mode = 'merge', existing = {} } = {}) {
    let parsed;
    try {
        parsed = typeof json === 'string' ? JSON.parse(json) : json;
    } catch (err) {
        return { ok: false, records: deepClone(existing || {}), count: 0, error: `Invalid JSON: ${err.message}` };
    }
    const items = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.npcs) ? parsed.npcs : Object.values(parsed?.records || {}));
    if (!Array.isArray(items)) {
        return { ok: false, records: deepClone(existing || {}), count: 0, error: 'No NPC array found in JSON' };
    }
    const records = mode === 'replace' ? {} : deepClone(existing || {});
    let count = 0;
    for (const item of items) {
        const name = String(item?.name || '').trim();
        if (!name) continue;
        const clean = { ...item, name, portrait: sanitizePortraitUrl(item.portrait) };
        const existingKey = whoIs(records, name);
        if (existingKey && mode === 'merge') {
            records[existingKey] = { ...records[existingKey], ...createNpcRecord(clean, records[existingKey].lastSeenSeq || 0), history: records[existingKey].history || [] };
        } else {
            let key = slugKey(name);
            while (records[key]) key += '_2';
            records[key] = createNpcRecord(clean, 0);
        }
        count++;
    }
    return { ok: true, records, count, error: null };
}

export const npcsModule = {
    id: 'npcs',
    label: 'Unified NPC Registry',

    empty() {
        return {
            records: {},
            ignoredNames: [],
        };
    },

    apply(prevState, delta, ctx = {}) {
        const state = deepClone(prevState || this.empty());
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        const seq = ctx.seq || 0;
        const isUser = ctx.source === 'user';

        // Create new NPCs
        if (Array.isArray(delta.create)) {
            for (const item of delta.create) {
                const name = String(item?.name || '').trim();
                if (!name) continue;
                const lowerName = name.toLowerCase();
                const pcSet = new Set(['pc', 'you', 'user', 'player', 'hero', 'protagonist', '{{user}}', ...(ctx.userNames || []).map(x => String(x || '').trim().toLowerCase())]);
                if (ctx.source !== 'user' && pcSet.has(lowerName)) {
                    notes.push(`Skipped player alias "${name}" from NPC registry`);
                    continue;
                }
                if (state.ignoredNames.some(x => x.toLowerCase() === name.toLowerCase())) continue;
                const existing = whoIs(state.records, name);
                if (existing) {
                    notes.push(`NPC "${name}" already exists as "${state.records[existing].name}"`);
                    continue;
                }
                let key = slugKey(name);
                while (state.records[key]) key += '_2';
                state.records[key] = createNpcRecord(item, seq);
                applied.push(`+NPC ${name}`);
            }
        }

        // Ignore / unignore names
        if (delta.ignoreName) {
            const name = String(delta.ignoreName).trim();
            if (name && !state.ignoredNames.some(x => x.toLowerCase() === name.toLowerCase())) {
                state.ignoredNames.push(name);
                applied.push(`Ignored "${name}"`);
            }
        }
        if (delta.unignoreName) {
            const name = String(delta.unignoreName).trim().toLowerCase();
            const beforeLen = state.ignoredNames.length;
            state.ignoredNames = state.ignoredNames.filter(x => x.toLowerCase() !== name);
            if (state.ignoredNames.length < beforeLen) {
                applied.push(`Unignored "${delta.unignoreName}"`);
            }
        }

        // User-only portable import replacement/merge
        if (isUser && delta.importRecords && typeof delta.importRecords === 'object') {
            if (delta.importMode === 'replace') {
                state.records = deepClone(delta.importRecords);
            } else {
                state.records = { ...state.records, ...deepClone(delta.importRecords) };
            }
            applied.push(`Imported ${Object.keys(delta.importRecords).length} NPC(s)`);
        }

        // Delta updates (~ replace, + append, - remove)
        if (Array.isArray(delta.update)) {
            for (const u of delta.update) {
                const key = u?.key && state.records[u.key]
                    ? u.key
                    : whoIs(state.records, u?.name, { nickname: true });
                if (!key) continue;
                const rec = state.records[key];
                const fieldName = String(u?.field || '').trim();
                if (!fieldName) continue;

                // Special meta fields: portrait, imageOnly, or user custom fields
                if (fieldName === 'portrait') {
                    const before = rec.portrait || '';
                    rec.portrait = sanitizePortraitUrl(u.value);
                    rec.lastSeenSeq = seq;
                    rec.history.push({ id: `nh_${Date.now()}_${rec.history.length}`, seq, field: 'portrait', op: '~', value: rec.portrait, before, at: Date.now() });
                    applied.push(`${rec.name}.portrait (~)`);
                    continue;
                }
                if (fieldName === 'imageOnly') {
                    const before = Boolean(rec.imageOnly);
                    rec.imageOnly = Boolean(u.value);
                    rec.lastSeenSeq = seq;
                    rec.history.push({ id: `nh_${Date.now()}_${rec.history.length}`, seq, field: 'imageOnly', op: '~', value: rec.imageOnly, before, at: Date.now() });
                    applied.push(`${rec.name}.imageOnly (~)`);
                    continue;
                }

                const field = FIELD_MAP[fieldName] || (isUser ? { id: fieldName, label: fieldName, type: Array.isArray(u.value) ? 'list' : 'text', updatable: true } : null);
                if (!field) continue;
                if (!isUser && !field.updatable) {
                    notes.push(`Refused non-updatable field "${fieldName}" on ${rec.name}`);
                    continue;
                }
                const op = u.op || '~';
                const before = deepClone(rec[fieldName]);

                if (op === '~') {
                    rec[fieldName] = field.type === 'list'
                        ? (Array.isArray(u.value) ? u.value.map(String) : [String(u.value || '')].filter(Boolean))
                        : String(u.value ?? '');
                } else if (op === '+' && (field.type === 'list' || field.type === 'longtext')) {
                    const text = String(u.value || '').trim();
                    if (!text) continue;
                    if (field.type === 'list') {
                        rec[fieldName] = [...(rec[fieldName] || []), text];
                    } else {
                        rec[fieldName] = rec[fieldName] ? `${rec[fieldName]}\n${text}` : text;
                    }
                } else if (op === '-' && field.type === 'list') {
                    const idx = fuzzyMatchLine(rec[fieldName] || [], u.value);
                    if (idx === -1) continue;
                    rec[fieldName].splice(idx, 1);
                } else {
                    notes.push(`Disallowed op "${op}" on field "${fieldName}"`);
                    continue;
                }

                rec.lastSeenSeq = seq;
                rec.history.push({
                    id: `nh_${Date.now()}_${rec.history.length}`,
                    seq,
                    field: fieldName,
                    op,
                    value: u.value,
                    before,
                    at: Date.now(),
                });
                applied.push(`${rec.name}.${field.label} (${op})`);
            }
        }

        // Undo a specific NPC history entry
        if (delta.undo && delta.undo.key && delta.undo.historyId) {
            const rec = state.records[delta.undo.key];
            if (rec) {
                const idx = rec.history.findIndex(h => h.id === delta.undo.historyId);
                if (idx !== -1) {
                    const target = rec.history[idx];
                    rec[target.field] = deepClone(target.before);
                    rec.history = rec.history.filter((h, i) => i < idx || h.field !== target.field);
                    applied.push(`Undid ${rec.name}.${target.field}`);
                }
            }
        }

        // Delete NPC (user only)
        if (isUser && delta.deleteKey && state.records[delta.deleteKey]) {
            const name = state.records[delta.deleteKey].name;
            delete state.records[delta.deleteKey];
            applied.push(`Deleted NPC ${name}`);
        }

        return { state, applied, notes };
    },

    projectForPrompt(state, ctx = {}) {
        const limit = ctx.config?.npcs?.injectionLimit ?? 3;
        const picked = selectRelevantNpcs(state?.records, ctx.recentText, ctx.presentNames, limit);
        if (!picked.length) return null;

        const fmtFull = ({ rec }) => {
            const vitals = [rec.age, rec.sex, rec.orientation].filter(Boolean).join(', ');
            const lines = [`<NPC name="${rec.name}"${vitals ? ` vitals="${vitals}"` : ''}>`];
            for (const f of NPC_DEFAULT_FIELDS) {
                if (f.system === 'name' || f.system === 'vitals' || f.system === 'imageTags') continue;
                const val = rec[f.id];
                if (Array.isArray(val) && val.length) {
                    lines.push(`${f.label}: ${val.join('; ')}`);
                } else if (typeof val === 'string' && val.trim()) {
                    lines.push(`${f.label}: ${val.trim()}`);
                }
            }
            lines.push('</NPC>');
            return lines.join('\n');
        };

        const fmtCompact = ({ rec }) => {
            const bits = [rec.role, rec.appearance, rec.voice, rec.agenda].filter(Boolean).join(' | ');
            return `- ${rec.name}: ${bits}`;
        };

        return {
            fullText: `<Relevant_NPCs>\n${picked.map(fmtFull).join('\n')}\n</Relevant_NPCs>`,
            compactText: `<Relevant_NPCs>\n${picked.map(fmtCompact).join('\n')}\n</Relevant_NPCs>`,
        };
    },
};
