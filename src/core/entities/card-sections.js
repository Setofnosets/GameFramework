/**
 * Customizable Character Card Sections — pure core, zero DOM / SillyTavern dependencies.
 *
 * A "section" is an extra block of information on a character card (Likes, Flaws, Goals, ...).
 * Section values live in `record.sections[id]` on NPC records, Global Library records and
 * player/party sheet units, so they never collide with fixed fields like the combat `abilities`.
 *
 * Definitions come from three places:
 *  - BUILTIN_SECTIONS (shipped defaults),
 *  - config.npcs.cardSections.custom (global custom sections, shown on every card),
 *  - record.customSections (one-off sections that exist on a single card).
 *
 * config.npcs.cardSections also holds per-id `overrides` (hidden / label / inject / aiUpdate)
 * and an `order` list, which apply to built-in sections AND to the NPC Bank's fixed fields.
 */

export const SECTION_TYPES = ['text', 'longtext', 'list'];
export const INJECT_MODES = ['always', 'scene', 'never'];
export const INJECT_LABELS = {
    always: 'Always in prompt',
    scene: 'Only when in the scene',
    never: 'Never (notes for you)',
};

export const BUILTIN_SECTIONS = [
    { id: 'goals', label: 'Goals', type: 'list', hint: 'What they want, long-term' },
    { id: 'likes', label: 'Likes', type: 'list' },
    { id: 'dislikes', label: 'Dislikes', type: 'list' },
    { id: 'strengths', label: 'Strengths', type: 'list' },
    { id: 'flaws', label: 'Flaws', type: 'list' },
    { id: 'fears', label: 'Fears', type: 'list' },
    { id: 'talents', label: 'Abilities', type: 'list', hint: 'Narrative talents & know-how, short phrases (not named combat abilities)' },
    { id: 'preferences', label: 'Preferences', type: 'list', hint: 'Habits, tastes, ways they like things done' },
];
const BUILTIN_IDS = new Set(BUILTIN_SECTIONS.map(s => s.id));

/** Fixed NPC fields that can never be hidden (core identity). */
export const LOCKED_FIELD_IDS = new Set(['name', 'species', 'appearance', 'personality']);

/** Fixed NPC fields the AI may never rewrite, whatever the settings say. */
export const NEVER_AI_FIELD_IDS = new Set(['name', 'canonLock']);

/** Keys a section id must never shadow (fixed record fields across NPC / library / sheet). */
const RESERVED_IDS = new Set([
    'name', 'aliases', 'age', 'sex', 'gender', 'orientation', 'species', 'role', 'whereToFind', 'appearance', 'imageTags',
    'voice', 'background', 'bio', 'innerCircle', 'personality', 'readOnPc', 'agenda', 'secrets', 'canonLock',
    'notes', 'exampleLines', 'sourceCard', 'alignment', 'hook', 'injection', 'portrait', 'imageOnly', 'history',
    'sections', 'customSections', 'forms', 'current', 'life', 'abilities', 'traits', 'skills', 'gear', 'attributes',
    'id', 'key', 'level', 'hp', 'maxHp', 'tags', '__proto__', 'constructor', 'prototype',
]);

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function slugifySectionId(label) {
    const base = String(label || '')
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40);
    return base || 'section';
}

function cleanId(id) {
    const s = String(id || '').trim().replace(/[^A-Za-z0-9_]/g, '').slice(0, 48);
    return s && !RESERVED_IDS.has(s) ? s : '';
}

/** Makes a section id that is valid and not already in `taken`. Custom ids get a `cs_` prefix. */
export function makeSectionId(label, taken = []) {
    const used = new Set(taken);
    let id = `cs_${slugifySectionId(label)}`;
    let n = 2;
    while (used.has(id) || BUILTIN_IDS.has(id)) id = `cs_${slugifySectionId(label)}_${n++}`;
    return id;
}

function normInject(v, fallback = 'always') {
    return INJECT_MODES.includes(v) ? v : fallback;
}

export function normalizeSectionDef(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = cleanId(raw.id || (raw.label ? `cs_${slugifySectionId(raw.label)}` : ''));
    if (!id) return null;
    const label = String(raw.label || id).trim().slice(0, 60) || id;
    return {
        id,
        label,
        type: SECTION_TYPES.includes(raw.type) ? raw.type : 'list',
        inject: normInject(raw.inject),
        aiUpdate: raw.aiUpdate !== false,
        ...(raw.hint ? { hint: String(raw.hint).slice(0, 120) } : {}),
    };
}

export function normalizeSectionDefs(list) {
    const out = [];
    const seen = new Set();
    for (const raw of Array.isArray(list) ? list : []) {
        const d = normalizeSectionDef(raw);
        if (!d || seen.has(d.id)) continue;
        seen.add(d.id);
        out.push(d);
    }
    return out;
}

