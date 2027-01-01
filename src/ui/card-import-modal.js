/**
 * "Import from SillyTavern" picker (Roadmap step 1).
 * Lists saved ST cards (or a single card loaded from a .png/.json file), then:
 *   Import as is   → heuristic + optional AI parse, cached in the Library, copied into this chat.
 *   Fit into story → adapts the Library parse to this chat (optional steering note).
 * Both paths show an editable preview before anything is saved.
 */

import {
    listPickerCards,
    loadFullCard,
    findLibraryEntryForCard,
    parseCardAsIs,
    adaptDraftToStory,
    applyPortraitToDraft,
    cardPortraitSrc,
    saveDraftToLibrary,
    draftToNpcInput,
    commitNpcToChat,
    importCardLorebook,
    formGroupInfo,
} from '../host/card-importer.js';
import { portraitLookNote } from '../host/portrait-look.js';
import { portraitToggleHtml } from './portrait-thumb.js';
import { addFormFromLibrary } from '../host/npc-forms.js';
import { suggestTriggerFromNotes } from '../core/entities/npc-forms.js';
import { normalizeStCard, cardBookToLoreEntries, extractCardFromPng, looksLikeStCard } from '../core/entities/card-import.js';
import { libraryRecordToNpcRecord } from '../core/entities/character-library.js';
import { resolveSectionLayout } from '../core/entities/card-sections.js';
import { sectionInputsHtml, readSectionInputs, mergeSectionInputs } from './card-sections-ui.js';
import { confirmDialog } from './dialogs.js';

function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

const PREVIEW_FIELDS = [
    ['name', 'Name', 'text'],
    ['aliases', 'Aliases (1 per line)', 'list'],
    ['age', 'Age', 'text'],
    ['sex', 'Sex', 'text'],
    ['orientation', 'Orientation', 'text'],
    ['species', 'Species', 'text'],
    ['gender', 'Gender', 'text'],
    ['role', 'Role', 'text'],
    ['whereToFind', 'Where to Find Them', 'text'],
    ['appearance', 'Appearance', 'longtext'],
    ['imageTags', 'Image Tags', 'text'],
    ['voice', 'Voice', 'longtext'],
    ['personality', 'Personality', 'longtext'],
    ['background', 'Background', 'longtext'],
    ['innerCircle', 'Inner Circle (1 per line)', 'list'],
    ['agenda', 'Agenda', 'text'],
    ['secrets', 'Secrets (1 per line)', 'list'],
    ['notes', 'Notes / Other', 'longtext'],
    ['exampleLines', 'Example Lines (1 per line, injected only while on screen)', 'list'],
];

function thumbUrl(avatar) {
    return avatar ? `/thumbnail?type=avatar&file=${encodeURIComponent(avatar)}` : '';
}

/**
 * @param {object} runtime
 * @param {object} [opts]
 * @param {object} [opts.fileCard] raw card loaded from a file (skips the list)
 * @param {string} [opts.filePortrait] data: URL of the PNG the card came from
 * @param {Function} [opts.onDone] called with the chat NPC key after a successful import
 * @param {object} [opts.asFormOf] { key, rec } — add the card as another form of this chat NPC
 */
