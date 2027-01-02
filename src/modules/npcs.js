/**
 * Unified 16-field schema-driven NPC Registry (modeled on Megumin-Suite's NPC Bank + Multihog portable library).
 * - imageTags are strictly withheld from story prose projection (reserved for image gen / portraits).
 * - canonLock is immutable (Clerk updates refused).
 * - Supports +, -, ~ delta updates, per-edit undo history, and TF-IDF context recall.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';
import { whoIs } from '../core/entities/names.js';
import {
    ensureForms,
    normalizeForm,
    normalizeLink,
    normalizeCurrentEntry,
    swapForm,
    addForm,
    removeForm,
    upsertLink,
    removeLink,
    setFormFields,
    addCurrentEntry,
    removeCurrentEntry,
    pruneExpiredCurrent,
    promoteCurrentEntry,
    formatCurrentLines,
    formatFormLines,
    FORM_FIELDS,
} from '../core/entities/npc-forms.js';
import {
    resolveCardLayout,
    normalizeCardSectionsData,
    normalizeSectionDef,
    liftSectionKeys,
    mergeSectionValues,
    mergeSectionDefs,
    coerceSectionValue,
    isEmptySectionValue,
    formatSectionValue,
    findLayoutEntry,
} from '../core/entities/card-sections.js';
import { planNpcInjection, normalizeInjection, stubLine, isNpcPresent } from '../core/entities/npc-casting.js';
import { normalizeLife, applyLifeUpdate, formatLifeLines, lifeStubSuffix } from '../core/entities/npc-life.js';
import {
    buildDialogueColorDirective,
    dialogueColorsOn,
    dropTakenColor,
    fillDialogueColors,
    normalizeDialogueColor,
    resolveDialogueColors,
} from '../core/entities/dialogue-color.js';

export const NPC_DEFAULT_FIELDS = [
    { id: 'name', label: 'Name', type: 'text', system: 'name', fixed: true, persistent: true, updatable: false },
    { id: 'age', label: 'Age', type: 'text', system: 'vitals', fixed: true, persistent: true, updatable: false },
    { id: 'sex', label: 'Sex', type: 'text', system: 'vitals', fixed: true, persistent: true, updatable: false },
    { id: 'orientation', label: 'Orientation', type: 'text', system: 'vitals', fixed: true, persistent: true, updatable: false },
    { id: 'species', label: 'Species', type: 'text', system: 'vitals', fixed: true, persistent: true, updatable: false },
    { id: 'gender', label: 'Gender', type: 'text', system: 'vitals', fixed: true, persistent: true, updatable: false },
    { id: 'role', label: 'Role', type: 'text', fixed: true, persistent: true, updatable: true },
    { id: 'whereToFind', label: 'Where to Find Them', type: 'text', fixed: true, persistent: true, updatable: false },
    { id: 'appearance', label: 'Appearance', type: 'longtext', fixed: true, persistent: true, updatable: false },
    { id: 'imageTags', label: 'Image Tags', type: 'text', system: 'imageTags', fixed: true, persistent: true, updatable: false },
    { id: 'voice', label: 'Voice', type: 'text', fixed: true, persistent: true, updatable: false },
    { id: 'background', label: 'Background', type: 'longtext', fixed: true, persistent: true, updatable: false },
    { id: 'innerCircle', label: 'Inner Circle', type: 'list', fixed: true, persistent: true, updatable: true },
    { id: 'personality', label: 'Personality', type: 'longtext', fixed: true, persistent: true, updatable: false },
    { id: 'alignment', label: 'Alignment', type: 'text', fixed: false, persistent: true, updatable: false },
    { id: 'readOnPc', label: 'Read on PC', type: 'longtext', fixed: false, persistent: false, updatable: true },
    { id: 'agenda', label: 'Agenda', type: 'text', fixed: false, persistent: false, updatable: true },
    { id: 'secrets', label: 'Secrets', type: 'list', fixed: false, persistent: true, updatable: true },
    { id: 'canonLock', label: 'Canon Lock', type: 'list', fixed: false, persistent: true, updatable: false },
    { id: 'notes', label: 'Notes / Other', type: 'longtext', fixed: false, persistent: true, updatable: false },
    { id: 'exampleLines', label: 'Example Lines', type: 'list', system: 'examples', fixed: false, persistent: true, updatable: false },
    { id: 'hook', label: 'Roster Hook', type: 'text', system: 'hook', fixed: false, persistent: true, updatable: true },
];

const FIELD_MAP = Object.fromEntries(NPC_DEFAULT_FIELDS.map(f => [f.id, f]));

const AI_CREATE_FIELDS = new Set(['age', 'sex', 'gender', 'orientation', 'species', 'role', 'whereToFind', 'appearance', 'imageTags', 'voice', 'background', 'innerCircle', 'personality', 'readOnPc', 'agenda', 'secrets', 'canonLock']);
const AI_CREATE_HINTS = { whereToFind: 'ordinary Tuesday haunt', imageTags: 'physical booru tags' };

/**
 * What the AI workers may write on NPC cards, honoring the user's section settings.
 * - createTemplate: JSON body for one "create" item (fixed fields + visible sections)
 * - updateFields: "a|b|c" list of fields/sections the AI may update during play
 * - sectionGuide: "likes = Likes; talents = Abilities (...)" so the model knows what custom ids mean
 */