export function normalizeSectionsConfig(raw) {
    const cfg = raw && typeof raw === 'object' ? raw : {};
    const overrides = {};
    for (const [id, o] of Object.entries(cfg.overrides && typeof cfg.overrides === 'object' ? cfg.overrides : {})) {
        // Overrides may target fixed NPC fields too, so only reject unsafe keys here.
        if (!o || typeof o !== 'object' || !/^[A-Za-z0-9_]{1,48}$/.test(id) || UNSAFE_KEYS.has(id)) continue;
        const clean = {};
        if (typeof o.hidden === 'boolean') clean.hidden = o.hidden;
        if (typeof o.aiUpdate === 'boolean') clean.aiUpdate = o.aiUpdate;
        if (INJECT_MODES.includes(o.inject)) clean.inject = o.inject;
        if (typeof o.label === 'string' && o.label.trim()) clean.label = o.label.trim().slice(0, 60);
        if (Object.keys(clean).length) overrides[id] = clean;
    }
    return {
        custom: normalizeSectionDefs(cfg.custom).filter(d => !BUILTIN_IDS.has(d.id)),
        overrides,
        order: Array.isArray(cfg.order) ? [...new Set(cfg.order.map(String).filter(Boolean))] : [],
    };
}

/** Reads `config.npcs.cardSections` (tolerates a missing config). */
export function getSectionsConfig(config) {
    return normalizeSectionsConfig(config?.npcs?.cardSections);
}

function baseFieldInject(f) {
    if (f.system === 'examples') return 'scene';
    if (f.system === 'imageTags' || f.system === 'hook') return 'never';
    return 'always';
}

/**
 * Resolves the ordered list of card entries.
 * @param {object} config  effective config (reads config.npcs.cardSections)
 * @param {object} opts
 *   baseFields: fixed fields of this card type (NPC_DEFAULT_FIELDS for NPCs; [] for library/sheet)
 *   record: the card, for its one-off `customSections`
 *   includeHidden: keep hidden entries (Settings view)
 * Each entry: { id, label, type, storage: 'field'|'section', scope: 'fixed'|'builtin'|'global'|'card',
 *               locked, hidden, inject, aiUpdate, system?, hint? }
 */
export function resolveCardLayout(config, { baseFields = [], record = null, includeHidden = false } = {}) {
    const sc = getSectionsConfig(config);
    const entries = [];
    for (const f of baseFields) {
        const o = sc.overrides[f.id] || {};
        const locked = LOCKED_FIELD_IDS.has(f.id) || f.system === 'name';
        entries.push({
            id: f.id,
            label: o.label || f.label,
            type: f.type,
            storage: 'field',
            scope: 'fixed',
            locked,
            hidden: !locked && Boolean(o.hidden),
            inject: f.system === 'name' ? 'always' : normInject(o.inject, baseFieldInject(f)),
            aiUpdate: NEVER_AI_FIELD_IDS.has(f.id) || f.system === 'name'
                ? false
                : (typeof o.aiUpdate === 'boolean' ? o.aiUpdate : Boolean(f.updatable)),
            ...(f.system ? { system: f.system } : {}),
        });
    }
    for (const d of [...BUILTIN_SECTIONS.map(s => ({ ...normalizeSectionDef(s), scope: 'builtin' })), ...sc.custom.map(d => ({ ...d, scope: 'global' }))]) {
        const o = sc.overrides[d.id] || {};
        entries.push({
            id: d.id,
            label: o.label || d.label,
            type: d.type,
            storage: 'section',
            scope: d.scope,
            locked: false,
            hidden: Boolean(o.hidden),
            inject: normInject(o.inject, d.inject),
            aiUpdate: typeof o.aiUpdate === 'boolean' ? o.aiUpdate : d.aiUpdate,
            ...(d.hint ? { hint: d.hint } : {}),
        });
    }

    // Apply saved order; anything not listed keeps its default position after the ordered ones.
    // The name field always stays first.
    const pos = new Map(sc.order.map((id, i) => [id, i]));
    const defaultIdx = new Map(entries.map((e, i) => [e.id, i]));
    entries.sort((a, b) => {
        if (a.system === 'name') return -1;
        if (b.system === 'name') return 1;
        const pa = pos.has(a.id) ? pos.get(a.id) : Infinity;
        const pb = pos.has(b.id) ? pos.get(b.id) : Infinity;
        if (pa !== pb) return pa - pb;
        return defaultIdx.get(a.id) - defaultIdx.get(b.id);
    });

    const taken = new Set(entries.map(e => e.id));
    for (const d of normalizeSectionDefs(record?.customSections)) {
        if (taken.has(d.id)) continue;
        taken.add(d.id);
        entries.push({ ...d, storage: 'section', scope: 'card', locked: false, hidden: false });
    }
    return includeHidden ? entries : entries.filter(e => !e.hidden);
}

/** Section-only layout (library records, player/party sheets). */
export function resolveSectionLayout(config, record = null, opts = {}) {
    return resolveCardLayout(config, { ...opts, baseFields: [], record });
}