export function openCardImportModal(runtime, { fileCard = null, filePortrait = '', onDone = null, asFormOf = null } = {}) {
    document.getElementById('gf-card-import-modal')?.remove();
    const backdrop = document.createElement('div');
    backdrop.id = 'gf-card-import-modal';
    backdrop.className = 'gf-modal-backdrop';
    backdrop.style.zIndex = '9900';
    backdrop.innerHTML = `
        <div class="gf-modal gf-card-import" style="max-width:980px;width:96vw;">
            <div class="gf-modal-header">
                <h3>Import Character Card</h3>
                <button type="button" class="gf-btn gf-modal-close" title="Close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </div>
            <div class="gf-modal-body"></div>
        </div>`;
    const body = backdrop.querySelector('.gf-modal-body');
    const close = () => { abort?.abort(); backdrop.remove(); };
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
    backdrop.querySelector('.gf-modal-close').addEventListener('click', close);
    document.body.appendChild(backdrop);

    const cards = fileCard ? [] : listPickerCards();
    let search = '';
    let selected = fileCard ? { name: normalizeStCard(fileCard).name, avatar: '', file: true } : null;
    let fullCard = fileCard || null;
    let mode = 'as_is';
    let steering = '';
    let useAi = true;
    let usePortrait = false;
    let reparse = false;
    let withLore = false;
    let startFormId = '';
    const formLink = { fromFormId: asFormOf?.rec?.activeFormId || '', trigger: '', direction: 'one_way', mode: 'as_is', steer: false, touched: false };
    let busy = false;
    let status = '';
    let draft = null;
    let libEntry = null;
    let abort = null;

    const portraitSrc = () => cardPortraitSrc(fullCard, { fromFile: Boolean(selected?.file), filePortrait });
    const libFor = (card) => (card ? findLibraryEntryForCard(card) : null);

    function listHtml() {
        if (fileCard) return `<div class="gf-muted-sm">Loaded from file.</div>`;
        const q = search.toLowerCase();
        const filtered = cards.filter(c => !q || c.name.toLowerCase().includes(q) || c.tags.some(t => t.toLowerCase().includes(q)));
        if (!filtered.length) return '<div class="gf-muted">No matching cards.</div>';
        return filtered.slice(0, 400).map(c => {
            const inLib = Boolean(findLibraryEntryForCard({ avatar: c.avatar, name: c.name }));
            return `
            <button type="button" class="gf-card-pick ${selected?.avatar === c.avatar ? 'is-selected' : ''}" data-avatar="${esc(c.avatar)}" title="${esc(c.blurb)}">
                <img loading="lazy" src="${esc(thumbUrl(c.avatar))}" alt="" onerror="this.style.visibility='hidden'">
                <span class="gf-card-pick-name">${esc(c.name)}</span>
                ${inLib ? '<span class="gf-badge" title="Already parsed into the Character Library"><i class="fa-solid fa-book" aria-hidden="true"></i></span>' : ''}
            </button>`;
        }).join('');
    }

    function optionsHtml() {
        if (!selected) return '<div class="gf-muted">Pick a card on the left.</div>';
        const loreCount = fullCard ? cardBookToLoreEntries(normalizeStCard(fullCard).character_book).length : 0;
        libEntry = fullCard ? libFor(fullCard) : null;
        return `
            <div class="gf-card-import-head">
                ${selected.avatar ? `<img src="${esc(thumbUrl(selected.avatar))}" alt="">` : (filePortrait ? `<img src="${esc(filePortrait)}" alt="">` : '')}
                <div>
                    <strong>${esc(selected.name)}</strong>
                    <div class="gf-muted-sm">${libEntry ? `In Library (parsed ${new Date(libEntry.updatedAt).toLocaleDateString()})` : 'Not yet in Library'}</div>
                </div>
            </div>
            ${asFormOf ? `
            <div class="gf-card" style="margin-bottom:8px;">Adding as another <b>form</b> of <b>${esc(asFormOf.rec.name)}</b>. The card is stored as authored; it can be fitted to the story when the swap happens.</div>` : `
            <div class="gf-form-row">
                <label class="gf-toggle-row"><input type="radio" name="gf-ci-mode" value="as_is" ${mode === 'as_is' ? 'checked' : ''}> <span><b>Import as is</b> — keep the card's own setting and facts.</span></label>
                <label class="gf-toggle-row"><input type="radio" name="gf-ci-mode" value="fit" ${mode === 'fit' ? 'checked' : ''}> <span><b>Fit into story</b> — adapt setting references and generate a story hook for this chat.</span></label>
            </div>`}
            ${groupHtml()}
            ${mode === 'fit' ? `
                <label>Direction for the AI (optional)
                    <textarea id="gf-ci-steer" class="gf-input" rows="2" placeholder="e.g. She's the PC's estranged sister and now works for the city guard.">${esc(steering)}</textarea>
                </label>` : ''}
            ${!libEntry || reparse ? `
                <label class="gf-toggle-row"><input id="gf-ci-ai" type="checkbox" ${useAi ? 'checked' : ''}> <span>Use AI to fill gaps & condense long fields${mode === 'fit' ? ' (base parse)' : ''}</span></label>` : ''}
            ${libEntry ? `
                <label class="gf-toggle-row"><input id="gf-ci-reparse" type="checkbox" ${reparse ? 'checked' : ''}> <span>Re-parse the card (otherwise reuse the Library copy)</span></label>` : ''}
            ${!fullCard || portraitSrc() ? portraitToggleHtml({ id: 'gf-ci-portrait', checked: usePortrait }) : ''}
            ${loreCount ? `
                <label class="gf-toggle-row"><input id="gf-ci-lore" type="checkbox" ${withLore ? 'checked' : ''}> <span>Also import the card's embedded lorebook (${loreCount} entries) as a World Info book</span></label>` : ''}
            <div style="display:flex;gap:6px;justify-content:flex-end;margin-top:8px;">
                <button type="button" id="gf-ci-parse" class="gf-btn gf-btn-primary" ${busy || !fullCard ? 'disabled' : ''}>${busy ? 'Working…' : (fullCard ? 'Parse & Preview' : 'Loading card…')}</button>
            </div>`;
    }

    function groupHtml() {
        if (asFormOf || !libEntry) return '';
        const info = formGroupInfo(libEntry);
        if (!info) return '';
        if (!info.members.some(m => m.id === startFormId)) startFormId = libEntry.id;
        const nameOf = (id) => info.members.find(m => m.id === id)?.name || id;
        const links = info.group.links.map(l => `${esc(nameOf(l.from))} ${l.direction === 'two_way' ? '⇄' : '→'} ${esc(nameOf(l.to))}`).join(', ');
        return `
            <div class="gf-card" style="margin-bottom:8px;">
                🔗 Linked forms in the Library: ${links}. All ${info.members.length} forms are imported together.
                <label style="display:flex;gap:6px;align-items:center;margin-top:4px;">Start as
                    <select id="gf-ci-start" class="gf-input" style="width:auto;">${info.members.map(m => `<option value="${esc(m.id)}" ${m.id === startFormId ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>
                </label>
            </div>`;
    }

    function formLinkHtml() {
        const rec = asFormOf.rec;
        if (!formLink.touched && !formLink.trigger) {
            formLink.trigger = suggestTriggerFromNotes(
                [draft?.notes, ...rec.forms.map(f => f.notes)],
                [draft?.name, ...(draft?.aliases || []), ...rec.forms.map(f => f.name)],
            );
        }
        return `
            <div class="gf-card gf-ci-linkbox">
                <b>How does ${esc(rec.name)} become this form?</b>
                <div class="gf-ci-grid" style="margin-top:6px;">
                    <label>From form<select id="gf-ci-lfrom" class="gf-input">${rec.forms.map(f => `<option value="${esc(f.id)}" ${f.id === formLink.fromFormId ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}</select></label>
                    <label>Direction<select id="gf-ci-ldir" class="gf-input">
                        <option value="one_way" ${formLink.direction === 'one_way' ? 'selected' : ''}>One-way (can't go back)</option>
                        <option value="two_way" ${formLink.direction === 'two_way' ? 'selected' : ''}>Reversible</option>
                    </select></label>
                    <label style="grid-column:span 2;">Trigger (what has to happen in the story)
                        <textarea id="gf-ci-ltrig" class="gf-input" rows="3" placeholder="e.g. Captured and converted by the Beast Conversion Program.">${esc(formLink.trigger)}</textarea></label>
                    <label>On swap<select id="gf-ci-lmode" class="gf-input">
                        <option value="as_is" ${formLink.mode === 'as_is' ? 'selected' : ''}>Load the card as-is</option>
                        <option value="fit" ${formLink.mode === 'fit' ? 'selected' : ''}>Fit to story (AI carries over what happened)</option>
                    </select></label>
                    <label class="gf-toggle-row" style="align-self:end;"><input id="gf-ci-lsteer" type="checkbox" ${formLink.steer ? 'checked' : ''}> <span>Let the storyteller steer toward it</span></label>
                </div>
            </div>`;
    }

    function previewHtml() {
        const hook = draft.storyHook ? `<div class="gf-card" style="margin-bottom:8px;"><b>Story hook:</b> ${esc(draft.storyHook)}</div>` : '';
        const fields = PREVIEW_FIELDS.map(([id, label, type]) => {
            const v = Array.isArray(draft[id]) ? draft[id].join('\n') : (draft[id] || '');
            if (type === 'text') {
                return `<label>${esc(label)}<input class="gf-input gf-ci-field" data-field="${id}" data-type="${type}" value="${esc(v)}"></label>`;
            }
            const rows = Math.min(8, Math.max(2, Math.ceil(String(v).length / 90)));
            return `<label style="grid-column:span 2;">${esc(label)}<textarea class="gf-input gf-ci-field" data-field="${id}" data-type="${type}" rows="${rows}">${esc(v)}</textarea></label>`;
        }).join('');
        return `
            <div class="gf-muted-sm" style="margin-bottom:6px;">Review and edit before saving. ${mode === 'fit'
                ? 'The Library keeps the original parse; these adapted fields go into this chat only.'
                : 'Edits are saved to both the Library and this chat.'}</div>
            ${hook}
            ${asFormOf ? formLinkHtml() : ''}
            <div class="gf-ci-grid">${fields}${sectionInputsHtml(resolveSectionLayout(runtime.getConfig?.() || {}, draft), draft.sections, { cls: 'gf-ci-section', allowRemove: false })}</div>
            <div style="display:flex;gap:6px;justify-content:flex-end;margin-top:8px;">
                <button type="button" id="gf-ci-back" class="gf-btn">← Back</button>
                <button type="button" id="gf-ci-commit" class="gf-btn gf-btn-primary" ${busy ? 'disabled' : ''}>${asFormOf ? `Add as Form of ${esc(asFormOf.rec.name)}` : 'Add to Story'}</button>
            </div>`;
    }

    function render() {
        body.innerHTML = `
            <div class="gf-ci-layout ${fileCard ? 'is-file' : ''}">
                ${fileCard ? '' : `
                <div class="gf-ci-list-wrap">
                    <div style="display:flex;gap:4px;">
                        <input id="gf-ci-search" class="gf-input" style="flex:1;min-width:0;" placeholder="Search ${cards.length} cards by name or tag…" value="${esc(search)}">
                        <button type="button" id="gf-ci-file-btn" class="gf-btn" title="Load a card from a .png or .json file"><i class="fa-solid fa-file-lines" aria-hidden="true"></i></button>
                        <input id="gf-ci-file" type="file" accept=".json,.png,application/json,image/png" style="display:none;">
                    </div>
                    <div class="gf-ci-list">${listHtml()}</div>
                </div>`}
                <div class="gf-ci-detail">
                    ${draft ? previewHtml() : optionsHtml()}
                    ${status ? `<div class="gf-muted-sm gf-ci-status">${esc(status)}</div>` : ''}
                </div>
            </div>`;
        bind();
    }

    function readPreview() {
        const next = { ...draft };
        body.querySelectorAll('.gf-ci-field').forEach(el => {
            next[el.dataset.field] = el.dataset.type === 'list'
                ? String(el.value || '').split('\n').map(s => s.trim()).filter(Boolean)
                : String(el.value || '').trim();
        });
        next.sections = mergeSectionInputs(draft.sections, readSectionInputs(body, 'gf-ci-section'));
        return next;
    }

    async function selectCard(avatar) {
        const c = cards.find(x => x.avatar === avatar);
        if (!c) return;
        selected = c;
        filePortrait = '';
        fullCard = null;
        draft = null;
        reparse = false;
        status = '';
        render();
        try {
            fullCard = await loadFullCard(avatar);
            if (!fullCard) status = 'Could not load the full card from SillyTavern.';
        } catch (err) {
            status = `Could not load card: ${err?.message || err}`;
        }
        if (selected === c) render();
    }

    async function doParse() {
        if (!fullCard || busy) return;
        busy = true;
        abort = new AbortController();
        status = '';
        render();
        try {
            let base;
            libEntry = libFor(fullCard);
            if (libEntry && !reparse) {
                base = libraryRecordToNpcRecord(libEntry);
                status = 'Using the Library copy.';
            } else {
                status = useAi ? 'Parsing card with AI…' : 'Parsing card…';
                render();
                const res = await parseCardAsIs(runtime, fullCard, { useAi, signal: abort.signal });
                base = res.draft;
                status = res.aiError ? `AI parse failed (${res.aiError}); showing the local parse.` : (res.aiUsed ? 'Parsed with AI.' : 'Parsed locally.');
                if (mode === 'fit') {
                    // Library always keeps the canonical as-is parse.
                    libEntry = await saveDraftToLibrary(fullCard, base, { portraitSrc: filePortrait });
                }
            }
            let lookNote = '';
            const src = usePortrait ? portraitSrc() : '';
            if (src) {
                const parsedNote = status;
                status = 'Reading the portrait…';
                render();
                const look = await applyPortraitToDraft(runtime, base, { src, rawCard: fullCard, signal: abort.signal });
                base = look.draft;
                lookNote = portraitLookNote(look.portraitLook);
                status = parsedNote;
            }
            if (mode === 'fit') {
                status = 'Adapting to the current story…';
                render();
                const fit = await adaptDraftToStory(runtime, {
                    rawCard: fullCard,
                    baseDraft: base,
                    sourceText: libEntry?.sourceText || '',
                    steeringNote: steering,
                    signal: abort.signal,
                });
                draft = fit.draft;
                status = fit.aiError ? `Story fit failed (${fit.aiError}); showing the unadapted parse.` : 'Adapted to the story.';
            } else {
                draft = { ...base };
            }
            status += lookNote;
        } catch (err) {
            status = err?.name === 'AbortError' ? 'Cancelled.' : `Error: ${err?.message || err}`;
        } finally {
            busy = false;
            abort = null;
            render();
        }
    }

    async function doCommit() {
        if (!draft || busy) return;
        const edited = readPreview();
        if (!edited.name) {
            status = 'Name is required.';
            render();
            return;
        }
        if (asFormOf) readLinkInputs();
        busy = true;
        render();
        try {
            let lib = libFor(fullCard);
            if (mode === 'as_is' || !lib) {
                lib = await saveDraftToLibrary(fullCard, edited, { portraitSrc: filePortrait });
            }
            if (asFormOf) {
                const out = addFormFromLibrary(runtime, asFormOf.key, lib, {
                    fromFormId: formLink.fromFormId,
                    link: { trigger: formLink.trigger, direction: formLink.direction, mode: formLink.mode, steer: formLink.steer },
                    editedFields: edited,
                });
                status = `${out.form.label} added as a form of ${asFormOf.rec.name}.${out.libraryLinked ? ' The link is saved in the Library, so future imports bring both forms.' : ' (Link kept in this chat only: the original form is not in the Library.)'}`;
                window.toastr?.success?.(`${out.form.label} linked as a form`, 'GameFramework');
                draft = null;
                onDone?.(asFormOf.key);
                return;
            }
            const npcInput = draftToNpcInput(edited, lib, mode, { startFormId });
            let res = commitNpcToChat(runtime, npcInput);
            if (res.conflict) {
                const ok = await confirmDialog(res.isOtherForm
                    ? `"${npcInput.name}" is already in this chat as a form of ${res.existingName}. Update that form's dossier with this import?`
                    : `An NPC named "${res.existingName || npcInput.name}" already exists in this chat. Overwrite their dossier with this import? (Edit history, other forms and current state are kept.)`,
                    { title: 'NPC already in this chat', confirmLabel: res.isOtherForm ? 'Update form' : 'Overwrite' });
                if (!ok) {
                    status = 'Saved to the Library; chat NPC left unchanged.';
                    return;
                }
                res = commitNpcToChat(runtime, npcInput, { overwrite: true });
            }
            let loreMsg = '';
            if (withLore) {
                const lr = await importCardLorebook(fullCard).catch(e => ({ ok: false, error: e?.message || String(e) }));
                loreMsg = lr.ok ? ` Lorebook "${lr.bookName}" written (${lr.written} entries) — activate it in World Info to use it.` : ` Lorebook import failed: ${lr.error}`;
            }
            const libMsg = mode === 'fit' ? 'the Library keeps the original card version' : 'saved to the Library';
            status = `${npcInput.name} ${res.overwritten ? 'updated' : 'added'} in this chat; ${libMsg}.${loreMsg}`;
            window.toastr?.success?.(`${npcInput.name} imported`, 'GameFramework');
            draft = null;
            onDone?.(res.key);
        } catch (err) {
            status = `Import failed: ${err?.message || err}`;
        } finally {
            busy = false;
            render();
        }
    }

    function readLinkInputs() {
        const v = (id) => body.querySelector(id);
        if (!v('#gf-ci-ltrig')) return;
        formLink.fromFormId = v('#gf-ci-lfrom').value;
        formLink.direction = v('#gf-ci-ldir').value;
        formLink.trigger = v('#gf-ci-ltrig').value.trim();
        formLink.mode = v('#gf-ci-lmode').value;
        formLink.steer = v('#gf-ci-lsteer').checked;
        formLink.touched = true;
    }

    async function loadFromFile(file) {
        try {
            let card = null;
            let portrait = '';
            if (/\.png$/i.test(file.name) || file.type === 'image/png') {
                card = extractCardFromPng(await file.arrayBuffer());
                portrait = await new Promise((res, rej) => {
                    const r = new FileReader();
                    r.onload = () => res(String(r.result || ''));
                    r.onerror = () => rej(r.error);
                    r.readAsDataURL(file);
                });
            } else {
                card = JSON.parse(await file.text());
            }
            if (!looksLikeStCard(card)) throw new Error('Not a character card.');
            selected = { name: normalizeStCard(card).name, avatar: '', file: true };
            fullCard = card;
            filePortrait = portrait;
            draft = null;
            reparse = false;
            status = `Loaded "${file.name}".`;
        } catch (err) {
            status = `Could not load ${file.name}: ${err?.message || err}`;
        }
        render();
    }

    function bind() {
        const fileInput = body.querySelector('#gf-ci-file');
        body.querySelector('#gf-ci-file-btn')?.addEventListener('click', () => fileInput?.click());
        fileInput?.addEventListener('change', () => {
            const f = fileInput.files?.[0];
            fileInput.value = '';
            if (f) loadFromFile(f);
        });
        body.querySelector('#gf-ci-start')?.addEventListener('change', (e) => { startFormId = e.target.value; });
        const s = body.querySelector('#gf-ci-search');
        s?.addEventListener('input', () => {
            search = s.value;
            body.querySelector('.gf-ci-list').innerHTML = listHtml();
            bindList();
        });
        bindList();
        body.querySelectorAll('input[name="gf-ci-mode"]').forEach(r => r.addEventListener('change', () => { mode = r.value; render(); }));
        body.querySelector('#gf-ci-steer')?.addEventListener('input', (e) => { steering = e.target.value; });
        body.querySelector('#gf-ci-ai')?.addEventListener('change', (e) => { useAi = e.target.checked; });
        body.querySelector('#gf-ci-portrait')?.addEventListener('change', (e) => { usePortrait = e.target.checked; });
        body.querySelector('#gf-ci-reparse')?.addEventListener('change', (e) => { reparse = e.target.checked; render(); });
        body.querySelector('#gf-ci-lore')?.addEventListener('change', (e) => { withLore = e.target.checked; });
        body.querySelector('#gf-ci-parse')?.addEventListener('click', doParse);
        body.querySelector('#gf-ci-back')?.addEventListener('click', () => { readLinkInputs(); draft = null; status = ''; render(); });
        body.querySelector('#gf-ci-commit')?.addEventListener('click', doCommit);
    }

    function bindList() {
        body.querySelectorAll('.gf-card-pick').forEach(btn => {
            btn.addEventListener('click', () => selectCard(btn.dataset.avatar));
        });
    }

    render();
    return { close };
}
