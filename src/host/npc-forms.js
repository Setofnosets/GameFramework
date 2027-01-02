/**
 * Host orchestration for NPC forms & current-state layer (Roadmap step 2).
 * - Manual swaps, add/remove forms, link editing (chat copy + Library form groups).
 * - "Fit to story" adaptation after a swap whose link mode is 'fit' (LLM call),
 *   run right after manual swaps and after every Clerk turn that triggered one.
 */

import { stripDialogueColors } from '../core/entities/dialogue-color.js';
import { getContext, sendLlmRequest, name1 } from './st.js';
import {
    buildFormFitMessages,
    reachableLinks,
    ensureForms,
} from '../core/entities/npc-forms.js';
import { parseClerkResponse } from '../modules/clerk-protocol.js';
import { libraryRecordToForm } from '../core/entities/form-groups.js';
import { saveLibraryFormLink, deleteLibraryFormLinkBetween, getLibraryCharacter } from './character-library.js';

function refresh(runtime) {
    (runtime.refreshUi || runtime.refreshAllUi)?.call(runtime);
}

/** Records a user-trusted NPC delta that survives swipes and works in empty chats. */
export function recordNpcDelta(runtime, delta, summary) {
    const entry = runtime.store.recordUserEdit?.('npcs', { delta, summary });
    if (!entry) throw new Error('No active chat.');
    refresh(runtime);
    return entry;
}

function npc(runtime, key) {
    const rec = runtime.store.getState('npcs')?.records?.[key];
    return rec ? ensureForms(JSON.parse(JSON.stringify(rec))) : null;
}

function profileFor(runtime) {
    const cfg = runtime.getConfig?.() || {};
    return cfg.workers?.overrides?.cardParser || cfg.workers?.defaultClerkProfileId || '';
}

function recentTranscript(turns = 8) {
    const chat = getContext()?.chat || [];
    const user = String(name1 || '').trim() || 'User';
    return chat.slice(-turns)
        .map(m => `${m.is_user ? user : (m.name || 'Narrator')}: ${stripDialogueColors(m.mes || '').replace(/<think>[\s\S]*?<\/think>/gi, '').slice(0, 1500)}`)
        .join('\n\n');
}

/**
 * Manual swap (any form is allowed; the user is in charge).
 * Runs the fit-to-story pass immediately when the link used has mode 'fit'.
 */
export async function swapNpcForm(runtime, key, toFormId, { reason = '', runFit = true } = {}) {
    const before = npc(runtime, key);
    if (!before) throw new Error('NPC not found');
    recordNpcDelta(runtime, { swapForm: [{ key, toForm: toFormId, reason: reason || 'Manual swap' }] }, `Form swap: ${before.name}`);
    const after = npc(runtime, key);
    if (runFit && after?.pendingFit) {
        return runPendingFormFits(runtime, { keys: [key] });
    }
    return { fitted: [], failed: [] };
}

/**
 * Adds a form to a chat NPC from a Library record (e.g. just imported from a card),
 * linking it from `fromFormId`. Also saves the link to the Library form group when
 * both ends are Library characters.
 */
export function addFormFromLibrary(runtime, key, libRecord, { fromFormId = '', link = {}, editedFields = null } = {}) {
    const rec = npc(runtime, key);
    if (!rec) throw new Error('NPC not found');
    const form = libraryRecordToForm(libRecord);
    if (editedFields) Object.assign(form, editedFields, { id: libRecord.id, libraryId: libRecord.id, label: editedFields.name || form.label });
    const from = fromFormId || rec.activeFormId;
    const fullLink = { ...link, from, to: form.id };
    recordNpcDelta(runtime, { addForm: [{ key, form, link: fullLink }] }, `Added form ${form.label} to ${rec.name}`);

    const fromForm = rec.forms.find(f => f.id === from);
    let libraryLinked = false;
    if (fromForm?.libraryId && getLibraryCharacter(fromForm.libraryId)) {
        saveLibraryFormLink({ ...fullLink, from: fromForm.libraryId, to: libRecord.id });
        libraryLinked = true;
    }
    return { form, libraryLinked };
}