export function npcAiSchema(config, { nameHint = 'Full Name' } = {}) {
    const layout = npcCardLayout(config);
    const parts = [`"name": "${nameHint}"`];
    for (const e of layout) {
        if (e.storage === 'field' && !AI_CREATE_FIELDS.has(e.id)) continue;
        const empty = e.type === 'list' ? '[]' : `"${e.storage === 'field' ? (AI_CREATE_HINTS[e.id] || '') : ''}"`;
        parts.push(`"${e.id}": ${empty}`);
    }
    const updateFields = layout.filter(e => e.aiUpdate && !e.system).map(e => e.id);
    const sections = layout.filter(e => e.storage === 'section');
    const sectionGuide = sections
        .filter(e => e.scope !== 'builtin' || e.hint || e.label.toLowerCase() !== e.id)
        .map(e => `${e.id} = ${e.label}${e.hint ? ` (${e.hint})` : ''}`)
        .join('; ');
    return { createTemplate: parts.join(', '), updateFields: updateFields.join('|'), sectionGuide };
}

/** Full NPC card layout (fixed fields + built-in/global/per-card sections) for the given config. */
export function npcCardLayout(config, record = null, { includeHidden = false } = {}) {
    return resolveCardLayout(config, { baseFields: NPC_DEFAULT_FIELDS, record, includeHidden });
}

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

const MERGE_UNION_FIELDS = ['innerCircle', 'secrets', 'canonLock', 'exampleLines'];

function uniqueStrings(list) {
    const seen = new Set();
    const out = [];
    for (const v of list) {
        const s = String(v || '').trim();
        if (!s || seen.has(s.toLowerCase())) continue;
        seen.add(s.toLowerCase());
        out.push(s);
    }
    return out;
}

/**
 * Folds the NPC named `fromName` into the one named `intoName` (mutates `records`).
 * - Both exist: empty text fields of the target are filled from the source, list fields are unioned,
 *   the source's names become aliases, and the source record is removed.
 * - Only the source exists: it is renamed to `intoName` and keeps its old name as an alias.
 * - Only the target exists: `fromName` is added as an alias so scans don't recreate it.
 * Returns a summary string, or '' when nothing changed.
 */
export function mergeNpcRecords(records, fromName, intoName) {
    const from = String(fromName || '').trim();
    const into = String(intoName || '').trim();
    if (!records || !from || !into || from.toLowerCase() === into.toLowerCase()) return '';
    const fromKey = whoIs(records, from, { exactOnly: true });
    const intoKey = whoIs(records, into, { exactOnly: true });
    if (fromKey && intoKey && fromKey === intoKey) return '';

    if (fromKey && intoKey) {
        const src = records[fromKey];
        const dst = records[intoKey];
        for (const [k, v] of Object.entries(src)) {
            if (typeof v === 'string' && v.trim() && !String(dst[k] || '').trim()) dst[k] = v;
        }
        for (const f of MERGE_UNION_FIELDS) {
            if (Array.isArray(src[f]) && src[f].length) dst[f] = uniqueStrings([...(dst[f] || []), ...src[f]]);
        }
        dst.aliases = uniqueStrings([...(dst.aliases || []), src.name, ...(src.aliases || [])])
            .filter(a => a.toLowerCase() !== String(dst.name || '').toLowerCase());
        dst.lastSeenSeq = Math.max(dst.lastSeenSeq || 0, src.lastSeenSeq || 0);
        if (!dst.portrait && src.portrait) dst.portrait = src.portrait;
        dst.sections = mergeSectionValues({ ...(dst.sections || {}) }, src.sections || {});
        dst.customSections = mergeSectionDefs(dst.customSections, src.customSections);
        delete records[fromKey];
        return `Merged NPC ${src.name} into ${dst.name}`;
    }
    if (fromKey) {
        const rec = records[fromKey];
        const oldName = rec.name;
        rec.name = into;
        rec.aliases = uniqueStrings([...(rec.aliases || []), oldName])
            .filter(a => a.toLowerCase() !== into.toLowerCase());
        const newKey = slugKey(into);
        if (newKey && newKey !== fromKey && !records[newKey]) {
            records[newKey] = rec;
            delete records[fromKey];
        }
        return `Renamed NPC ${oldName} to ${into}`;
    }
    if (intoKey) {
        const rec = records[intoKey];
        const before = (rec.aliases || []).length;
        rec.aliases = uniqueStrings([...(rec.aliases || []), from])
            .filter(a => a.toLowerCase() !== String(rec.name || '').toLowerCase());
        return rec.aliases.length > before ? `Added alias ${from} to ${rec.name}` : '';
    }
    return '';
}