export function isEmptySectionValue(v) {
    return Array.isArray(v) ? !v.some(x => String(x || '').trim()) : !String(v ?? '').trim();
}

export function coerceSectionValue(type, value) {
    if (type === 'list') {
        const arr = Array.isArray(value)
            ? value
            : String(value ?? '').split(/\n|;/);
        return arr.map(x => String(x ?? '').trim()).filter(Boolean).slice(0, 40);
    }
    if (Array.isArray(value)) return value.map(x => String(x ?? '').trim()).filter(Boolean).join(type === 'text' ? ', ' : '\n');
    return String(value ?? '').trim();
}

/** Cleans a `sections` value map: drops empty / invalid ids, coerces to string or string[]. */
export function normalizeSectionValues(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [k, v] of Object.entries(raw)) {
        const id = cleanId(k);
        if (!id || isEmptySectionValue(v)) continue;
        out[id] = Array.isArray(v) ? coerceSectionValue('list', v) : String(v).trim();
    }
    return out;
}

/** Normalizes a record's `sections` + `customSections` pair (returns new objects). */
export function normalizeCardSectionsData(input = {}) {
    return {
        sections: normalizeSectionValues(input.sections),
        customSections: normalizeSectionDefs(input.customSections),
    };
}

/**
 * Moves top-level keys that match section ids (e.g. an AI reply `{ "likes": [...] }`) into `sections`.
 * Returns a shallow copy; fixed fields are never touched.
 */
export function liftSectionKeys(item, layout) {
    if (!item || typeof item !== 'object') return item;
    const out = { ...item };
    const sections = { ...(item.sections && typeof item.sections === 'object' ? item.sections : {}) };
    for (const e of layout || []) {
        if (e.storage !== 'section') continue;
        if (out[e.id] !== undefined) {
            if (!isEmptySectionValue(out[e.id])) sections[e.id] = coerceSectionValue(e.type, out[e.id]);
            delete out[e.id];
        }
    }
    out.sections = sections;
    return out;
}

/** Merges section values: fills empty text from `src`, unions lists. Mutates and returns `dst`. */
export function mergeSectionValues(dst = {}, src = {}) {
    for (const [id, v] of Object.entries(src || {})) {
        if (isEmptySectionValue(v)) continue;
        const cur = dst[id];
        if (Array.isArray(v) || Array.isArray(cur)) {
            const seen = new Set();
            dst[id] = [...(Array.isArray(cur) ? cur : (cur ? [cur] : [])), ...(Array.isArray(v) ? v : [v])]
                .map(x => String(x).trim())
                .filter(x => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()));
        } else if (isEmptySectionValue(cur)) {
            dst[id] = v;
        }
    }
    return dst;
}

export function mergeSectionDefs(a = [], b = []) {
    return normalizeSectionDefs([...(a || []), ...(b || [])]);
}

export function formatSectionValue(type, v) {
    if (Array.isArray(v)) return v.join('; ');
    return String(v ?? '').trim();
}

/**
 * Prompt lines for the record's sections (fixed fields are rendered by their own module).
 * @param {boolean} present  whether the character is in the current scene
 */
export function sectionPromptLines(record, layout, { present = true, maxChars = 400 } = {}) {
    const lines = [];
    const vals = record?.sections || {};
    for (const e of layout || []) {
        if (e.storage !== 'section' || e.hidden) continue;
        if (e.inject === 'never' || (e.inject === 'scene' && !present)) continue;
        const v = vals[e.id];
        if (isEmptySectionValue(v)) continue;
        const txt = formatSectionValue(e.type, v);
        lines.push(`${e.label}: ${txt.length > maxChars ? `${txt.slice(0, maxChars - 1)}…` : txt}`);
    }
    return lines;
}

/** JSON-template snippet + guidance describing the sections an AI worker may fill. */
export function aiSectionSpec(layout, { mode = 'create' } = {}) {
    const usable = (layout || []).filter(e => e.storage === 'section' && !e.hidden && (mode === 'create' || e.aiUpdate));
    const template = usable.map(e => `"${e.id}": ${e.type === 'list' ? '[]' : '""'}`).join(', ');
    const guide = usable.map(e => `${e.id} = ${e.label}${e.hint ? ` (${e.hint})` : ''}`).join('; ');
    return { ids: usable.map(e => e.id), template, guide };
}

/** Finds an entry by id or by (case-insensitive) label. */
export function findLayoutEntry(layout, idOrLabel) {
    const s = String(idOrLabel || '').trim();
    if (!s) return null;
    return (layout || []).find(e => e.id === s)
        || (layout || []).find(e => e.label.toLowerCase() === s.toLowerCase())
        || null;
}

/** aiSectionSpec for the visible sections of the config, plus an id → type map for parsing replies. */
export function aiSectionSpecForConfig(config, { mode = 'create' } = {}) {
    const layout = resolveSectionLayout(config);
    return { ...aiSectionSpec(layout, { mode }), types: Object.fromEntries(layout.map(e => [e.id, e.type])) };
}
