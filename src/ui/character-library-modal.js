/**
 * Global Character Library Manager Modal & Save-to-Library Dialog.
 * Supports browsing, searching, editing, importing (.gfchar.json / .mnpc.json),
 * exporting packs, and deploying as Active PC, Party Member, or NPC (As-Is or Fit into Story).
 */

import {
    listLibraryCharacters,
    findLibraryCharacter,
    saveCharacterToLibrary,
    deleteLibraryCharacter,
    exportLibraryCharacterToFile,
    exportLibraryPackToFile,
    importLibraryPackagesFromText,
} from '../host/character-library.js';
import {
    createLibraryCharacterRecord,
    libraryRecordToNpcRecord,
} from '../core/entities/character-library.js';
import { resolveSectionLayout, aiSectionSpecForConfig } from '../core/entities/card-sections.js';
import { gatherStoryContext } from '../host/story-context.js';
import { sectionInputsHtml, readSectionInputs, mergeSectionInputs, addCardSectionFormHtml, readAddCardSectionForm } from './card-sections-ui.js';
import {
    buildCharacterDraftFromSource,
    collectKnownClassNames,
    adaptLibraryNpcWithAi,
    commitCharacterDraftToRuntime,
} from '../host/character-creator.js';
import { applyPortraitLook, portraitOptions, portraitLookNote } from '../host/portrait-look.js';
import { portraitToggleHtml } from './portrait-thumb.js';
import { confirmDialog } from './dialogs.js';

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function createShell(id, title, maxWidth = '780px') {
    document.getElementById(id)?.remove();
    const overlay = document.createElement('div');
    overlay.id = id;
    overlay.className = 'gf-modal-overlay';
    overlay.style.zIndex = '10000';
    const dialog = document.createElement('div');
    dialog.className = 'gf-modal-dialog';
    dialog.style.setProperty('--gf-dialog-w', maxWidth);
    dialog.innerHTML = `
        <div class="gf-modal-header">
            <strong>${esc(title)}</strong>
            <button type="button" class="gf-icon-btn gf-modal-close" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
        </div>
        <div class="gf-modal-body"></div>
    `;
    overlay.appendChild(dialog);
    const close = () => overlay.remove();
    dialog.querySelector('.gf-modal-close')?.addEventListener('click', close);
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    document.body.appendChild(overlay);
    return { overlay, dialog, body: dialog.querySelector('.gf-modal-body'), close };
}

