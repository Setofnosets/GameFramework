/**
 * NPC Forms & Current-State layer (Roadmap step 2). Pure JS — zero DOM/SillyTavern dependencies.
 *
 * Forms: one NPC identity, several forms (e.g. Claire Atropos ⇄ Claire Lachesis).
 *  - The ACTIVE form's fields live at the top level of the NPC record, so every existing consumer
 *    (HUD, relevance scorer, editor, Clerk field updates) keeps working unchanged.
 *  - rec.forms[] holds per-form snapshots of FORM_FIELDS; a swap snapshots the active form and
 *    loads the target. Shared fields (vitals, innerCircle, readOnPc, secrets, canonLock, history,
 *    current layer) are never touched by a swap.
 *  - rec.formLinks[] describe allowed transitions: trigger, direction, swap mode, steer flag.
 *  - Form ids are Library ids when the form came from the Library (else 'base' / generated).
 *
 * Current layer: rec.current[] entries override the authored base when injected
 *  (outfit, injury, condition, ability, alignment, agenda, other), each temporary or permanent.
 */

import { deepClone } from '../store/json-patch.js';

export const FORM_FIELDS = [
    'name', 'aliases', 'species', 'role', 'whereToFind', 'appearance', 'imageTags',
    'voice', 'personality', 'background', 'alignment', 'agenda', 'notes', 'exampleLines', 'portrait',
];
const LIST_FORM_FIELDS = new Set(['aliases', 'exampleLines']);

export const CURRENT_ASPECTS = ['outfit', 'injury', 'condition', 'ability', 'alignment', 'agenda', 'other'];
export const LINK_DIRECTIONS = ['one_way', 'two_way'];
export const LINK_MODES = ['as_is', 'fit'];

let _idSeq = 0;
function genId(prefix) {
    _idSeq = (_idSeq + 1) % 1e6;
    return `${prefix}_${Date.now().toString(36)}${_idSeq.toString(36)}`;
}

function pickFormFields(src = {}) {
    const out = {};
    for (const f of FORM_FIELDS) {
        if (LIST_FORM_FIELDS.has(f)) out[f] = Array.isArray(src[f]) ? src[f].map(String) : [];
        else out[f] = String(src[f] ?? '');
    }
    return out;
}

export function normalizeForm(raw = {}, fallbackId = '') {
    return {
        id: String(raw.id || fallbackId || genId('form')),
        label: String(raw.label || raw.name || 'Form').trim(),
        libraryId: String(raw.libraryId || ''),
        ...pickFormFields(raw),
    };
}

export function normalizeLink(raw = {}) {
    return {
        id: String(raw.id || genId('lnk')),
        from: String(raw.from || ''),
        to: String(raw.to || ''),
        trigger: String(raw.trigger || '').trim(),
        direction: LINK_DIRECTIONS.includes(raw.direction) ? raw.direction : 'one_way',
        mode: LINK_MODES.includes(raw.mode) ? raw.mode : 'as_is',
        steer: Boolean(raw.steer),
    };
}

export function normalizeCurrentEntry(raw = {}, seq = 0) {
    const aspect = CURRENT_ASPECTS.includes(raw.aspect) ? raw.aspect : 'other';
    const duration = raw.duration === 'permanent' ? 'permanent' : 'temporary';
    const turns = Math.max(0, Math.floor(Number(raw.turns) || 0));
    return {
        id: String(raw.id || genId('cur')),
        aspect,
        text: String(raw.text || '').trim(),
        duration,
        addedSeq: Number(raw.addedSeq ?? seq) || 0,
        expiresSeq: duration === 'temporary' && turns > 0 ? (Number(raw.addedSeq ?? seq) || 0) + turns : (Number(raw.expiresSeq) || 0),
        offscreen: Boolean(raw.offscreen),
        source: String(raw.source || 'clerk'),
    };
}

/** Lazily migrates a legacy record: one 'base' form mirroring the top-level fields. */
export function ensureForms(rec) {
    if (!rec || typeof rec !== 'object') return rec;
    if (!Array.isArray(rec.forms) || !rec.forms.length) {
        const baseId = rec.sourceCard?.libraryId || 'base';
        rec.forms = [normalizeForm({ ...rec, id: baseId, label: rec.name, libraryId: rec.sourceCard?.libraryId || '' })];
        rec.activeFormId = baseId;
    }
    if (!rec.forms.some(f => f.id === rec.activeFormId)) rec.activeFormId = rec.forms[0].id;
    if (!Array.isArray(rec.formLinks)) rec.formLinks = [];
    if (!Array.isArray(rec.current)) rec.current = [];
    if (!Array.isArray(rec.formHistory)) rec.formHistory = [];
    return rec;
}

