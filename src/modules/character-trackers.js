/**
 * Character trackers: custom trackers the Character Creator proposes for one character (a blood
 * hunger, a curse, a pool of ki...) and seeds when the draft is applied.
 * A draft's `trackers` is undefined until someone looked for them, and [] when none apply.
 * Pure JS, zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';
import { TRACKER_TEMPLATES, coerceFieldValue, normalizeTrackerSchema, resolveAllTrackers } from './custom-trackers.js';

export const MAX_CHARACTER_TRACKERS = 4;

/** Things the sheet, economy and class system already hold. */
const ALREADY_TRACKED = /^(hp|health|hit points|wp|willpower|mp|xp|exp|experience|level|gold|money|coins|spell slots|inventory|class mastery|mastery)$/i;

/** Unicode-aware, so names in any script get distinct ids. */
function slug(s) {
    return String(s || '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '');
}

function cleanFields(raw) {
    const seen = new Set();
    const out = [];
    for (const f of Array.isArray(raw) ? raw : []) {
        const label = String(f?.label || f?.name || f?.id || '').trim();
        const id = slug(f?.id || label);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({ ...f, id, label });
    }
    return out.slice(0, 5);
}

/** Start value of each field: `values` first, then the field's own value or default, then an empty one. */
function startValues(fields, rawFields = [], values = {}) {
    const out = {};
    fields.forEach((f, i) => {
        const rf = rawFields[i] || {};
        const v = values?.[f.id] ?? values?.[rf.label] ?? rf.value ?? f.defaultValue;
        out[f.id] = coerceFieldValue(f, v ?? (f.type === 'meter' ? f.min : (f.type === 'list' || f.type === 'checklist' ? [] : '')));
    });
    return out;
}

/** One proposed tracker: a normalized schema plus its start `values` (or `value` for a text note). Null when unusable. */
export function normalizeCharacterTracker(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || raw.title || '').trim();
    if (!name || ALREADY_TRACKED.test(name)) return null;
    const isText = raw.kind === 'text';
    const rawFields = isText ? [] : cleanFields(raw.fields);
    if (!isText && !rawFields.length) return null;
    const t = normalizeTrackerSchema({
        name,
        scope: raw.scope,
        kind: isText ? 'text' : 'fields',
        goal: raw.goal,
        expiryCondition: raw.expiryCondition,
        fields: rawFields,
    });
    const out = {
        name: t.name, scope: t.scope, kind: t.kind, goal: t.goal, expiryCondition: t.expiryCondition, fields: t.fields,
    };
    if (isText) out.value = String(raw.value ?? raw.initialValue ?? '').trim();
    else out.values = startValues(t.fields, rawFields, raw.values || raw.initialValues);
    return out;
}

/** Normalized, de-duplicated list. Entries for the campaign's own trackers (`existingId`) are dropped unless kept. */
export function normalizeCharacterTrackers(list, { keepExisting = false } = {}) {
    const seen = new Set();
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
        const t = raw?.existingId ? (keepExisting ? deepClone(raw) : null) : normalizeCharacterTracker(raw);
        const key = slug(t?.name);
        if (!t || seen.has(key)) continue;
        seen.add(key);
        out.push(t);
    }
    return out.slice(0, MAX_CHARACTER_TRACKERS);
}

/**
 * What the creator needs to know to propose trackers: the campaign's own active trackers. The current
 * PC's seeded trackers are left out, because a new PC replaces them.
 */
export function characterTrackerSpec(state, config) {
    return {
        existing: resolveAllTrackers(state || {}, config || {})
            .filter(t => t.status !== 'archived' && t.ownerRole !== 'pc')
            .map(t => ({ id: t.id, name: t.name, kind: t.kind, scope: t.scope, goal: t.goal, owner: t.owner, fields: t.fields })),
    };
}