export function createNpcRecord(data = {}, seq = 0) {
    const rec = {
        name: String(data.name || '').trim(),
        aliases: Array.isArray(data.aliases) ? data.aliases.map(String) : [],
        age: String(data.age || ''),
        sex: String(data.sex || ''),
        gender: String(data.gender || ''),
        orientation: String(data.orientation || ''),
        species: String(data.species || ''),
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
        notes: String(data.notes || ''),
        exampleLines: Array.isArray(data.exampleLines) ? data.exampleLines.map(String).filter(Boolean) : [],
        sourceCard: data.sourceCard && typeof data.sourceCard === 'object'
            ? { avatar: String(data.sourceCard.avatar || ''), name: String(data.sourceCard.name || ''), mode: String(data.sourceCard.mode || 'as_is'), libraryId: String(data.sourceCard.libraryId || '') }
            : null,
        alignment: String(data.alignment || ''),
        hook: String(data.hook || ''),
        injection: normalizeInjection(data.injection),
        portrait: data.portrait || '',
        dialogueColor: normalizeDialogueColor(data.dialogueColor),
        imageOnly: Boolean(data.imageOnly),
        ...normalizeCardSectionsData(data),
        lastSeenSeq: seq,
        history: [],
    };
    // Forms / current layer are optional; legacy records are migrated lazily by ensureForms().
    if (Array.isArray(data.forms) && data.forms.length) {
        rec.forms = data.forms.map(f => normalizeForm(f));
        rec.activeFormId = String(data.activeFormId || rec.forms[0].id);
        rec.formLinks = Array.isArray(data.formLinks) ? data.formLinks.map(l => normalizeLink(l)) : [];
        rec.formHistory = Array.isArray(data.formHistory) ? deepClone(data.formHistory) : [];
        const active = rec.forms.find(f => f.id === rec.activeFormId) || rec.forms[0];
        rec.activeFormId = active.id;
        for (const f of FORM_FIELDS) {
            // Explicit top-level values win (e.g. an edited preview); otherwise the active form fills in.
            const v = rec[f];
            const empty = Array.isArray(v) ? !v.length : !String(v || '').trim();
            if (empty && active[f] !== undefined) rec[f] = deepClone(active[f]);
        }
    }
    if (Array.isArray(data.current)) rec.current = data.current.map(c => normalizeCurrentEntry(c));
    if (data.life && typeof data.life === 'object') rec.life = normalizeLife(data.life);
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
            ...Object.values(rec.sections || {}).flat(),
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
            gender: r.gender || '',
            orientation: r.orientation || '',
            species: r.species || '',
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
            notes: r.notes || '',
            exampleLines: Array.isArray(r.exampleLines) ? [...r.exampleLines] : [],
            sourceCard: r.sourceCard || null,
            alignment: r.alignment || '',
            hook: r.hook || '',
            injection: normalizeInjection(r.injection),
            ...(Array.isArray(r.forms) && r.forms.length ? {
                forms: deepClone(r.forms),
                activeFormId: r.activeFormId,
                formLinks: deepClone(r.formLinks || []),
                formHistory: deepClone(r.formHistory || []),
            } : {}),
            current: deepClone(r.current || []),
            ...(r.life ? { life: deepClone(r.life) } : {}),
            portrait: sanitizePortraitUrl(r.portrait),
            dialogueColor: normalizeDialogueColor(r.dialogueColor),
            imageOnly: Boolean(r.imageOnly),
            sections: deepClone(r.sections || {}),
            customSections: deepClone(r.customSections || []),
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
            const before = records[existingKey];
            const fresh = createNpcRecord(clean, before.lastSeenSeq || 0);
            records[existingKey] = { ...before, ...fresh, dialogueColor: fresh.dialogueColor || before.dialogueColor || '', history: before.history || [] };
        } else {
            let key = slugKey(name);
            while (records[key]) key += '_2';
            records[key] = dropTakenColor(createNpcRecord(clean, 0), records);
        }
        count++;
    }
    return { ok: true, records, count, error: null };
}

const FORM_STATE_KEYS = [...FORM_FIELDS, 'forms', 'activeFormId', 'formLinks', 'formHistory', 'current', 'pendingFit'];
const LIFE_STATE_KEYS = [...FORM_STATE_KEYS, 'life'];