export function hasMultipleForms(rec) {
    return Array.isArray(rec?.forms) && rec.forms.length > 1;
}

export function getActiveForm(rec) {
    return rec?.forms?.find(f => f.id === rec.activeFormId) || null;
}

/** Copies the top-level (live) form fields back into the active form snapshot. */
export function snapshotActiveForm(rec) {
    ensureForms(rec);
    const idx = rec.forms.findIndex(f => f.id === rec.activeFormId);
    if (idx === -1) return rec;
    const prev = rec.forms[idx];
    rec.forms[idx] = { ...prev, ...pickFormFields(rec), label: prev.label || rec.name };
    return rec;
}

/** Links usable from the active form, honoring direction. */
export function reachableLinks(rec, fromId = rec?.activeFormId) {
    const links = Array.isArray(rec?.formLinks) ? rec.formLinks : [];
    const out = [];
    for (const l of links) {
        if (l.from === fromId) out.push({ link: l, to: l.to });
        else if (l.direction === 'two_way' && l.to === fromId) out.push({ link: l, to: l.from });
    }
    return out.filter(x => rec.forms?.some(f => f.id === x.to));
}

/** Resolves a form by id, label, or name (case-insensitive). */
export function findForm(rec, ref) {
    const r = String(ref || '').trim().toLowerCase();
    if (!r || !Array.isArray(rec?.forms)) return null;
    return rec.forms.find(f => f.id.toLowerCase() === r)
        || rec.forms.find(f => f.label.toLowerCase() === r || f.name.toLowerCase() === r)
        || rec.forms.find(f => (f.aliases || []).some(a => a.toLowerCase() === r))
        || null;
}

/**
 * Swaps the active form. Returns { ok, error, from, to, link }.
 * `requireLink` (Clerk swaps) only allows transitions declared by a link.
 * Outfit entries in the current layer are dropped (the new form brings its own look).
 */
export function swapForm(rec, toRef, { requireLink = false, reason = '', seq = 0, source = 'user' } = {}) {
    ensureForms(rec);
    const target = findForm(rec, toRef);
    if (!target) return { ok: false, error: `Unknown form "${toRef}"` };
    if (target.id === rec.activeFormId) return { ok: false, error: `Already in form "${target.label}"` };
    const via = reachableLinks(rec).find(x => x.to === target.id) || null;
    if (requireLink && !via) return { ok: false, error: `No link allows ${rec.name} → ${target.label}` };

    snapshotActiveForm(rec);
    const fromId = rec.activeFormId;
    Object.assign(rec, deepClone(pickFormFields(target)));
    rec.activeFormId = target.id;
    rec.current = (rec.current || []).filter(c => c.aspect !== 'outfit');
    rec.formHistory.push({ from: fromId, to: target.id, seq, at: Date.now(), reason: String(reason || ''), source, linkId: via?.link.id || '' });
    rec.formHistory = rec.formHistory.slice(-20);
    if (via?.link.mode === 'fit') {
        rec.pendingFit = { formId: target.id, fromId, linkId: via.link.id, reason: String(reason || ''), seq };
    } else {
        delete rec.pendingFit;
    }
    return { ok: true, from: fromId, to: target.id, link: via?.link || null };
}

/** Adds a new form (and optionally a link from an existing form). */
export function addForm(rec, formData, link = null) {
    ensureForms(rec);
    snapshotActiveForm(rec);
    const form = normalizeForm(formData);
    const existing = rec.forms.findIndex(f => f.id === form.id);
    if (existing !== -1) rec.forms[existing] = form;
    else rec.forms.push(form);
    if (link) upsertLink(rec, { ...link, to: link.to || form.id });
    return form;
}

export function removeForm(rec, formId) {
    ensureForms(rec);
    if (formId === rec.activeFormId) return false;
    const before = rec.forms.length;
    rec.forms = rec.forms.filter(f => f.id !== formId);
    rec.formLinks = rec.formLinks.filter(l => l.from !== formId && l.to !== formId);
    return rec.forms.length < before;
}