/** Prompt text asking for trackers: { tail } for the JSON shape and { line } for the rules. */
export function trackerPromptBits(spec, { fromSourceOnly = false } = {}) {
    if (!spec) return { tail: '', line: '' };
    // A party member's own tracker is not the new character's to fill in.
    const open = (spec.existing || []).filter(t => !t.owner);
    const others = (spec.existing || []).filter(t => t.owner).map(t => t.name);
    return {
        tail: ', "trackers": [{ "name": "...", "scope": "permanent|temporary", "goal": "...", "fields": [{ "id": "slug", "label": "...", "type": "meter|number|text|checklist|list", "min": 0, "max": 100, "value": "starting value", "display": "optional style", "color": "optional color" }] }]',
        line: [
            `trackers = 0-3 meters or counters for something personal to this character that will change during play: a hunger, curse, corruption, transformation, addiction, sanity, oath, debt, or a special resource their powers run on. ${fromSourceOnly ? 'Only what the source shows or clearly implies.' : 'Only when the character really has one.'} Most characters need none: then return "trackers": [].`,
            'Never track what the sheet already holds: HP, willpower, level, XP, spell slots, ability uses, gear, money, relationships or quests.',
            'Give each tracker 1-4 fields with a starting value that fits the character now (checklist and list values are arrays). display: meter bar|orbs|slots|pill|colored; number plain|pill|colored|orbs|slots; text plain|pill|colored; list/checklist plain|pills. color: accent|red|orange|amber|green|teal|blue|purple|pink|gray|heat|vital (heat = worse as it rises, vital = better as it rises). Use orbs or slots only for a max of 8 or less.',
            open.length ? `The campaign already has these trackers. When one fits this character, do not create another; return { "id": "<its id>", "values": { "<field id>": starting value } } (or "value": "text" for a text tracker) instead: ${JSON.stringify(open.slice(0, 8).map(t => ({ id: t.id, name: t.name, ...(t.kind === 'text' ? { kind: 'text' } : { fields: t.fields.map(f => ({ id: f.id, type: f.type, ...(f.type === 'meter' ? { min: f.min, max: f.max } : {}) })) }) })))}.` : '',
            others.length ? `Other characters already have: ${others.slice(0, 8).join(', ')}.` : '',
        ].filter(Boolean).join(' '),
    };
}

/** Trackers from an AI reply. Undefined when the reply has no trackers list at all. */
export function readTrackersFromReply(u, spec) {
    if (!spec || !Array.isArray(u?.trackers)) return undefined;
    const open = (spec.existing || []).filter(t => !t.owner);
    const list = u.trackers.map(raw => {
        const match = open.find(t => (raw?.id && t.id === raw.id) || (raw?.name && slug(t.name) === slug(raw.name)));
        if (!match) return raw;
        const base = { existingId: match.id, name: match.name, scope: match.scope, kind: match.kind, goal: match.goal, fields: match.fields };
        if (match.kind === 'text') {
            const value = String(raw.value ?? '').trim();
            return value ? { ...base, value } : null;
        }
        const given = { ...(raw.values || {}) };
        for (const f of Array.isArray(raw.fields) ? raw.fields : []) if (f?.id && f.value !== undefined) given[f.id] ??= f.value;
        const values = {};
        for (const f of match.fields) if (given[f.id] !== undefined) values[f.id] = coerceFieldValue(f, given[f.id]);
        return Object.keys(values).length ? { ...base, values } : null;
    });
    return normalizeCharacterTrackers(list, { keepExisting: true });
}

/** Trackers recognised without AI, from plain words in the character's own text. */
const INFERENCE_RULES = [
    {
        re: /\b(vampires?|vampiric|dhampirs?|blood[- ]?thirst|blood hunger)\b/i,
        tracker: {
            name: 'Blood Hunger', goal: 'Feed before the hunger takes over', fields: [
                { id: 'hunger', label: 'Hunger', type: 'meter', min: 0, max: 100, value: 20, color: 'heat' },
                { id: 'last_fed', label: 'Last Fed', type: 'text', value: 'Recently', display: 'pill', color: 'red' },
            ],
        },
    },
    {
        re: /\b(werewol(f|ves)|lycanthrop\w*|were(bear|tiger|rat|cat|fox)s?|inner beast)\b/i,
        tracker: {
            name: 'The Beast', goal: 'Keep control of the beast within', fields: [
                { id: 'control', label: 'Control', type: 'meter', min: 0, max: 100, value: 80, color: 'vital' },
                { id: 'form', label: 'Current Form', type: 'text', value: 'Normal', display: 'pill', color: 'orange' },
            ],
        },
    },
    {
        re: /\b((is|was|been|being|bears?|carries|under|with) (a |an |the |[a-z]+ )?curse(d)?\b(?! (at|out)\b)|cursed (by|with|since|blood|mark|bloodline)|corrupted by|creeping corruption)/i,
        tracker: { ...TRACKER_TEMPLATES.curse_corruption, name: 'Curse' },
    },
    {
        re: /\b(ki|chi|qi) (pool|points?|energy|reserves?|techniques?|user)\b|\b(channels?|harness(es)?|focus(es)?) (their |his |her |its )?(ki|chi|qi)\b/i,
        tracker: {
            name: 'Ki', goal: 'Spend and recover ki', fields: [
                { id: 'ki', label: 'Ki', type: 'meter', min: 0, max: 5, value: 5, display: 'orbs', color: 'blue' },
            ],
        },
    },
    {
        re: /\b(addict(ed|ion)( to)?|in withdrawal|withdrawal symptoms)\b/i,
        tracker: {
            name: 'Addiction', goal: 'Keep the cravings in check', fields: [
                { id: 'craving', label: 'Craving', type: 'meter', min: 0, max: 100, value: 30, color: 'heat' },
                { id: 'state', label: 'State', type: 'text', value: 'Holding', display: 'pill', color: 'amber' },
            ],
        },
    },
    {
        re: /\b(losing (their|his|her|its) (mind|sanity)|slipping sanity|fragile sanity|descent into madness)\b/i,
        tracker: {
            name: 'Sanity', goal: 'Hold on to reality', fields: [
                { id: 'sanity', label: 'Sanity', type: 'meter', min: 0, max: 100, value: 70, color: 'vital' },
            ],
        },
    },
];