function formStateSnapshot(rec) {
    const snap = {};
    for (const k of FORM_STATE_KEYS) if (rec[k] !== undefined) snap[k] = deepClone(rec[k]);
    return snap;
}

function asList(v) {
    if (Array.isArray(v)) return v;
    return v && typeof v === 'object' ? [v] : [];
}

/**
 * Forms & current-layer deltas.
 *  Clerk:  current: [{ name, op: add|remove, aspect, text, duration, turns, id }]
 *          swapForm: [{ name, toForm, reason }]            (must follow a declared link)
 *  User:   swapForm (any form), addForm, removeForm, upsertLink, removeLink,
 *          setFormFields, promoteCurrent, clearPendingFit, current
 *  System: setFormFields + clearPendingFit (post-swap "fit to story" results)
 */
function applyFormAndCurrentDeltas(state, delta, { seq, isUser, applied, notes, source }) {
    const resolve = (item) => {
        if (item?.key && state.records[item.key]) return item.key;
        return whoIs(state.records, item?.name, { nickname: true });
    };
    const trusted = isUser || source === 'system';
    const withHistory = (rec, label, fn) => {
        const before = formStateSnapshot(rec);
        const res = fn();
        if (res === false || res === null || res === undefined || res?.ok === false) return res;
        rec.lastSeenSeq = seq;
        rec.history.push({ id: `nh_${Date.now()}_${rec.history.length}`, seq, field: '__forms', op: label, value: null, before, at: Date.now() });
        return res;
    };

    for (const u of asList(delta.current)) {
        const key = resolve(u);
        if (!key) continue;
        const rec = state.records[key];
        ensureForms(rec);
        const op = u.op === 'remove' ? 'remove' : 'add';
        const res = withHistory(rec, `current ${op}`, () => (op === 'remove'
            ? removeCurrentEntry(rec, { id: u.id, text: u.text, aspect: u.aspect })
            : addCurrentEntry(rec, { ...u, source: isUser ? 'user' : source }, seq)));
        if (res) applied.push(`${rec.name} now: ${op === 'remove' ? '−' : '+'}${u.text || u.id}`);
    }

    for (const s of asList(delta.swapForm)) {
        const key = resolve(s);
        if (!key) continue;
        const rec = state.records[key];
        ensureForms(rec);
        const prevName = rec.name;
        const res = withHistory(rec, 'swap', () => swapForm(rec, s.toForm || s.formId || s.to, {
            requireLink: !trusted, reason: s.reason, seq, source: isUser ? 'user' : source,
        }));
        if (res?.ok) {
            if (s.offscreen) rec.formHistory[rec.formHistory.length - 1].offscreen = true;
            applied.push(`${prevName} → ${rec.name} (form swap)`);
        } else if (res?.error) {
            notes.push(res.error);
        }
    }

    if (!trusted) return;

    for (const a of asList(delta.addForm)) {
        const rec = state.records[resolve(a)];
        if (!rec || !a.form) continue;
        const f = withHistory(rec, 'add form', () => addForm(rec, a.form, a.link || null));
        if (f) applied.push(`${rec.name}: +form ${f.label}`);
    }
    for (const r of asList(delta.removeForm)) {
        const rec = state.records[resolve(r)];
        if (rec && withHistory(rec, 'remove form', () => removeForm(rec, r.formId))) applied.push(`${rec.name}: −form`);
    }
    for (const l of asList(delta.upsertLink)) {
        const rec = state.records[resolve(l)];
        if (rec && l.link && withHistory(rec, 'link', () => upsertLink(rec, l.link))) applied.push(`${rec.name}: form link saved`);
    }
    for (const l of asList(delta.removeLink)) {
        const rec = state.records[resolve(l)];
        if (rec && withHistory(rec, 'unlink', () => removeLink(rec, l.linkId))) applied.push(`${rec.name}: form link removed`);
    }
    for (const s of asList(delta.setFormFields)) {
        const rec = state.records[resolve(s)];
        if (!rec) continue;
        const ok = withHistory(rec, 'form fields', () => {
            const done = setFormFields(rec, s.formId || rec.activeFormId, s.fields || {});
            for (const id of (Array.isArray(s.currentRemove) ? s.currentRemove : [])) removeCurrentEntry(rec, { id });
            return done;
        });
        if (ok) applied.push(`${rec.name}: form adapted`);
    }
    for (const p of asList(delta.promoteCurrent)) {
        const rec = state.records[resolve(p)];
        if (rec && withHistory(rec, 'promote', () => promoteCurrentEntry(rec, p.id))) applied.push(`${rec.name}: change made part of base`);
    }
    for (const c of asList(delta.clearPendingFit)) {
        const rec = state.records[resolve(c)];
        if (rec?.pendingFit) {
            delete rec.pendingFit;
            applied.push(`${rec.name}: fit resolved`);
        }
    }
}