export function upsertLink(rec, rawLink) {
    ensureForms(rec);
    const link = normalizeLink(rawLink);
    const idx = rec.formLinks.findIndex(l => l.id === link.id
        || (l.from === link.from && l.to === link.to)
        || (link.direction === 'two_way' && l.from === link.to && l.to === link.from));
    if (idx === -1) rec.formLinks.push(link);
    else rec.formLinks[idx] = { ...link, id: rec.formLinks[idx].id };
    return link;
}

export function removeLink(rec, linkId) {
    ensureForms(rec);
    const before = rec.formLinks.length;
    rec.formLinks = rec.formLinks.filter(l => l.id !== linkId);
    return rec.formLinks.length < before;
}

/** Overwrites fields of a (possibly inactive) form; live fields follow when it's active. */
export function setFormFields(rec, formId, fields = {}) {
    ensureForms(rec);
    const form = rec.forms.find(f => f.id === formId);
    if (!form) return false;
    const clean = {};
    for (const [k, v] of Object.entries(fields || {})) {
        if (!FORM_FIELDS.includes(k)) continue;
        clean[k] = LIST_FORM_FIELDS.has(k) ? (Array.isArray(v) ? v.map(String) : []) : String(v ?? '');
    }
    Object.assign(form, clean);
    if (formId === rec.activeFormId) Object.assign(rec, deepClone(clean));
    return true;
}

// ── Current layer ─────────────────────────────────────────────────────────

export function addCurrentEntry(rec, raw, seq = 0) {
    ensureForms(rec);
    const entry = normalizeCurrentEntry(raw, seq);
    if (!entry.text) return null;
    // One live outfit / alignment at a time: replace rather than stack.
    if (entry.aspect === 'outfit' || entry.aspect === 'alignment') {
        rec.current = rec.current.filter(c => c.aspect !== entry.aspect);
    }
    const dupe = rec.current.find(c => c.aspect === entry.aspect && c.text.toLowerCase() === entry.text.toLowerCase());
    if (dupe) {
        Object.assign(dupe, { duration: entry.duration, expiresSeq: entry.expiresSeq });
        return dupe;
    }
    rec.current.push(entry);
    return entry;
}

/** Removes by id, or by fuzzy text match (Clerk-friendly). */
export function removeCurrentEntry(rec, ref) {
    ensureForms(rec);
    const r = String(ref?.id || ref || '').trim().toLowerCase();
    const text = String(ref?.text || '').trim().toLowerCase();
    const aspect = ref?.aspect;
    const before = rec.current.length;
    rec.current = rec.current.filter(c => {
        if (r && c.id.toLowerCase() === r) return false;
        if (text && (c.text.toLowerCase().includes(text) || text.includes(c.text.toLowerCase())) && (!aspect || c.aspect === aspect)) return false;
        return true;
    });
    return rec.current.length < before;
}

export function pruneExpiredCurrent(rec, seq) {
    if (!Array.isArray(rec?.current) || !seq) return [];
    const expired = rec.current.filter(c => c.expiresSeq && c.expiresSeq <= seq);
    if (expired.length) rec.current = rec.current.filter(c => !expired.includes(c));
    return expired;
}

const PROMOTE_TARGET = {
    outfit: 'appearance',
    injury: 'appearance',
    condition: 'notes',
    ability: 'notes',
    alignment: 'alignment',
    agenda: 'agenda',
    other: 'notes',
};

/** Bakes a current entry into the active form's base fields (user action). */
export function promoteCurrentEntry(rec, id) {
    ensureForms(rec);
    const entry = rec.current.find(c => c.id === id);
    if (!entry) return null;
    const field = PROMOTE_TARGET[entry.aspect] || 'notes';
    if (field === 'alignment' || field === 'agenda') {
        rec[field] = entry.text;
    } else {
        const label = entry.aspect === 'outfit' ? 'Outfit' : entry.aspect === 'injury' ? 'Lasting injury' : entry.aspect[0].toUpperCase() + entry.aspect.slice(1);
        rec[field] = [rec[field], `${label}: ${entry.text}`].filter(Boolean).join('\n');
    }
    rec.current = rec.current.filter(c => c.id !== id);
    snapshotActiveForm(rec);
    return { field, entry };
}

// ── Prompt helpers ────────────────────────────────────────────────────────

export function formatCurrentLines(rec) {
    const cur = Array.isArray(rec?.current) ? rec.current : [];
    return cur.map(c => `- ${c.aspect}${c.duration === 'permanent' ? ' (lasting)' : ''}: ${c.text}${c.offscreen ? ' [happened off-screen — not yet seen by the PC]' : ''}`);
}

