/**
 * Host orchestration for SillyTavern card → Library → chat NPC Bank imports (Roadmap step 1).
 * - Lists/hydrates saved ST cards, parses them (heuristic + optional LLM fill/condense),
 *   caches the as-is parse in the global Character Library, and adds a chat copy.
 * - "Fit into story" adapts the Library parse to the current chat (chat copy only).
 * - Optional merge of a card's embedded character_book into a World Info book.
 */

import {
    getContext,
    sendLlmRequest,
    hydrateCharacterCard,
    name1,
    world_names,
    loadWorldInfo,
    saveWorldInfo,
    createNewWorldInfo,
    createWorldInfoEntry,
} from './st.js';
import {
    buildHeuristicDraft,
    buildCardParseMessages,
    parseCardParseResponse,
    mergeCardDraft,
    buildCardSourceText,
    normalizeStCard,
    cardBookToLoreEntries,
    resolveCardMacros,
} from '../core/entities/card-import.js';
import { libraryRecordToNpcRecord } from '../core/entities/character-library.js';
import { listLibraryCharacters, saveCharacterToLibrary, getFormGroupFor } from './character-library.js';
import { buildFormsFromGroup } from '../core/entities/form-groups.js';
import { FORM_FIELDS, normalizeForm, ensureForms } from '../core/entities/npc-forms.js';
import { whoIs } from '../core/entities/names.js';
import { createNpcRecord } from '../modules/npcs.js';
import { aiSectionSpecForConfig } from '../core/entities/card-sections.js';
import { gatherStoryContext } from './story-context.js';
import { applyPortraitLook, portraitOptions } from './portrait-look.js';

/** Card sections the importer AI should fill (visible ones, in the user's order). */
function sectionSpecFor(runtime) {
    return aiSectionSpecForConfig(runtime.getConfig?.() || {});
}

function userLabel() {
    return String(name1 || '').trim() || '{{user}}';
}

function cardParserProfile(runtime) {
    const cfg = runtime.getConfig?.() || {};
    return cfg.workers?.overrides?.cardParser || cfg.workers?.defaultClerkProfileId || '';
}