export function openSaveToLibraryDialog(runtime, candidateRecord, { hasBuildSnapshot = false, onSaved = null } = {}) {
    const existing = candidateRecord?.id
        ? listLibraryCharacters().find(c => c.id === candidateRecord.id)
        : findLibraryCharacter(candidateRecord?.name);
    const { body, close } = createShell('gf-save-lib-modal', `Save "${candidateRecord?.name || 'Character'}" to Library`, '460px');

    body.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:8px;">
            <label>Name<input id="gf-sl-name" class="gf-input" style="width:100%;" value="${esc(candidateRecord?.name || '')}" /></label>
            <label>Tags (comma-separated)<input id="gf-sl-tags" class="gf-input" style="width:100%;" value="${esc((candidateRecord?.tags || []).join(', '))}" placeholder="e.g. fantasy, ally, mage" /></label>
            ${hasBuildSnapshot ? `
                <label class="gf-toggle-row"><input id="gf-sl-snap" type="checkbox" checked /><span>Include Mechanical Build Snapshot (class, race, level, stats, skills, gear)</span></label>
            ` : ''}
            ${existing ? `
                <div class="gf-card" style="border-color:var(--gf-warn);padding:6px 8px;">
                    <div class="gf-muted-sm">"${esc(existing.name)}" already exists in the Global Library.</div>
                    <label class="gf-toggle-row" style="margin-top:4px;"><input id="gf-sl-overwrite" type="checkbox" checked /><span>Update existing entry (uncheck to save as a new copy)</span></label>
                </div>
            ` : ''}
            <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px;">
                <button type="button" class="gf-btn gf-sl-cancel">Cancel</button>
                <button type="button" class="gf-btn gf-btn-primary gf-sl-confirm"><i class="fa-solid fa-book" aria-hidden="true"></i> Save to Library</button>
            </div>
        </div>
    `;

    body.querySelector('.gf-sl-cancel')?.addEventListener('click', close);
    body.querySelector('.gf-sl-confirm')?.addEventListener('click', async () => {
        const name = body.querySelector('#gf-sl-name')?.value.trim() || candidateRecord?.name || 'Character';
        const tags = String(body.querySelector('#gf-sl-tags')?.value || '').split(',').map(t => t.trim()).filter(Boolean);
        const includeSnap = hasBuildSnapshot ? Boolean(body.querySelector('#gf-sl-snap')?.checked) : false;
        const overwrite = existing && Boolean(body.querySelector('#gf-sl-overwrite')?.checked);
        const payload = {
            ...candidateRecord,
            name,
            tags,
            buildSnapshot: includeSnap ? candidateRecord.buildSnapshot : null,
        };
        const saved = await saveCharacterToLibrary(payload, { overwriteId: overwrite ? existing.id : '' });
        onSaved?.(saved);
        close();
    });
}

export function openCharacterLibraryModal(runtime = {}, { onOpenInCreator = null } = {}) {
    const { body, close } = createShell('gf-char-library-modal', 'Global Character Library', '860px');
    const mods = runtime.getConfig?.()?.modules || {};
    const usesLevels = Boolean(mods.rpgSheet || mods.combat);
    let query = '';
    let editingId = null;
    let partyDraft = null;
    let steering = ''; // direction for the "Fit Story" buttons; cleared once the character is added
    let usePortrait = false; // also base the appearance on the saved portrait
    let statusMsg = '';

    const portraitOpts = () => {
        const cfg = runtime.getConfig?.() || {};
        return portraitOptions(cfg, usePortrait, cfg.workers?.overrides?.wizards);
    };

    function render() {
        const all = listLibraryCharacters();
        const searchText = (c) => `${c.name} ${c.species} ${c.role} ${(c.tags || []).join(' ')}`.toLowerCase();
        const matches = (c) => !query || searchText(c).includes(query.toLowerCase());
        const editing = editingId ? all.find(c => c.id === editingId) : null;

        body.innerHTML = `
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;align-items:center;">
                <input id="gf-lib-search" type="search" autocomplete="off" class="gf-input" placeholder="🔍 Search name, species, role, tag..." value="${esc(query)}" style="flex:1;min-width:180px;" />
                <button type="button" class="gf-btn-xs gf-btn-primary gf-lib-new">+ New Character</button>
                <button type="button" class="gf-btn-xs gf-lib-import"><i class="fa-solid fa-upload" aria-hidden="true"></i> Import (.gfchar / .mnpc)</button>
                <button type="button" class="gf-btn-xs gf-lib-export-all" ${all.length ? '' : 'disabled'}><i class="fa-solid fa-download" aria-hidden="true"></i> Export Pack</button>
            </div>
            ${statusMsg ? `<div class="gf-muted-sm" style="margin-bottom:6px;color:var(--gf-accent,#7c8cff);">${esc(statusMsg)}</div>` : ''}

            ${partyDraft ? `
                <div class="gf-card" style="border-color:var(--gf-accent,#7c8cff);margin-bottom:10px;">
                    <div class="gf-card-title"><strong><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> Preview Party Member: ${esc(partyDraft.name)}</strong><button type="button" class="gf-btn-xs gf-lib-party-cancel">Cancel</button></div>
                    <div class="gf-grid-3" style="gap:6px;margin-top:6px;">
                        <label>Name<input id="gf-lp-name" class="gf-input" value="${esc(partyDraft.name)}" /></label>
                        <label>Species<input id="gf-lp-species" class="gf-input" value="${esc(partyDraft.species || '')}" /></label>
                        <label>Class<input id="gf-lp-class" class="gf-input" value="${esc(partyDraft.className || 'Companion')}" /></label>
                        ${usesLevels ? `<label>Level<input id="gf-lp-lvl" type="number" min="1" max="20" class="gf-input" value="${partyDraft.level || 1}" /></label>` : ''}
                        <label>Max HP<input id="gf-lp-hp" type="number" class="gf-input" value="${partyDraft.maxHp || 20}" /></label>
                        <label>AC<input id="gf-lp-ac" type="number" class="gf-input" value="${partyDraft.ac || 12}" /></label>
                    </div>
                    ${partyDraft.trackers?.length && runtime.getConfig?.()?.modules?.customTrackers ? `<div class="gf-muted-sm" style="margin-top:6px;">Also adds their trackers: ${esc(partyDraft.trackers.map(t => t.name).join(', '))}</div>` : ''}
                    <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:8px;">
                        <button type="button" class="gf-btn-xs gf-btn-primary gf-lib-party-commit">Add to Active Party</button>
                    </div>
                </div>
            ` : ''}

            ${editing ? `
                <div class="gf-card" style="border-color:var(--gf-accent,#7c8cff);margin-bottom:10px;">
                    <div class="gf-card-title"><strong><i class="fa-solid fa-pen" aria-hidden="true"></i> Editing: ${esc(editing.name)}</strong><button type="button" class="gf-btn-xs gf-lib-ed-cancel">Cancel</button></div>
                    <div class="gf-grid-2" style="gap:6px;margin-top:6px;">
                        <label>Name<input id="gf-le-name" class="gf-input" value="${esc(editing.name)}" /></label>
                        <label>Species / Race<input id="gf-le-species" class="gf-input" value="${esc(editing.species || '')}" /></label>
                        <label>Gender<input id="gf-le-gender" class="gf-input" value="${esc(editing.gender || '')}" /></label>
                        <label>Role / Archetype<input id="gf-le-role" class="gf-input" value="${esc(editing.role || '')}" /></label>
                        <label>Age / Sex / Orientation<div style="display:flex;gap:4px;"><input id="gf-le-age" class="gf-input" placeholder="Age" value="${esc(editing.age || '')}" /><input id="gf-le-sex" class="gf-input" placeholder="Sex" value="${esc(editing.sex || '')}" /></div></label>
                        <label style="grid-column:span 2;">Portrait URL<input id="gf-le-portrait" class="gf-input" value="${esc(editing.portrait || '')}" /></label>
                        <label style="grid-column:span 2;">Appearance<textarea id="gf-le-app" class="gf-input" rows="2">${esc(editing.appearance || '')}</textarea></label>
                        <label style="grid-column:span 2;">Personality<textarea id="gf-le-pers" class="gf-input" rows="2">${esc(editing.personality || '')}</textarea></label>
                        <label style="grid-column:span 2;">Background / Bio<textarea id="gf-le-bg" class="gf-input" rows="3">${esc(editing.background || '')}</textarea></label>
                        <label>Tags (comma-sep)<input id="gf-le-tags" class="gf-input" value="${esc((editing.tags || []).join(', '))}" /></label>
                        <label>Notes<input id="gf-le-notes" class="gf-input" value="${esc(editing.notes || '')}" /></label>
                        ${sectionInputsHtml(resolveSectionLayout(runtime.getConfig?.(), editing), editing.sections, { cls: 'gf-le-section' })}
                        ${addCardSectionFormHtml('gf-le-cs')}
                    </div>
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;">
                        ${editing.buildSnapshot ? `<button type="button" class="gf-btn-xs gf-lib-ed-clearsnap">Clear Build Snapshot (${esc(editing.buildSnapshot.className)} Lv.${editing.buildSnapshot.level})</button>` : '<span class="gf-muted-sm">No build snapshot attached</span>'}
                        <button type="button" class="gf-btn-xs gf-btn-primary gf-lib-ed-save">Save Changes</button>
                    </div>
                </div>
            ` : ''}

            ${all.length ? `
                <label style="display:block;margin-bottom:8px;">Direction for Fit Story (optional)
                    <textarea class="gf-input gf-lib-steer" rows="2" placeholder="e.g. They are the PC's old rival and now work for the city guard." style="width:100%;">${esc(steering)}</textarea>
                </label>
                ${portraitToggleHtml({ cls: 'gf-lib-use-portrait', checked: usePortrait })}` : ''}

            <div style="display:flex;flex-direction:column;gap:8px;max-height:58vh;overflow:auto;">
                ${all.length ? all.map(c => `
                    <div class="gf-card gf-lib-row" data-search="${esc(searchText(c))}" style="display:${matches(c) ? 'flex' : 'none'};gap:10px;align-items:flex-start;">
                        <div style="width:48px;height:48px;border-radius:8px;overflow:hidden;flex-shrink:0;background:rgba(255,255,255,0.08);display:flex;align-items:center;justify-content:center;">
                            ${c.portrait ? `<img src="${esc(c.portrait)}" style="width:100%;height:100%;object-fit:cover;" />` : '👤'}
                        </div>
                        <div style="flex:1;min-width:0;">
                            <div class="gf-card-title" style="margin-bottom:2px;">
                                <span><strong>${esc(c.name)}</strong> ${c.species ? `<span class="gf-badge">${esc(c.species)}</span>` : ''} ${c.buildSnapshot ? `<span class="gf-badge">Lv.${c.buildSnapshot.level} ${esc(c.buildSnapshot.className)}</span>` : ''}</span>
                            </div>
                            <div class="gf-muted-sm" style="margin-bottom:6px;">${esc((c.background || c.appearance || c.personality || 'No description').slice(0, 140))}</div>
                            <div class="gf-chips" style="margin:0;">
                                <button type="button" class="gf-btn-xs gf-btn-primary gf-lib-pc" data-id="${esc(c.id)}">▶ Open in Creator (PC)</button>
                                <button type="button" class="gf-btn-xs gf-lib-party-asis" data-id="${esc(c.id)}">+ Party (As-Is)</button>
                                <button type="button" class="gf-btn-xs gf-lib-party-ai" data-id="${esc(c.id)}"><i class="fa-solid fa-robot" aria-hidden="true"></i> Party (Fit Story)</button>
                                <button type="button" class="gf-btn-xs gf-lib-npc-asis" data-id="${esc(c.id)}">+ NPC (As-Is)</button>
                                <button type="button" class="gf-btn-xs gf-lib-npc-ai" data-id="${esc(c.id)}"><i class="fa-solid fa-robot" aria-hidden="true"></i> NPC (Fit Story)</button>
                                <button type="button" class="gf-btn-xs gf-lib-edit" data-id="${esc(c.id)}"><i class="fa-solid fa-pen" aria-hidden="true"></i> Edit</button>
                                <button type="button" class="gf-btn-xs gf-lib-exp" data-id="${esc(c.id)}"><i class="fa-solid fa-download" aria-hidden="true"></i> Export</button>
                                <button type="button" class="gf-btn-xs gf-lib-del" data-id="${esc(c.id)}"><i class="fa-solid fa-trash-can" aria-hidden="true"></i></button>
                            </div>
                        </div>
                    </div>
                `).join('') + `<div class="gf-muted-sm gf-lib-nomatch" style="display:${all.some(matches) ? 'none' : 'block'};">No matching characters.</div>` : '<div class="gf-empty">No characters in the Global Library yet. Save an NPC, Party member, or PC, or import a .gfchar.json / .mnpc.json file.</div>'}
            </div>
        `;

        // Filter the rendered rows in place: re-rendering would replace the input and close the mobile keyboard.
        body.querySelector('#gf-lib-search')?.addEventListener('input', e => {
            query = e.target.value;
            const q = query.toLowerCase();
            let shown = 0;
            body.querySelectorAll('.gf-lib-row').forEach(row => {
                const hit = !q || String(row.dataset.search || '').includes(q);
                row.style.display = hit ? 'flex' : 'none';
                if (hit) shown++;
            });
            const none = body.querySelector('.gf-lib-nomatch');
            if (none) none.style.display = shown ? 'none' : 'block';
        });
        body.querySelector('.gf-lib-steer')?.addEventListener('input', e => { steering = e.target.value; });
        body.querySelector('.gf-lib-use-portrait')?.addEventListener('change', e => { usePortrait = e.target.checked; });
        body.querySelector('.gf-lib-new')?.addEventListener('click', async () => {
            const rec = await saveCharacterToLibrary(createLibraryCharacterRecord({ name: 'New Character' }));
            editingId = rec.id;
            statusMsg = 'Created new blank character.';
            render();
        });
        body.querySelector('.gf-lib-import')?.addEventListener('click', () => {
            const inp = document.createElement('input');
            inp.type = 'file';
            inp.accept = '.json,.gfchar.json,.mnpc.json,application/json';
            inp.addEventListener('change', async () => {
                const file = inp.files?.[0];
                if (!file) return;
                const res = await importLibraryPackagesFromText(await file.text());
                statusMsg = res.ok ? `Imported ${res.imported.length} character(s).` : `Import error: ${res.error}`;
                render();
            });
            inp.click();
        });
        body.querySelector('.gf-lib-export-all')?.addEventListener('click', async () => {
            await exportLibraryPackToFile();
            statusMsg = 'Exported Global Character Library pack.';
            render();
        });

        body.querySelector('.gf-lib-ed-cancel')?.addEventListener('click', () => { editingId = null; render(); });
        body.querySelector('.gf-lib-ed-clearsnap')?.addEventListener('click', async () => {
            if (!editing) return;
            await saveCharacterToLibrary({ ...editing, buildSnapshot: null }, { overwriteId: editing.id });
            statusMsg = `Cleared build snapshot for "${editing.name}".`;
            render();
        });
        const readEditorSections = () => mergeSectionInputs(editing?.sections, readSectionInputs(body, 'gf-le-section'));
        body.querySelector('#gf-le-cs-add')?.addEventListener('click', async () => {
            if (!editing) return;
            const def = readAddCardSectionForm(body, 'gf-le-cs', resolveSectionLayout(runtime.getConfig?.(), editing, { includeHidden: true }).map(e => e.id));
            if (!def) return;
            await saveCharacterToLibrary({ ...editing, sections: readEditorSections(), customSections: [...(editing.customSections || []), def] }, { overwriteId: editing.id });
            statusMsg = `Added section "${def.label}" to "${editing.name}".`;
            render();
        });
        body.querySelectorAll('.gf-card-section-remove').forEach(b => b.addEventListener('click', async (e) => {
            e.preventDefault();
            if (!editing) return;
            const id = b.dataset.section;
            const sections = readEditorSections();
            delete sections[id];
            await saveCharacterToLibrary({ ...editing, sections, customSections: (editing.customSections || []).filter(d => d.id !== id) }, { overwriteId: editing.id });
            render();
        }));
        body.querySelector('.gf-lib-ed-save')?.addEventListener('click', async () => {
            if (!editing) return;
            await saveCharacterToLibrary({
                ...editing,
                sections: readEditorSections(),
                name: body.querySelector('#gf-le-name')?.value.trim() || editing.name,
                species: body.querySelector('#gf-le-species')?.value.trim() || '',
                gender: body.querySelector('#gf-le-gender')?.value.trim() || '',
                role: body.querySelector('#gf-le-role')?.value.trim() || '',
                age: body.querySelector('#gf-le-age')?.value.trim() || '',
                sex: body.querySelector('#gf-le-sex')?.value.trim() || '',
                portrait: body.querySelector('#gf-le-portrait')?.value.trim() || '',
                appearance: body.querySelector('#gf-le-app')?.value.trim() || '',
                personality: body.querySelector('#gf-le-pers')?.value.trim() || '',
                background: body.querySelector('#gf-le-bg')?.value.trim() || '',
                tags: String(body.querySelector('#gf-le-tags')?.value || '').split(',').map(t => t.trim()).filter(Boolean),
                notes: body.querySelector('#gf-le-notes')?.value.trim() || '',
            }, { overwriteId: editing.id });
            editingId = null;
            statusMsg = 'Saved library changes.';
            render();
        });

        body.querySelector('.gf-lib-party-cancel')?.addEventListener('click', () => { partyDraft = null; render(); });
        body.querySelector('.gf-lib-party-commit')?.addEventListener('click', async () => {
            if (!partyDraft) return;
            partyDraft.name = body.querySelector('#gf-lp-name')?.value.trim() || partyDraft.name;
            partyDraft.species = body.querySelector('#gf-lp-species')?.value.trim() || '';
            partyDraft.className = body.querySelector('#gf-lp-class')?.value.trim() || 'Companion';
            partyDraft.level = Number(body.querySelector('#gf-lp-lvl')?.value || partyDraft.level || 1);
            partyDraft.maxHp = Number(body.querySelector('#gf-lp-hp')?.value || 20);
            partyDraft.hp = partyDraft.maxHp;
            partyDraft.ac = Number(body.querySelector('#gf-lp-ac')?.value || 12);
            await commitCharacterDraftToRuntime(runtime, partyDraft, { target: 'party' });
            statusMsg = `Added "${partyDraft.name}" to the active party.`;
            partyDraft = null;
            steering = '';
            render();
        });

        const getById = (id) => all.find(c => c.id === id);
        body.querySelectorAll('.gf-lib-pc').forEach(b => b.addEventListener('click', () => {
            const rec = getById(b.dataset.id);
            if (!rec) return;
            close();
            if (typeof onOpenInCreator === 'function') onOpenInCreator(rec);
        }));
        body.querySelectorAll('.gf-lib-party-asis').forEach(b => b.addEventListener('click', async () => {
            const rec = getById(b.dataset.id);
            if (!rec) return;
            const portrait = portraitOpts();
            if (portrait) { statusMsg = `Reading the portrait of "${rec.name}"...`; render(); }
            partyDraft = await buildCharacterDraftFromSource({
                sourceType: 'library',
                sourceData: rec,
                mode: 'as_is',
                schema: runtime.getActiveSchema?.(),
                portrait,
            });
            if (portrait) statusMsg = `Preview ready for "${partyDraft.name}".${portraitLookNote(partyDraft.portraitLook)}`;
            render();
        }));
        body.querySelectorAll('.gf-lib-party-ai').forEach(b => b.addEventListener('click', async () => {
            const rec = getById(b.dataset.id);
            if (!rec) return;
            const cfg = runtime.getConfig?.() || {};
            statusMsg = `Adapting "${rec.name}" to current story for Party...`;
            render();
            partyDraft = await buildCharacterDraftFromSource({
                sourceType: 'library',
                sourceData: rec,
                mode: 'fit_story',
                steeringNote: steering,
                schema: runtime.getActiveSchema?.(),
                knownClasses: collectKnownClassNames(runtime),
                worldContext: gatherStoryContext(runtime, { exclude: rec.name }),
                sectionSpec: aiSectionSpecForConfig(runtime.getConfig?.() || {}),
                profileId: cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '',
                portrait: portraitOpts(),
            });
            statusMsg = `Preview ready for "${partyDraft.name}".${portraitLookNote(partyDraft.portraitLook)}`;
            render();
        }));
        body.querySelectorAll('.gf-lib-npc-asis').forEach(b => b.addEventListener('click', async () => {
            const rec = getById(b.dataset.id);
            if (!rec || !runtime.store) return;
            const portrait = portraitOpts();
            let look = null;
            if (portrait) {
                statusMsg = `Reading the portrait of "${rec.name}"...`;
                render();
                look = await applyPortraitLook(rec, { src: rec.portrait, sourceText: rec.background, ...portrait });
            }
            runtime.store.recordUserEdit('npcs', { delta: { create: [libraryRecordToNpcRecord(look?.fields || rec)] }, summary: `Added NPC ${rec.name} from Library` });
            runtime.refreshAllUi?.();
            statusMsg = `Added "${rec.name}" to chat NPCs (As-Is).${portraitLookNote(look?.portraitLook)}`;
            render();
        }));
        body.querySelectorAll('.gf-lib-npc-ai').forEach(b => b.addEventListener('click', async () => {
            const rec = getById(b.dataset.id);
            if (!rec || !runtime.store) return;
            const cfg = runtime.getConfig?.() || {};
            statusMsg = `Adapting "${rec.name}" into current story as NPC...`;
            render();
            const res = await adaptLibraryNpcWithAi({
                record: rec,
                steeringNote: steering,
                worldContext: gatherStoryContext(runtime, { exclude: rec.name }),
                sectionSpec: aiSectionSpecForConfig(runtime.getConfig?.() || {}),
                profileId: cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '',
                portrait: portraitOpts(),
            });
            runtime.store.recordUserEdit('npcs', { delta: { create: [res.npc] }, summary: `Added AI-adapted NPC ${rec.name}` });
            runtime.refreshAllUi?.();
            statusMsg = `Added "${rec.name}" to chat NPCs (${res.source}).${portraitLookNote(res.portraitLook)}`;
            if (res.source === 'ai') steering = '';
            render();
        }));
        body.querySelectorAll('.gf-lib-edit').forEach(b => b.addEventListener('click', () => { editingId = b.dataset.id; render(); }));
        body.querySelectorAll('.gf-lib-exp').forEach(b => b.addEventListener('click', async () => {
            await exportLibraryCharacterToFile(b.dataset.id);
            statusMsg = 'Exported .gfchar.json package.';
            render();
        }));
        body.querySelectorAll('.gf-lib-del').forEach(b => b.addEventListener('click', async () => {
            const rec = getById(b.dataset.id);
            if (!rec) return;
            if (!(await confirmDialog(`Delete "${rec.name}" from Global Library?`, { title: 'Delete character?', confirmLabel: 'Delete', danger: true }))) return;
            deleteLibraryCharacter(rec.id);
            if (editingId === rec.id) editingId = null;
            statusMsg = `Deleted "${rec.name}".`;
            render();
        }));
    }

    render();
    return { close };
}