export function inferCharacterTrackers(draft = {}, spec = null) {
    const text = [
        draft.species, draft.className, draft.bioGenerated ? '' : draft.bio, draft.appearance, draft.personality, draft.sourceText,
        ...(draft.traits || []).map(t => (typeof t === 'string' ? t : `${t?.name || ''} ${t?.description || ''}`)),
    ].filter(Boolean).join('\n');
    const taken = new Set((spec?.existing || []).filter(t => !t.owner).map(t => slug(t.name)));
    return normalizeCharacterTrackers(INFERENCE_RULES
        .filter(r => r.re.test(text) && !taken.has(slug(r.tracker.name)))
        .map(r => r.tracker));
}

/** Adds trackers to a draft that nobody looked at yet. Finding none leaves it undecided, so the AI can still be asked. */
export function withInferredTrackers(draft, spec) {
    if (!spec || !draft || draft.trackers !== undefined) return draft;
    const trackers = inferCharacterTrackers(draft, spec);
    return trackers.length ? { ...draft, trackers } : draft;
}

/** Stable id of a character's own tracker, so two characters can have a tracker of the same name. */
export function characterTrackerId(owner, name) {
    return `char_${slug(owner) || 'hero'}_${slug(name) || 'tracker'}`;
}

/**
 * Clerk/user delta that seeds a draft's trackers. A new PC also archives the trackers seeded for the
 * previous PC (locked ones stay, archived ones can be restored). Null when there is nothing to do.
 */
export function buildTrackerSeedDelta(trackers, { owner = 'Hero', ownerRole = 'pc', state = null, config = null } = {}) {
    const spawnTrackers = [];
    const values = {};
    for (const t of normalizeCharacterTrackers(trackers, { keepExisting: true })) {
        if (t.existingId) {
            values[t.existingId] = t.kind === 'text' ? t.value : t.values;
            continue;
        }
        spawnTrackers.push({ ...t, id: characterTrackerId(owner, t.name), origin: 'manual', owner, ownerRole, overwrite: true });
    }
    const retireTrackers = ownerRole === 'pc'
        ? resolveAllTrackers(state || {}, config || {})
            .filter(t => t.ownerRole === 'pc' && t.owner !== owner && t.status !== 'archived' && !t.locked)
            .map(t => ({ id: t.id, reason: `${owner} became the active character` }))
        : [];
    if (!spawnTrackers.length && !retireTrackers.length && !Object.keys(values).length) return null;
    return { spawnTrackers, retireTrackers, trackers: values };
}

/** Editable one-line text for a field value (the tracker editor's format). */
export function trackerValueToText(field, value) {
    if (field?.type === 'checklist') return (Array.isArray(value) ? value : []).map(x => `${x.done ? '[x] ' : '[ ] '}${x.label}`).join(', ');
    return Array.isArray(value) ? value.join(', ') : String(value ?? '');
}

export function trackerValueFromText(field, text) {
    const parts = () => String(text || '').split(',').map(s => s.trim()).filter(Boolean);
    if (field?.type === 'checklist') {
        return parts().map(s => ({ label: s.replace(/^\[[ x]?\]\s*/i, '').trim(), done: /^\[x\]/i.test(s) })).filter(x => x.label);
    }
    if (field?.type === 'list') return parts();
    return coerceFieldValue(field || {}, text);
}