const SAFE_SECTION_ID = /^[A-Za-z0-9_]{1,48}$/;

/**
 * Applies one `update` item to rec.sections when it targets a card section.
 * Accepts the section id, its label, or an explicit `sections.<id>` field name.
 * Returns { handled, applied?, note? }; handled=false means "not a section, try fixed fields".
 */
function applySectionUpdate(rec, u, fieldName, layout, { isUser, seq }) {
    const explicit = fieldName.startsWith('sections.');
    const rawId = explicit ? fieldName.slice(9) : fieldName;
    const found = findLayoutEntry(layout, rawId);
    const entry = found && found.storage === 'section' ? found : null;
    if (!entry && !(explicit && isUser)) return { handled: false };
    const id = entry ? entry.id : rawId;
    if (!SAFE_SECTION_ID.test(id) || ['__proto__', 'constructor', 'prototype'].includes(id)) return { handled: true };
    const label = entry?.label || id;
    if (!isUser && (!entry.aiUpdate || entry.hidden)) {
        return { handled: true, note: `Refused non-updatable section "${label}" on ${rec.name}` };
    }
    const type = entry?.type || (Array.isArray(u.value) ? 'list' : 'longtext');
    rec.sections = rec.sections && typeof rec.sections === 'object' ? rec.sections : {};
    const before = deepClone(rec.sections[id]);
    const op = u.op || '~';
    let next;
    if (op === '~') {
        next = coerceSectionValue(type, u.value);
    } else if (op === '+') {
        const add = coerceSectionValue(type === 'list' ? 'list' : 'text', u.value);
        if (isEmptySectionValue(add)) return { handled: true };
        if (type === 'list') {
            const cur = Array.isArray(before) ? before : coerceSectionValue('list', before);
            const seen = new Set(cur.map(x => x.toLowerCase()));
            next = [...cur, ...add.filter(x => !seen.has(x.toLowerCase()))];
        } else {
            const cur = formatSectionValue(type, before);
            next = cur ? `${cur}${type === 'text' ? ', ' : '\n'}${add}` : add;
        }
    } else if (op === '-' && type === 'list') {
        const cur = Array.isArray(before) ? [...before] : [];
        const idx = fuzzyMatchLine(cur, u.value);
        if (idx === -1) return { handled: true };
        cur.splice(idx, 1);
        next = cur;
    } else {
        return { handled: true, note: `Disallowed op "${op}" on section "${label}"` };
    }
    if (JSON.stringify(next) === JSON.stringify(before ?? (type === 'list' ? [] : ''))) return { handled: true };
    if (isEmptySectionValue(next)) delete rec.sections[id];
    else rec.sections[id] = next;
    rec.lastSeenSeq = seq;
    rec.history.push({ id: `nh_${Date.now()}_${rec.history.length}`, seq, field: `sections.${id}`, op, value: u.value, before, at: Date.now() });
    return { handled: true, applied: `${rec.name}.${label} (${op})` };
}