/** Lists saved ST cards (shallow entries are fine for the picker). */
export function listPickerCards() {
    const chars = Array.isArray(getContext()?.characters) ? getContext().characters : [];
    return chars
        .filter(c => c && typeof c === 'object' && c.name)
        .map(c => {
            const n = normalizeStCard(c);
            return {
                name: n.name,
                avatar: n.avatar,
                tags: n.tags,
                blurb: (n.description || n.creator_notes || '').replace(/\{\{char\}\}/gi, n.name).replace(/<[^>]+>/g, '').slice(0, 160),
            };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** Returns the full raw card for an avatar, hydrating shallow entries on demand. */
export async function loadFullCard(avatar) {
    const chars = Array.isArray(getContext()?.characters) ? getContext().characters : [];
    const local = chars.find(c => c?.avatar === avatar) || null;
    const n = local ? normalizeStCard(local) : null;
    const isShallow = !local || local.shallow === true || (!n.description && !n.personality && !n.first_mes);
    if (!isShallow) return local;
    const hydrated = await hydrateCharacterCard(avatar);
    return hydrated || local;
}

export function findLibraryEntryForCard(card) {
    const n = normalizeStCard(card);
    const list = listLibraryCharacters();
    if (n.avatar) return list.find(r => r.sourceCard?.avatar === n.avatar) || null;
    // File-imported cards have no ST avatar: match by content fingerprint (names can repeat across forms).
    const byFp = list.find(r => r.sourceCard && !r.sourceCard.avatar && r.sourceCard.fingerprint === n.fingerprint);
    if (byFp) return byFp;
    // Older file imports (no fingerprint): same card name AND same description opening.
    const name = n.name.toLowerCase();
    const opening = resolveCardMacros(n.description, n.name, userLabel()).replace(/\s+/g, ' ').trim().slice(0, 300);
    return list.find(r => r.sourceCard && !r.sourceCard.avatar && !r.sourceCard.fingerprint
        && String(r.sourceCard.name || '').toLowerCase() === name
        && opening && String(r.sourceText || '').replace(/\s+/g, ' ').includes(opening)) || null;
}

function contextForFit(runtime) {
    const world = runtime.store?.getState?.('world') || {};
    const factions = Object.values(runtime.store?.getState?.('factions')?.factions || {})
        .map(f => ({ name: f.name, description: f.description || f.summary || '' }));
    const knownNpcs = Object.values(runtime.store?.getState?.('npcs')?.records || {})
        .map(r => ({ name: r.name, role: r.role, whereToFind: r.whereToFind }));
    return { world, factions, knownNpcs };
}

async function runParseCall(runtime, messages, jobLabel, { signal = null, spec = null, maxTokens = 0 } = {}) {
    runtime.clerk?.logPrompt?.(jobLabel, messages);
    const raw = await sendLlmRequest({
        profileId: cardParserProfile(runtime),
        messages,
        maxTokens: Math.max(3000, maxTokens, Number(runtime.getConfig?.()?.workers?.maxTokens) || 4000),
        signal,
    });
    return parseCardParseResponse(raw, { sectionIds: spec?.ids || [], sectionTypes: spec?.types || {} });
}

/**
 * As-is parse. Returns { draft, heuristic, aiUsed, aiError }.
 * draft = NPC-shaped fields (+ exampleLines, notes, species, aliases).
 */
export async function parseCardAsIs(runtime, rawCard, { useAi = true, signal = null } = {}) {
    const userName = userLabel();
    const heuristic = buildHeuristicDraft(rawCard, { userName });
    if (!useAi) return { draft: mergeCardDraft(heuristic, null), heuristic, aiUsed: false, aiError: null };
    try {
        const spec = sectionSpecFor(runtime);
        const messages = buildCardParseMessages({ card: rawCard, heuristic, mode: 'as_is', userName, sectionSpec: spec });
        const llm = await runParseCall(runtime, messages, `card_import (${heuristic.fields.name})`, { signal, spec });
        if (!llm.ok) return { draft: mergeCardDraft(heuristic, null), heuristic, aiUsed: false, aiError: llm.error };
        return { draft: mergeCardDraft(heuristic, llm), heuristic, aiUsed: true, aiError: null };
    } catch (err) {
        if (err?.name === 'AbortError') throw err;
        return { draft: mergeCardDraft(heuristic, null), heuristic, aiUsed: false, aiError: String(err?.message || err) };
    }
}

/** Full-size picture of a card: the file it was loaded from, or SillyTavern's own copy. */
export function cardPortraitSrc(rawCard, { fromFile = false, filePortrait = '' } = {}) {
    // A card file can name an avatar that belongs to someone else here, so only its own picture counts.
    if (fromFile) return filePortrait;
    const { avatar } = normalizeStCard(rawCard || {});
    return avatar ? `/characters/${encodeURIComponent(avatar)}` : '';
}

/** Blends the card's picture into a draft's appearance. Returns { draft, portraitLook }. */
export async function applyPortraitToDraft(runtime, draft, { src = '', rawCard = null, signal = null } = {}) {
    const r = await applyPortraitLook(draft, {
        ...portraitOptions(runtime.getConfig?.(), true, cardParserProfile(runtime)),
        src,
        sourceText: rawCard ? resolveCardMacros(normalizeStCard(rawCard).description, draft.name, userLabel()) : '',
        signal,
        log: (label, messages) => runtime.clerk?.logPrompt?.(label, messages),
    });
    return { draft: r.fields, portraitLook: r.portraitLook };
}

/**
 * Fit-into-story adaptation of an existing as-is draft. Always uses the LLM.
 * `maxTokens` raises the usual limit; `jobLabel` names the call in the prompt log.
 * Returns { draft, storyHook, aiError }.
 */
export async function adaptDraftToStory(runtime, { rawCard = null, baseDraft, sourceText = '', steeringNote = '', signal = null, maxTokens = 0, jobLabel = '' }) {
    const userName = userLabel();
    const { world, factions, knownNpcs } = contextForFit(runtime);
    const spec = sectionSpecFor(runtime);
    const heuristic = rawCard ? buildHeuristicDraft(rawCard, { userName }) : { fields: baseDraft, greetings: [], overCap: [], missing: [], rawExamples: '', creatorNotes: '' };
    const messages = buildCardParseMessages({
        card: rawCard,
        heuristic,
        draftFields: baseDraft,
        sourceText,
        mode: 'fit',
        steeringNote,
        userName,
        world,
        factions,
        knownNpcs: knownNpcs.filter(n => n.name?.toLowerCase() !== String(baseDraft?.name || '').toLowerCase()),
        storyContext: gatherStoryContext(runtime, { exclude: baseDraft?.name || '' }),
        sectionSpec: spec,
    });
    try {
        const llm = await runParseCall(runtime, messages, jobLabel || `card_fit (${baseDraft?.name || 'npc'})`, { signal, spec, maxTokens });
        if (!llm.ok) return { draft: { ...baseDraft }, storyHook: '', aiError: llm.error };
        const draft = mergeCardDraft({ fields: baseDraft }, llm, { mode: 'fit' });
        return { draft, storyHook: draft.storyHook || '', aiError: null };
    } catch (err) {
        if (err?.name === 'AbortError') throw err;
        return { draft: { ...baseDraft }, storyHook: '', aiError: String(err?.message || err) };
    }
}

/** Saves (or refreshes) the as-is parse in the Library. */
export async function saveDraftToLibrary(rawCard, draft, { portraitSrc = '' } = {}) {
    const n = normalizeStCard(rawCard || {});
    const existing = rawCard ? findLibraryEntryForCard(rawCard) : null;
    const portrait = portraitSrc || (n.avatar ? `/characters/${encodeURIComponent(n.avatar)}` : '');
    const record = {
        ...draft,
        portrait,
        sourceCard: { avatar: n.avatar, name: n.name, fingerprint: n.avatar ? '' : n.fingerprint },
        sourceText: rawCard ? buildCardSourceText(rawCard, { userName: userLabel() }) : (existing?.sourceText || ''),
        tags: n.tags || [],
    };
    delete record.storyHook;
    return saveCharacterToLibrary(record, {
        overwriteId: existing?.id || '',
        // data: URLs (PNG file imports) get persisted as uploaded thumbnails.
        portraitSrc: portrait.startsWith('data:') ? portrait : undefined,
    });
}

/** Library form group (other forms of the same character) for a Library record, if any. */
export function formGroupInfo(libRecord) {
    if (!libRecord?.id) return null;
    const group = getFormGroupFor(libRecord.id);
    if (!group) return null;
    const all = listLibraryCharacters();
    const members = group.members.map(id => all.find(r => r.id === id)).filter(Boolean);
    return members.length > 1 ? { group, members } : null;
}

/**
 * Builds a chat NPC record from a draft and its Library entry.
 * When the Library links this character to other forms, the whole group comes along;
 * `startFormId` picks which form is active (the draft always fills its own form).
 */
export function draftToNpcInput(draft, libRecord, mode = 'as_is', { startFormId = '', includeGroup = true } = {}) {
    const base = libRecord ? libraryRecordToNpcRecord(libRecord) : {};
    const merged = { ...base, ...draft };
    merged.portrait = draft.portrait || base.portrait || '';
    merged.sourceCard = {
        avatar: libRecord?.sourceCard?.avatar || '',
        name: libRecord?.sourceCard?.name || draft.name,
        mode,
        libraryId: libRecord?.id || '',
    };
    // A fit-to-story hook becomes the NPC's one-line roster hook.
    if (!merged.hook && draft.storyHook) merged.hook = String(draft.storyHook);
    delete merged.storyHook;
    delete merged.sourceText;

    const info = includeGroup ? formGroupInfo(libRecord) : null;
    if (info) {
        const g = buildFormsFromGroup(info.group, info.members, libRecord.id);
        if (g) {
            // The previewed (possibly story-fitted) draft is this card's form.
            const own = normalizeForm({ ...merged, id: libRecord.id, label: draft.name || libRecord.name, libraryId: libRecord.id });
            g.forms = g.forms.map(f => (f.id === libRecord.id ? own : f));
            const start = g.forms.find(f => f.id === startFormId) || own;
            merged.forms = g.forms;
            merged.formLinks = g.formLinks;
            merged.activeFormId = start.id;
            if (start.id !== own.id) {
                for (const f of FORM_FIELDS) merged[f] = JSON.parse(JSON.stringify(start[f]));
            }
        }
    }
    return merged;
}

/** Finds the chat NPC that already holds a Library character as one of its forms. */
export function findNpcKeyForLibrary(records = {}, libraryId = '') {
    if (!libraryId) return null;
    for (const [k, r] of Object.entries(records)) {
        if (r?.sourceCard?.libraryId === libraryId) return k;
        if (Array.isArray(r?.forms) && r.forms.some(f => f.libraryId === libraryId || f.id === libraryId)) return k;
    }
    return null;
}

/**
 * Imports are user edits that must survive swipes and work in chats with no messages yet,
 * so they go through the store's message-independent user-edit journal.
 */
function recordImport(runtime, delta, summary) {
    const entry = runtime.store.recordUserEdit?.('npcs', { delta, summary });
    if (!entry) throw new Error('No active chat to import into.');
}

/**
 * Adds (or overwrites) the NPC in the current chat's bank via a user-sourced store entry.
 * Returns { key, overwritten }.
 */
export function commitNpcToChat(runtime, npcInput, { overwrite = false } = {}) {
    const state = runtime.store.getState('npcs') || { records: {} };
    const libId = npcInput.sourceCard?.libraryId || '';
    const formOwner = findNpcKeyForLibrary(state.records || {}, libId);
    const existingKey = formOwner || whoIs(state.records || {}, npcInput.name);
    if (existingKey) {
        const prevRec = state.records[existingKey];
        const isOtherForm = Boolean(formOwner && prevRec.activeFormId && prevRec.activeFormId !== libId && !npcInput.forms);
        if (!overwrite) return { key: existingKey, overwritten: false, conflict: true, existingName: prevRec.name, isOtherForm };
        const prev = ensureForms(JSON.parse(JSON.stringify(prevRec)));
        let rec;
        if (isOtherForm) {
            // Re-importing an inactive form: refresh only that form's snapshot.
            rec = { ...prev };
            const own = normalizeForm({ ...npcInput, id: libId, label: npcInput.name, libraryId: libId });
            rec.forms = prev.forms.map(f => (f.id === libId ? own : f));
        } else {
            const fresh = createNpcRecord(npcInput, prev.lastSeenSeq || 0);
            // The color they already speak in here stays.
            rec = { ...fresh, dialogueColor: prev.dialogueColor || fresh.dialogueColor, history: prev.history || [] };
            if (!npcInput.forms && prev.forms.length > 1) {
                // Single-card re-import of the active form: keep the other forms and links.
                rec.forms = prev.forms.map(f => (f.id === prev.activeFormId ? normalizeForm({ ...npcInput, id: f.id, label: npcInput.name, libraryId: f.libraryId }) : f));
                rec.activeFormId = prev.activeFormId;
                rec.formLinks = prev.formLinks;
                rec.formHistory = prev.formHistory;
            }
            rec.current = prev.current || [];
        }
        // Keep campaign state the user already built up unless the draft provides it.
        for (const k of ['readOnPc', 'agenda', 'innerCircle']) {
            const v = rec[k];
            if (Array.isArray(v) ? !v.length : !String(v || '').trim()) rec[k] = prev[k];
        }
        recordImport(runtime, { importRecords: { [existingKey]: rec }, importMode: 'merge' }, `Re-imported NPC ${npcInput.name} from card`);
        runtime.refreshUi?.();
        return { key: existingKey, overwritten: true, conflict: false };
    }
    recordImport(runtime, { create: [npcInput] }, `Imported NPC ${npcInput.name} from card`);
    runtime.refreshUi?.();
    const after = runtime.store.getState('npcs') || { records: {} };
    return { key: whoIs(after.records || {}, npcInput.name), overwritten: false, conflict: false };
}

/**
 * Writes a card's embedded character_book into a World Info book named "<Name> (Card Lore)".
 * Existing entries from the same card are updated in place (matched by gfCardEntry marker).
 */
export async function importCardLorebook(rawCard) {
    const n = normalizeStCard(rawCard);
    const entries = cardBookToLoreEntries(n.character_book);
    if (!entries.length) return { ok: false, error: 'Card has no embedded lorebook entries.' };
    const bookName = `${n.name} (Card Lore)`;
    let data = null;
    if (Array.isArray(world_names) && world_names.includes(bookName)) data = await loadWorldInfo(bookName);
    if (!data) {
        await createNewWorldInfo(bookName, { interactive: false });
        data = await loadWorldInfo(bookName);
    }
    if (!data) return { ok: false, error: `Could not open lorebook ${bookName}` };
    data.entries = data.entries || {};
    const byMarker = new Map();
    for (const e of Object.values(data.entries)) {
        if (e?.extensions?.gfCardEntry) byMarker.set(e.extensions.gfCardEntry, e);
    }
    let written = 0;
    entries.forEach((le, i) => {
        const marker = `${n.avatar || n.name}#${i}`;
        const entry = byMarker.get(marker) || createWorldInfoEntry(bookName, data);
        entry.comment = le.title;
        entry.key = le.keys;
        entry.keysecondary = le.secondaryKeys;
        // {{char}} would resolve to whichever card is active in the chat, not this one.
        entry.content = le.content.replace(/\{\{char\}\}|<BOT>/gi, n.name);
        entry.constant = le.constant;
        entry.disable = !le.enabled;
        entry.extensions = { ...(entry.extensions || {}), gfCardEntry: marker };
        written++;
    });
    await saveWorldInfo(bookName, data, true);
    return { ok: true, bookName, written };
}