/** Saves a link on the chat copy and mirrors it into the Library when possible. */
export function saveFormLink(runtime, key, link, { mirrorToLibrary = true } = {}) {
    const rec = npc(runtime, key);
    if (!rec) throw new Error('NPC not found');
    recordNpcDelta(runtime, { upsertLink: [{ key, link }] }, `Form link saved on ${rec.name}`);
    if (!mirrorToLibrary) return false;
    const a = rec.forms.find(f => f.id === link.from);
    const b = rec.forms.find(f => f.id === link.to);
    if (a?.libraryId && b?.libraryId && getLibraryCharacter(a.libraryId) && getLibraryCharacter(b.libraryId)) {
        saveLibraryFormLink({ ...link, from: a.libraryId, to: b.libraryId });
        return true;
    }
    return false;
}

export function deleteFormLink(runtime, key, linkId, { alsoLibrary = true } = {}) {
    const rec = npc(runtime, key);
    if (!rec) return;
    const link = rec.formLinks.find(l => l.id === linkId);
    recordNpcDelta(runtime, { removeLink: [{ key, linkId }] }, `Form link removed on ${rec.name}`);
    if (!alsoLibrary || !link) return;
    const a = rec.forms.find(f => f.id === link.from)?.libraryId;
    const b = rec.forms.find(f => f.id === link.to)?.libraryId;
    if (a && b) deleteLibraryFormLinkBetween(a, b);
}

/**
 * Runs the "fit to story" adaptation for every NPC with a pendingFit (or only `keys`).
 * Failures clear the flag (so they don't retry every turn) and are reported.
 */
export async function runPendingFormFits(runtime, { keys = null, signal = null } = {}) {
    const records = runtime.store.getState('npcs')?.records || {};
    const todo = Object.entries(records).filter(([k, r]) => r?.pendingFit && (!keys || keys.includes(k)));
    const fitted = [];
    const failed = [];
    for (const [key, raw] of todo) {
        const rec = ensureForms(JSON.parse(JSON.stringify(raw)));
        const pf = rec.pendingFit;
        const toForm = rec.forms.find(f => f.id === pf.formId);
        const fromForm = rec.forms.find(f => f.id === pf.fromId);
        const link = rec.formLinks.find(l => l.id === pf.linkId) || null;
        try {
            const messages = buildFormFitMessages({ rec, fromForm, toForm, link, reason: pf.reason, transcript: recentTranscript() });
            runtime.clerk?.logPrompt?.(`form_fit (${rec.name})`, messages);
            const out = await sendLlmRequest({
                profileId: profileFor(runtime),
                messages,
                maxTokens: Math.max(2000, Number(runtime.getConfig?.()?.workers?.maxTokens) || 3000),
                signal,
            });
            const parsed = parseClerkResponse(out);
            if (!parsed.ok) throw new Error(parsed.parseError || 'Unparseable response');
            const { currentRemove, summary, ...fields } = parsed.updates || {};
            recordNpcDelta(runtime, {
                setFormFields: [{ key, formId: pf.formId, fields, currentRemove: Array.isArray(currentRemove) ? currentRemove : [] }],
                clearPendingFit: [{ key }],
            }, `Fit ${toForm?.label || rec.name} to story${summary ? `: ${summary}` : ''}`);
            fitted.push({ key, name: rec.name, summary: String(summary || '') });
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            recordNpcDelta(runtime, { clearPendingFit: [{ key }] }, `Fit skipped for ${rec.name}`);
            failed.push({ key, name: rec.name, error: String(err?.message || err) });
        }
    }
    if (typeof window !== 'undefined') {
        for (const f of fitted) window.toastr?.info?.(`${f.name}: form adapted to the story${f.summary ? ` — ${f.summary}` : ''}`, 'GameFramework');
        for (const f of failed) window.toastr?.warning?.(`${f.name}: swapped as-is (fit failed: ${f.error})`, 'GameFramework');
    }
    return { fitted, failed };
}

/** Links reachable from the active form, labelled for UI buttons. */
export function swapOptions(rec) {
    const r = ensureForms(JSON.parse(JSON.stringify(rec)));
    const reachable = new Map(reachableLinks(r).map(x => [x.to, x.link]));
    return r.forms
        .filter(f => f.id !== r.activeFormId)
        .map(f => ({ form: f, link: reachable.get(f.id) || null }));
}