/** Lines about other forms for the storyteller: only steer-enabled links reveal triggers. */
export function formatFormLines(rec) {
    if (!hasMultipleForms(rec)) return [];
    const lines = [];
    const active = getActiveForm(rec);
    if (active && active.label && active.label !== rec.name) lines.push(`Current form: ${active.label}`);
    for (const { link, to } of reachableLinks(rec)) {
        if (!link.steer) continue;
        const f = rec.forms.find(x => x.id === to);
        lines.push(`May become ${f?.label || f?.name || to}${link.trigger ? ` if: ${link.trigger}` : ''}`);
    }
    const past = [...new Set((rec.formHistory || []).map(h => h.from).filter(id => id !== rec.activeFormId))]
        .map(id => rec.forms.find(f => f.id === id)?.label)
        .filter(Boolean);
    if (past.length) lines.push(`Formerly: ${past.join(', ')}`);
    return lines;
}

/** Compact NPC state for the Clerk (forms + swap triggers + current entries). */
export function clerkNpcStateView(rec) {
    if (!rec) return null;
    const forms = hasMultipleForms(rec) ? rec.forms.map(f => f.label) : [];
    const swaps = reachableLinks(rec).map(({ link, to }) => ({
        toForm: rec.forms.find(f => f.id === to)?.label || to,
        trigger: link.trigger,
    }));
    const current = (rec.current || []).map(c => ({ id: c.id, aspect: c.aspect, text: c.text, duration: c.duration }));
    if (!forms.length && !current.length) return null;
    return {
        name: rec.name,
        ...(forms.length ? { activeForm: getActiveForm(rec)?.label || rec.name, forms, possibleSwaps: swaps } : {}),
        ...(current.length ? { current } : {}),
    };
}

/** Prompt for the "fit to story" adaptation after a swap. */
export function buildFormFitMessages({ rec, fromForm, toForm, link, reason = '', transcript = '' }) {
    const sys = [
        'You are the GameFramework Form Adapter. A character has just changed into another FORM of themselves (transformation, corruption/cleansing, time-skip, alternate self).',
        'The target form below was authored separately. Adapt it so it is consistent with what actually happened in THIS story: keep the target form\'s identity, look and personality, but carry over relevant memories, relationships, injuries and events, and adjust background/agenda/whereToFind to the current situation.',
        'Output ONLY valid JSON with ONLY the fields you changed (omitted fields keep the authored value), plus optional "currentRemove": [ids of current-state entries that no longer apply after the change] and "summary": "one sentence".',
        'Possible keys: role, whereToFind, appearance, voice, personality, background, alignment, agenda, notes, currentRemove, summary.',
    ].join('\n');
    const user = [
        `# CHARACTER: ${rec?.name || ''}`,
        `# FROM FORM: ${fromForm?.label || ''}\n${JSON.stringify(pickFormFields(fromForm || {}), null, 1)}`,
        `# TO FORM (authored): ${toForm?.label || ''}\n${JSON.stringify(pickFormFields(toForm || {}), null, 1)}`,
        `# TRANSITION TRIGGER: ${link?.trigger || '(manual)'}\n# WHAT HAPPENED: ${reason || '(not specified)'}`,
        `# SHARED STATE\n${JSON.stringify({ innerCircle: rec?.innerCircle || [], readOnPc: rec?.readOnPc || '', current: rec?.current || [] }, null, 1)}`,
        transcript ? `# RECENT STORY\n${String(transcript).slice(-6000)}` : '',
    ].filter(Boolean).join('\n\n');
    return [
        { role: 'system', content: sys },
        { role: 'user', content: user },
    ];
}

/** Extracts the trigger text a card wrote for becoming `targetName` ("Transformation into X: ..."). */
export function suggestTriggerFromNotes(notesList = [], targetNames = []) {
    const names = targetNames.map(n => String(n || '').toLowerCase()).filter(Boolean);
    for (const notes of notesList) {
        for (const line of String(notes || '').split('\n')) {
            const m = line.match(/^\s*(?:transformation|transformed|change|conversion|corruption|cleansing)\s+(?:into|to)\s+([^:]+):\s*(.+)$/i);
            if (m && names.some(n => m[1].toLowerCase().includes(n) || n.includes(m[1].trim().toLowerCase()))) {
                return m[2].trim();
            }
        }
    }
    return '';
}