export const npcsModule = {
    id: 'npcs',
    label: 'Unified NPC Registry',

    empty() {
        return {
            records: {},
            ignoredNames: [],
            casting: null,
            lifeClock: null,
        };
    },

    apply(prevState, delta, ctx = {}) {
        const state = deepClone(prevState || this.empty());
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        const seq = ctx.seq || 0;
        const isUser = ctx.source === 'user';
        const colorsOn = dialogueColorsOn(ctx.config);
        // Before anything changes, so nobody's color moves because somebody else got one.
        if (colorsOn) fillDialogueColors(state.records);

        // Temporary current-state entries expire by turn count.
        if (seq) {
            for (const rec of Object.values(state.records)) {
                const gone = pruneExpiredCurrent(rec, seq);
                if (gone.length) applied.push(`${rec.name}: expired ${gone.map(g => g.text).join(', ')}`);
            }
        }

        // Injection states & casting director picks are user/system decisions, never the Clerk's.
        if ((isUser || ctx.source === 'system') && Array.isArray(delta.setInjection)) {
            for (const u of delta.setInjection) {
                const rec = state.records[u?.key];
                if (!rec) continue;
                rec.injection = normalizeInjection(u.state);
                applied.push(`${rec.name}: injection ${rec.injection}`);
            }
        }
        if ((isUser || ctx.source === 'system') && delta.setCasting && typeof delta.setCasting === 'object') {
            const c = delta.setCasting;
            state.casting = {
                selected: (Array.isArray(c.selected) ? c.selected : [])
                    .filter(s => s && state.records[s.key])
                    .map(s => ({ key: String(s.key), why: String(s.why || '') })),
                seq: Number(c.seq) || 0,
                sceneSig: String(c.sceneSig || ''),
                note: String(c.note || ''),
                manual: Boolean(c.manual),
                at: Number(c.at) || Date.now(),
            };
            applied.push(`Casting: ${state.casting.selected.map(s => state.records[s.key]?.name).join(', ') || 'nobody extra'}`);
        }

        // Off-screen life (step 4): user toggles / edits, system ticks, "met on screen" markers.
        const trustedLife = isUser || ctx.source === 'system';
        if (trustedLife && Array.isArray(delta.setLife)) {
            for (const u of delta.setLife) {
                const rec = state.records[u?.key];
                if (!rec) continue;
                const before = deepClone(rec.life || null);
                rec.life = normalizeLife({ ...(rec.life || {}), ...u, log: rec.life?.log || [] });
                if (u.enabled && !before?.enabled && !rec.life.metSeq) rec.life.metSeq = seq;
                rec.history.push({ id: `nh_${Date.now()}_${rec.history.length}`, seq, field: 'life', op: '~', value: null, before, at: Date.now() });
                applied.push(`${rec.name}: off-screen life ${rec.life.enabled ? 'on' : 'off'}`);
            }
        }
        if (trustedLife && delta.lifeTick && typeof delta.lifeTick === 'object') {
            const t = delta.lifeTick;
            const tickSeq = Number(t.seq) || seq;
            for (const u of Array.isArray(t.updates) ? t.updates : []) {
                const rec = state.records[u?.key];
                if (!rec || !rec.life?.enabled) continue;
                const before = {};
                for (const k of LIFE_STATE_KEYS) if (rec[k] !== undefined) before[k] = deepClone(rec[k]);
                const line = applyLifeUpdate(rec, u, { seq: tickSeq, time: String(t.time || ''), source: 'offscreen' });
                rec.history.push({ id: `nh_${Date.now()}_${rec.history.length}`, seq: tickSeq, field: '__life', op: 'off-screen tick', value: null, before, at: Date.now() });
                applied.push(line);
            }
            state.lifeClock = { seq: tickSeq, time: String(t.time || '') };
        }
        if (trustedLife && Array.isArray(delta.lifeMet)) {
            for (const m of delta.lifeMet) {
                const rec = state.records[m?.key];
                if (rec?.life) rec.life.metSeq = Math.max(rec.life.metSeq || 0, Number(m.seq) || seq);
            }
        }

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
                state.records[key] = dropTakenColor(createNpcRecord(liftSectionKeys(item, npcCardLayout(ctx.config, item)), seq), state.records);
                if (colorsOn) fillDialogueColors(state.records);
                applied.push(`+NPC ${name}`);
            }
        }

        // Someone a story plan brought in from the Library is on the page now. The Clerk may have made
        // a thin record of them first, so this fills it in. The second time only adds what was held back.
        if ((isUser || String(ctx.source).startsWith('plan_cast')) && Array.isArray(delta.adopt)) {
            for (const item of delta.adopt) {
                const name = String(item?.name || '').trim();
                if (!name || state.ignoredNames.some(x => x.toLowerCase() === name.toLowerCase())) continue;
                const fresh = createNpcRecord(liftSectionKeys(item, npcCardLayout(ctx.config, item)), seq);
                dropTakenColor(fresh, state.records);
                const key = whoIs(state.records, name);
                if (!key) {
                    let newKey = slugKey(name);
                    while (state.records[newKey]) newKey += '_2';
                    state.records[newKey] = fresh;
                    applied.push(`+NPC ${name}`);
                    continue;
                }
                const rec = state.records[key];
                const isEmpty = (v) => !v || (typeof v === 'object' ? !Object.keys(v).length : !String(v).trim());
                const again = Boolean(fresh.sourceCard?.libraryId) && rec.sourceCard?.libraryId === fresh.sourceCard.libraryId;
                for (const [k, v] of Object.entries(fresh)) {
                    if (['name', 'history', 'lastSeenSeq', 'injection'].includes(k) || isEmpty(v)) continue;
                    if (k === 'secrets' || k === 'aliases') rec[k] = [...new Set([...(rec[k] || []), ...v])];
                    else if (k === 'sections') rec[k] = again ? { ...v, ...rec[k] } : { ...rec[k], ...v };
                    else if (!again || isEmpty(rec[k])) rec[k] = v;
                }
                applied.push(`${rec.name}: record filled in`);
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

                if (fieldName === 'dialogueColor') {
                    if (!isUser) {
                        notes.push(`Refused non-updatable field "${fieldName}" on ${rec.name}`);
                        continue;
                    }
                    const before = rec.dialogueColor || '';
                    rec.dialogueColor = normalizeDialogueColor(u.value);
                    rec.lastSeenSeq = seq;
                    rec.history.push({ id: `nh_${Date.now()}_${rec.history.length}`, seq, field: 'dialogueColor', op: '~', value: rec.dialogueColor, before, at: Date.now() });
                    applied.push(`${rec.name}.dialogueColor (~)`);
                    continue;
                }

                const layout = npcCardLayout(ctx.config, rec, { includeHidden: true });
                if (!FIELD_MAP[fieldName]) {
                    // Card sections (Goals, Likes, custom ones, ...) live in rec.sections.
                    const res = applySectionUpdate(rec, u, fieldName, layout, { isUser, seq });
                    if (res.handled) {
                        if (res.applied) applied.push(res.applied);
                        if (res.note) notes.push(res.note);
                        continue;
                    }
                }

                const field = FIELD_MAP[fieldName] || (isUser ? { id: fieldName, label: fieldName, type: Array.isArray(u.value) ? 'list' : 'text', updatable: true } : null);
                if (!field) continue;
                const layoutEntry = layout.find(e => e.id === fieldName && e.storage === 'field');
                const aiMayUpdate = layoutEntry ? (layoutEntry.aiUpdate && !layoutEntry.hidden) : field.updatable;
                if (!isUser && !aiMayUpdate) {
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
                    if ((target.field === '__forms' || target.field === '__life') && target.before && typeof target.before === 'object') {
                        // Swaps / form edits snapshot every form-related field.
                        // Keys the snapshot didn't have (e.g. no current layer yet) didn't exist before.
                        for (const k of (target.field === '__life' ? LIFE_STATE_KEYS : FORM_STATE_KEYS)) {
                            if (!(k in target.before)) delete rec[k];
                        }
                        Object.assign(rec, deepClone(target.before));
                    } else if (target.field === '__customSections') {
                        rec.customSections = deepClone(target.before?.customSections || []);
                        rec.sections = deepClone(target.before?.sections || {});
                    } else if (String(target.field).startsWith('sections.')) {
                        const sid = String(target.field).slice(9);
                        rec.sections = rec.sections || {};
                        if (isEmptySectionValue(target.before)) delete rec.sections[sid];
                        else rec.sections[sid] = deepClone(target.before);
                    } else {
                        rec[target.field] = deepClone(target.before);
                    }
                    rec.history = rec.history.filter((h, i) => i < idx || h.field !== target.field);
                    applied.push(`Undid ${rec.name}.${target.field}`);
                }
            }
        }

        // One-off sections that exist on a single card (user only).
        if (isUser && delta.addCustomSection && typeof delta.addCustomSection === 'object') {
            const rec = state.records[delta.addCustomSection.key];
            const def = normalizeSectionDef(delta.addCustomSection.def);
            const clash = rec && def && npcCardLayout(ctx.config, rec, { includeHidden: true }).some(e => e.id === def.id);
            if (rec && def && !clash) {
                const before = { customSections: deepClone(rec.customSections || []), sections: deepClone(rec.sections || {}) };
                rec.customSections = [...(rec.customSections || []), def];
                rec.history.push({ id: `nh_${Date.now()}_${rec.history.length}`, seq, field: '__customSections', op: `added section ${def.label}`, value: null, before, at: Date.now() });
                applied.push(`${rec.name}: +section ${def.label}`);
            } else if (clash) {
                notes.push(`Section "${def.label}" already exists on ${rec.name}`);
            }
        }
        if (isUser && delta.removeCustomSection && typeof delta.removeCustomSection === 'object') {
            const rec = state.records[delta.removeCustomSection.key];
            const id = String(delta.removeCustomSection.id || '');
            const def = (rec?.customSections || []).find(d => d.id === id);
            if (rec && def) {
                const before = { customSections: deepClone(rec.customSections || []), sections: deepClone(rec.sections || {}) };
                rec.customSections = rec.customSections.filter(d => d.id !== id);
                if (rec.sections) delete rec.sections[id];
                rec.history.push({ id: `nh_${Date.now()}_${rec.history.length}`, seq, field: '__customSections', op: `removed section ${def.label}`, value: null, before, at: Date.now() });
                applied.push(`${rec.name}: -section ${def.label}`);
            }
        }

        applyFormAndCurrentDeltas(state, delta, { seq, isUser, applied, notes, source: ctx.source || 'clerk' });

        // Merge two NPCs that turned out to be the same person (user only).
        if (isUser && delta.mergeNpc && typeof delta.mergeNpc === 'object') {
            const res = mergeNpcRecords(state.records, delta.mergeNpc.from, delta.mergeNpc.into);
            if (res) applied.push(res);
        }

        // Delete NPC (user only)
        if (isUser && delta.deleteKey && state.records[delta.deleteKey]) {
            const name = state.records[delta.deleteKey].name;
            delete state.records[delta.deleteKey];
            applied.push(`Deleted NPC ${name}`);
        }

        if (colorsOn) fillDialogueColors(state.records);

        return { state, applied, notes };
    },

    projectForPrompt(state, ctx = {}) {
        const limit = ctx.config?.npcs?.injectionLimit ?? 3;
        const maxStubs = ctx.config?.npcs?.maxStubs ?? 10;
        const { full: picked, stubs } = planNpcInjection(state?.records, {
            presentNames: ctx.presentNames,
            limit,
            maxStubs,
            // A manual "Recast now" or Decisions NPC Casting counts even while the LLM director is off.
            casting: (ctx.config?.npcs?.casting?.enabled || (ctx.config?.decisions?.enabled && ctx.config?.decisions?.tasks?.npcCasting?.enabled) || state?.casting?.manual) ? state?.casting : null,
            score: (records) => selectRelevantNpcs(records, ctx.recentText, ctx.presentNames, Object.keys(records).length)
                .map(x => ({ key: x.key, score: x.score })),
        });
        if (!picked.length && !stubs.length) return null;
        const presentLower = new Set((ctx.presentNames || []).map(n => String(n).toLowerCase()));
        const colors = dialogueColorsOn(ctx.config) ? resolveDialogueColors(state.records) : {};

        const fmtFull = ({ rec }) => {
            const shown = new Set(npcCardLayout(ctx.config, rec).map(e => e.id));
            const vitals = ['age', 'gender', 'sex', 'orientation', 'species'].filter(k => shown.has(k)).map(k => rec[k]).filter(Boolean).join(', ');
            const lines = [`<NPC name="${rec.name}"${vitals ? ` vitals="${vitals}"` : ''}>`];
            if (rec.aliases?.length) lines.push(`Aliases: ${rec.aliases.join(', ')}`);
            lines.push(...formatFormLines(rec));
            const present = isNpcPresent(rec, presentLower);
            // Layout = fixed fields + card sections, in the user's order, minus hidden ones.
            for (const f of npcCardLayout(ctx.config, rec)) {
                if (f.system === 'name' || f.system === 'vitals' || f.system === 'imageTags' || f.system === 'hook') continue;
                if (f.inject === 'never' || (f.inject === 'scene' && !present)) continue;
                if (f.system === 'examples') {
                    if (rec.exampleLines?.length) {
                        lines.push(`Example lines:\n${rec.exampleLines.map(l => `- ${l}`).join('\n')}`);
                    }
                    continue;
                }
                const val = f.storage === 'section' ? rec.sections?.[f.id] : rec[f.id];
                if (f.storage === 'section') {
                    if (!isEmptySectionValue(val)) lines.push(`${f.label}: ${formatSectionValue(f.type, val)}`);
                } else if (Array.isArray(val) && val.length) {
                    lines.push(`${f.label}: ${val.join('; ')}`);
                } else if (typeof val === 'string' && val.trim()) {
                    lines.push(`${f.label}: ${val.trim()}`);
                }
            }
            const cur = formatCurrentLines(rec);
            if (cur.length) lines.push(`Current state (overrides the above):\n${cur.join('\n')}`);
            lines.push(...formatLifeLines(rec, { present: isNpcPresent(rec, presentLower) }));
            lines.push('</NPC>');
            return lines.join('\n');
        };

        const fmtCompact = ({ rec }) => {
            const now = (rec.current || []).map(c => c.text).join('; ');
            const bits = [rec.role, rec.appearance, rec.voice, rec.agenda, now ? `Now: ${now}` : ''].filter(Boolean).join(' | ');
            return `- ${rec.name}: ${bits}`;
        };

        const roster = stubs.length
            ? `\n<Other_Known_NPCs note="Not in this scene; can be mentioned or brought in naturally.">\n${stubs.map(({ rec }) => stubLine(rec) + lifeStubSuffix(rec)).join('\n')}\n</Other_Known_NPCs>`
            : '';
        const block = (fmt) => (picked.length ? `<Relevant_NPCs>\n${picked.map(fmt).join('\n')}\n</Relevant_NPCs>` : '') + roster;
        return {
            fullText: block(fmtFull).trim(),
            compactText: block(fmtCompact).trim(),
            // Stubs too: any of them may walk in and speak in this very reply.
            colorText: buildDialogueColorDirective([...picked, ...stubs].map(({ key, rec }) => ({ name: rec.name, color: colors[key] }))),
            plan: { full: picked.map(p => ({ key: p.key, name: p.rec.name, why: p.why })), stubs: stubs.map(s => s.key) },
        };
    },
};
