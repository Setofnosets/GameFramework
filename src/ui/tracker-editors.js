/**
 * Self-contained modal editors for GameFramework trackers & Clerk diagnostics:
 * - openWorldStateEditor(runtime)
 * - openBondsEditor(runtime)
 * - openNotebookEditor(runtime)
 * - openNpcBankEditor(runtime, { focusKey })
 * - openCustomTrackerEditor(runtime)
 * - openPromptLogModal(runtime)
 */

import { getContext } from '../host/st.js';
import { resolveBondFields } from '../modules/bonds.js';
import { npcCardLayout, exportPortableNpcs, importPortableNpcs } from '../modules/npcs.js';
import { isPlanLog } from '../modules/plan-run.js';
import { sectionInputsHtml, readSectionInputs, addCardSectionFormHtml, readAddCardSectionForm } from './card-sections-ui.js';
import { isEmptySectionValue } from '../core/entities/card-sections.js';
import { openCharacterLibraryModal, openSaveToLibraryDialog } from './character-library-modal.js';
import { openCharacterCreatorModal } from './character-creator-modal.js';
import { extractIdentityFromNpc } from '../core/entities/character-library.js';
import { openCardImportModal } from './card-import-modal.js';
import { npcFormsPanelHtml, bindNpcFormsPanel } from './npc-forms-panel.js';
import { injectionSwitchHtml, contextPreviewHtml, bindNpcCastingControls, INJECTION_BADGE } from './npc-casting-panel.js';
import { normalizeInjection } from '../core/entities/npc-casting.js';
import { NO_DIALOGUE_COLOR, dialogueColorsOn, normalizeDialogueColor, resolveDialogueColors } from '../core/entities/dialogue-color.js';
import { npcLifePanelHtml, bindNpcLifePanel } from './npc-life-panel.js';
import { extractCardFromPng, looksLikeStCard } from '../core/entities/card-import.js';
import { importLibraryPackagesFromText } from '../host/character-library.js';
import {
    TRACKER_TEMPLATES,
    TRACKER_FIELD_TYPES,
    TRACKER_DISPLAY_STYLES,
    TRACKER_COLORS,
    resolveAllTrackers,
    slugifyTracker,
} from '../modules/custom-trackers.js';
import { alertDialog, confirmDialog, promptDialog } from './dialogs.js';

function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function currentMsgIdx() {
    const chat = getContext()?.chat || [];
    return Math.max(0, chat.length - 1);
}

function openModal(id, title, bodyHtml, { maxWidth = '720px' } = {}) {
    document.getElementById(id)?.remove();
    const backdrop = document.createElement('div');
    backdrop.id = id;
    backdrop.className = 'gf-modal-backdrop';
    backdrop.style.zIndex = '9850';
    backdrop.innerHTML = `
        <div class="gf-modal" style="max-width:${maxWidth};width:94vw;">
            <div class="gf-modal-header">
                <h3>${esc(title)}</h3>
                <button type="button" class="gf-btn gf-modal-close" title="Close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </div>
            <div class="gf-modal-body">${bodyHtml}</div>
        </div>
    `;
    const close = () => backdrop.remove();
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
    backdrop.querySelector('.gf-modal-close')?.addEventListener('click', close);
    document.body.appendChild(backdrop);
    return { backdrop, close };
}

function recordUserEdit(runtime, module, delta, summary) {
    const entry = runtime.store.recordEntry(currentMsgIdx(), {
        module,
        delta,
        summary,
        source: 'user',
    });
    // recordEntry needs a message to attach to; in a chat with no messages yet,
    // fall back to the message-independent user-edit journal so the edit isn't lost.
    if (!entry) runtime.store.recordUserEdit?.(module, { delta, summary });
    runtime.refreshUi?.();
}

export function openWorldStateEditor(runtime) {
    const state = runtime.store.getState('world') || {};
    const pc = state.pc || {};
    const castEntries = Object.entries(state.cast || {});

    const castRows = castEntries.map(([key, c]) => `
        <div class="gf-cast-row" data-key="${esc(key)}" style="display:flex;gap:6px;align-items:center;margin-bottom:6px;flex-wrap:wrap;">
            <strong style="min-width:110px;">${esc(c.name || key)}</strong>
            <select class="gf-cast-presence gf-input" style="width:auto;">
                <option value="present" ${c.presence === 'present' ? 'selected' : ''}>Present</option>
                <option value="remote" ${c.presence === 'remote' ? 'selected' : ''}>Remote</option>
                <option value="offscreen" ${c.presence === 'offscreen' ? 'selected' : ''}>Offscreen</option>
            </select>
            <input class="gf-cast-outfit gf-input" placeholder="Outfit" value="${esc(c.outfit)}" style="flex:1;min-width:120px;">
            <input class="gf-cast-mood gf-input" placeholder="Mood" value="${esc(c.mood)}" style="width:110px;">
            <button type="button" class="gf-btn gf-cast-remove" title="Remove from cast"><i class="fa-solid fa-trash-can" aria-hidden="true"></i></button>
        </div>
    `).join('');

    const html = `
        <div class="gf-grid-2" style="gap:8px;">
            <label>Time<input id="gf-we-time" class="gf-input" value="${esc(state.time)}"></label>
            <label>Location<input id="gf-we-loc" class="gf-input" value="${esc(state.location)}"></label>
            <label>Weather<input id="gf-we-weather" class="gf-input" value="${esc(state.weather)}"></label>
            <label>Arc Phase<input id="gf-we-arc" class="gf-input" value="${esc(state.arcPhase)}"></label>
            <label>Scene Phase<input id="gf-we-scene" class="gf-input" value="${esc(state.scenePhase)}"></label>
            <label>PC Outfit<input id="gf-we-pc-outfit" class="gf-input" value="${esc(pc.outfit)}"></label>
            <label>PC Position<input id="gf-we-pc-pos" class="gf-input" value="${esc(pc.position)}"></label>
            <label>PC Condition<input id="gf-we-pc-cond" class="gf-input" value="${esc(pc.visibleCondition)}"></label>
        </div>
        <h4 style="margin:12px 0 6px;">Cast</h4>
        <div id="gf-we-cast">${castRows || '<div class="gf-muted">No cast tracked yet.</div>'}</div>
        <div class="gf-grid-3" style="gap:8px;margin-top:10px;">
            <label>Threads (1 per line)<textarea id="gf-we-threads" class="gf-input" rows="4">${esc((state.threads || []).join('\n'))}</textarea></label>
            <label>Seeds (1 per line)<textarea id="gf-we-seeds" class="gf-input" rows="4">${esc((state.seeds || []).join('\n'))}</textarea></label>
            <label>Timers (1 per line)<textarea id="gf-we-timers" class="gf-input" rows="4">${esc((state.timers || []).join('\n'))}</textarea></label>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
            <button type="button" id="gf-we-save" class="gf-btn gf-btn-primary">Save World State</button>
        </div>
    `;

    const { backdrop, close } = openModal('gf-world-editor-modal', 'World State Editor', html, { maxWidth: '780px' });

    backdrop.querySelectorAll('.gf-cast-remove').forEach(btn => {
        btn.addEventListener('click', () => btn.closest('.gf-cast-row')?.remove());
    });

    backdrop.querySelector('#gf-we-save')?.addEventListener('click', () => {
        const nextCast = {};
        backdrop.querySelectorAll('.gf-cast-row').forEach(row => {
            const key = row.dataset.key;
            const orig = state.cast?.[key] || { name: key };
            nextCast[key] = {
                ...orig,
                presence: row.querySelector('.gf-cast-presence')?.value || 'offscreen',
                outfit: row.querySelector('.gf-cast-outfit')?.value?.trim() || '',
                mood: row.querySelector('.gf-cast-mood')?.value?.trim() || '',
            };
        });
        const splitLines = (sel) => String(backdrop.querySelector(sel)?.value || '')
            .split('\n').map(s => s.trim()).filter(Boolean);

        recordUserEdit(runtime, 'world', {
            replaceWorld: {
                time: backdrop.querySelector('#gf-we-time')?.value || '',
                location: backdrop.querySelector('#gf-we-loc')?.value || '',
                weather: backdrop.querySelector('#gf-we-weather')?.value || '',
                arcPhase: backdrop.querySelector('#gf-we-arc')?.value || '',
                scenePhase: backdrop.querySelector('#gf-we-scene')?.value || '',
                pc: {
                    ...pc,
                    outfit: backdrop.querySelector('#gf-we-pc-outfit')?.value || '',
                    position: backdrop.querySelector('#gf-we-pc-pos')?.value || '',
                    visibleCondition: backdrop.querySelector('#gf-we-pc-cond')?.value || '',
                },
                cast: nextCast,
                threads: splitLines('#gf-we-threads'),
                seeds: splitLines('#gf-we-seeds'),
                timers: splitLines('#gf-we-timers'),
            },
        }, 'User edited World State');
        close();
    });
}

export function openBondsEditor(runtime) {
    const config = runtime.getConfig();
    const fields = resolveBondFields(config?.bonds);
    const state = runtime.store.getState('bonds') || { characters: {} };
    const chars = Object.entries(state.characters || {});

    const renderCharRow = ([key, rec]) => `
        <div class="gf-bond-row" data-name="${esc(rec.name)}" style="border:1px solid rgba(255,255,255,0.12);border-radius:6px;padding:8px;margin-bottom:8px;">
            <strong>${esc(rec.name)}</strong>
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:6px;margin-top:6px;">
                ${fields.map(f => {
                    const val = rec.values?.[f.id] ?? f.defaultValue ?? '';
                    const inputType = f.type === 'meter' ? 'number' : 'text';
                    const bounds = f.type === 'meter' ? `min="${f.min ?? 0}" max="${f.max ?? 100}"` : '';
                    return `<label>${esc(f.label)}<input class="gf-input gf-bond-field" data-field="${esc(f.id)}" data-type="${esc(f.type)}" type="${inputType}" ${bounds} value="${esc(val)}"></label>`;
                }).join('')}
            </div>
        </div>
    `;

    const html = `
        <div style="display:flex;gap:6px;margin-bottom:10px;">
            <input id="gf-be-new-name" class="gf-input" placeholder="Add NPC bond by name..." style="flex:1;">
            <button type="button" id="gf-be-add" class="gf-btn">+ Add NPC</button>
        </div>
        <div id="gf-be-list">${chars.map(renderCharRow).join('') || '<div class="gf-muted">No bonds tracked yet.</div>'}</div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
            <button type="button" id="gf-be-save" class="gf-btn gf-btn-primary">Save Bonds</button>
        </div>
    `;

    const { backdrop, close } = openModal('gf-bonds-editor-modal', 'Bonds Editor', html);

    backdrop.querySelector('#gf-be-add')?.addEventListener('click', () => {
        const input = backdrop.querySelector('#gf-be-new-name');
        const name = String(input?.value || '').trim();
        if (!name) return;
        const initVals = {};
        for (const f of fields) initVals[f.id] = f.defaultValue;
        recordUserEdit(runtime, 'bonds', { updates: [{ name, changes: initVals, reason: 'Added by user' }] }, `Added bond for ${name}`);
        openBondsEditor(runtime);
    });

    backdrop.querySelector('#gf-be-save')?.addEventListener('click', () => {
        const updates = [];
        backdrop.querySelectorAll('.gf-bond-row').forEach(row => {
            const name = row.dataset.name;
            const changes = {};
            row.querySelectorAll('.gf-bond-field').forEach(inp => {
                const fid = inp.dataset.field;
                changes[fid] = inp.dataset.type === 'meter' ? Number(inp.value) : inp.value;
            });
            updates.push({ name, changes, reason: 'User edit' });
        });
        if (updates.length) {
            recordUserEdit(runtime, 'bonds', { updates }, 'User edited Bonds');
        }
        close();
    });
}

export function openNotebookEditor(runtime) {
    const state = runtime.store.getState('notebook') || { truths: [] };
    const active = (state.truths || []).filter(t => !t.revealed);
    const past = (state.truths || []).filter(t => t.revealed);

    const activeHtml = active.map(t => `
        <div class="gf-nb-item" data-id="${esc(t.id)}" style="border:1px solid rgba(255,255,255,0.12);border-radius:6px;padding:8px;margin-bottom:8px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                <strong>[${esc(t.id)}]</strong>
                <div style="display:flex;gap:4px;">
                    <button type="button" class="gf-btn gf-nb-partial" data-id="${esc(t.id)}" title="Partial Reveal to a character">Partial Reveal</button>
                    <button type="button" class="gf-btn gf-nb-reveal" data-id="${esc(t.id)}">Mark Revealed</button>
                    <button type="button" class="gf-btn gf-nb-delete" data-id="${esc(t.id)}"><i class="fa-solid fa-trash-can" aria-hidden="true"></i></button>
                </div>
            </div>
            <div class="gf-spoiler" title="Click to reveal spoiler" style="margin:6px 0;filter:blur(4px);cursor:pointer;transition:filter 0.15s;">
                <textarea class="gf-input gf-nb-truth" rows="2" style="width:100%;">${esc(t.truth)}</textarea>
            </div>
            <div class="gf-grid-2" style="gap:6px;">
                <label>Hidden From (comma-sep)<input class="gf-input gf-nb-hidden" value="${esc((t.hiddenFrom || []).join(', '))}"></label>
                <label>Reveals When<input class="gf-input gf-nb-when" value="${esc(t.when)}"></label>
            </div>
            <label style="display:block;margin-top:4px;">Clue Ideas<input class="gf-input gf-nb-ideas" value="${esc(t.clueIdeas)}"></label>
            <button type="button" class="gf-btn gf-nb-save-one" data-id="${esc(t.id)}" style="margin-top:6px;">Save Changes</button>
        </div>
    `).join('');

    const pastHtml = past.map(t => `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;border-bottom:1px solid rgba(255,255,255,0.08);">
            <span><strong>[${esc(t.id)}]</strong> ${esc(t.truth)} <em class="gf-muted">(${esc(t.revealedHow || 'revealed')})</em></span>
            <button type="button" class="gf-btn gf-nb-restore" data-id="${esc(t.id)}">Restore</button>
        </div>
    `).join('');

    const html = `
        <div style="border:1px solid rgba(255,255,255,0.12);border-radius:6px;padding:8px;margin-bottom:12px;">
            <h4 style="margin:0 0 6px;">Add New Truth</h4>
            <textarea id="gf-nb-new-truth" class="gf-input" rows="2" placeholder="Hidden story truth..."></textarea>
            <div class="gf-grid-2" style="gap:6px;margin-top:6px;">
                <input id="gf-nb-new-hidden" class="gf-input" placeholder="Hidden from (default: PC)" value="PC">
                <input id="gf-nb-new-when" class="gf-input" placeholder="Reveal trigger">
            </div>
            <button type="button" id="gf-nb-add" class="gf-btn gf-btn-primary" style="margin-top:6px;">+ Add Truth</button>
        </div>
        <h4>Active Truths (click blurred text to unblur)</h4>
        ${activeHtml || '<div class="gf-muted">No active truths.</div>'}
        <h4 style="margin-top:12px;">Past / Revealed Timeline</h4>
        ${pastHtml || '<div class="gf-muted">No revealed truths yet.</div>'}
    `;

    const { backdrop } = openModal('gf-notebook-editor-modal', "Author's Notebook Editor", html, { maxWidth: '760px' });

    backdrop.querySelectorAll('.gf-spoiler').forEach(el => {
        el.addEventListener('click', () => { el.style.filter = 'none'; });
    });

    backdrop.querySelector('#gf-nb-add')?.addEventListener('click', () => {
        const truth = backdrop.querySelector('#gf-nb-new-truth')?.value?.trim();
        if (!truth) return;
        const hiddenFrom = String(backdrop.querySelector('#gf-nb-new-hidden')?.value || 'PC')
            .split(',').map(s => s.trim()).filter(Boolean);
        const when = backdrop.querySelector('#gf-nb-new-when')?.value?.trim() || '';
        recordUserEdit(runtime, 'notebook', { addTruths: [{ truth, hiddenFrom, when }] }, 'Added Notebook truth');
        openNotebookEditor(runtime);
    });

    backdrop.querySelectorAll('.gf-nb-save-one').forEach(btn => {
        btn.addEventListener('click', () => {
            const box = btn.closest('.gf-nb-item');
            const id = btn.dataset.id;
            recordUserEdit(runtime, 'notebook', {
                editTruth: {
                    id,
                    truth: box.querySelector('.gf-nb-truth')?.value || '',
                    when: box.querySelector('.gf-nb-when')?.value || '',
                    clueIdeas: box.querySelector('.gf-nb-ideas')?.value || '',
                    hiddenFrom: String(box.querySelector('.gf-nb-hidden')?.value || '').split(',').map(s => s.trim()).filter(Boolean),
                },
            }, `Edited truth ${id}`);
            openNotebookEditor(runtime);
        });
    });

    backdrop.querySelectorAll('.gf-nb-reveal').forEach(btn => {
        btn.addEventListener('click', () => {
            recordUserEdit(runtime, 'notebook', { revealTruths: [{ truthId: btn.dataset.id, how: 'out' }] }, `Revealed ${btn.dataset.id}`);
            openNotebookEditor(runtime);
        });
    });

    backdrop.querySelectorAll('.gf-nb-partial').forEach(btn => {
        btn.addEventListener('click', async () => {
            const who = await promptDialog('Which character learned this truth? (e.g. PC)', '', { title: 'Partial reveal', confirmLabel: 'Reveal' });
            if (!who || !who.trim()) return;
            recordUserEdit(runtime, 'notebook', { revealTruths: [{ truthId: btn.dataset.id, who: who.trim(), how: 'learned' }] }, `Partial reveal ${btn.dataset.id} -> ${who.trim()}`);
            openNotebookEditor(runtime);
        });
    });

    backdrop.querySelectorAll('.gf-nb-delete').forEach(btn => {
        btn.addEventListener('click', () => {
            recordUserEdit(runtime, 'notebook', { deleteTruthId: btn.dataset.id }, `Deleted ${btn.dataset.id}`);
            openNotebookEditor(runtime);
        });
    });

    backdrop.querySelectorAll('.gf-nb-restore').forEach(btn => {
        btn.addEventListener('click', () => {
            recordUserEdit(runtime, 'notebook', { restoreTruthId: btn.dataset.id }, `Restored ${btn.dataset.id}`);
            openNotebookEditor(runtime);
        });
    });
}

// Remembers whether the "Ignored names" section was open, since the editor re-renders after each change.
let npcIgnoreOpen = false;

/** Small swatch in front of an NPC's name; nothing for an NPC who is never colored. */
export function colorDotHtml(color) {
    return color && color !== NO_DIALOGUE_COLOR ? `<span class="gf-color-dot" style="background:${esc(color)}" title="Dialogue color ${esc(color)}"></span> ` : '';
}

function dialogueColorHtml(color, colorsOn) {
    const on = color !== NO_DIALOGUE_COLOR;
    const hex = on ? color : '';
    return `
        <div class="gf-npc-color" style="grid-column:span 2;">
            <label class="gf-toggle-row"><input id="gf-npc-color-on" type="checkbox" ${on ? 'checked' : ''}> <span>Write their dialogue in color</span></label>
            <div class="gf-form-inline">
                <input id="gf-npc-color-pick" type="color" value="${esc(hex || '#ffffff')}" aria-label="Pick a dialogue color">
                <input id="gf-npc-color-hex" class="gf-input" value="${esc(hex)}" maxlength="7" placeholder="Automatic" aria-label="Dialogue color as a hex code">
                <span id="gf-npc-color-sample" style="color:${esc(hex || 'inherit')}">"This is how I sound."</span>
            </div>
            <div class="gf-muted-sm">${colorsOn ? 'Leave the code empty to get a free color automatically.' : 'Dialogue colors are off in Settings, under NPC Registry.'}</div>
        </div>`;
}

/** Keeps picker, hex code and sample in step. */
function bindDialogueColor(root) {
    const pick = root.querySelector('#gf-npc-color-pick');
    const hex = root.querySelector('#gf-npc-color-hex');
    const sample = root.querySelector('#gf-npc-color-sample');
    const on = root.querySelector('#gf-npc-color-on');
    if (!pick || !hex) return;
    const show = () => {
        const c = normalizeDialogueColor(hex.value);
        const valid = c && c !== NO_DIALOGUE_COLOR;
        if (valid) pick.value = c;
        sample.style.color = on.checked && valid ? c : '';
    };
    pick.addEventListener('input', () => { hex.value = pick.value; on.checked = true; show(); });
    hex.addEventListener('input', () => { if (hex.value.trim()) on.checked = true; show(); });
    on.addEventListener('change', show);
}

/** The edited color: '#rrggbb', 'none', '' for automatic, or null when the code is not a color. */
function readDialogueColor(root) {
    if (!root.querySelector('#gf-npc-color-on')?.checked) return NO_DIALOGUE_COLOR;
    const raw = root.querySelector('#gf-npc-color-hex')?.value.trim() || '';
    return raw ? normalizeDialogueColor(raw) || null : '';
}

export function openNpcBankEditor(runtime, { focusKey, ctxOpen = false } = {}) {
    const state = runtime.store.getState('npcs') || { records: {}, ignoredNames: [] };
    const entries = Object.entries(state.records || {});
    const selectedKey = (focusKey && state.records?.[focusKey]) ? focusKey : (entries[0]?.[0] || '');
    const rec = selectedKey ? state.records[selectedKey] : null;
    const layout = rec ? npcCardLayout(runtime.getConfig(), rec) : [];

    const colorsOn = dialogueColorsOn(runtime.getConfig());
    const colors = resolveDialogueColors(state.records);
    const color = colors[selectedKey] || '';

    const listHtml = entries.map(([k, r]) => `
        <button type="button" class="gf-btn gf-npc-select" data-key="${esc(k)}" style="width:100%;text-align:left;margin-bottom:4px;${k === selectedKey ? 'font-weight:bold;outline:1px solid currentColor;' : ''}">
            ${INJECTION_BADGE[normalizeInjection(r.injection)] ? `<span title="${esc(normalizeInjection(r.injection))}">${INJECTION_BADGE[normalizeInjection(r.injection)]}</span> ` : ''}${r.life?.enabled ? '<span title="Lives off-screen"><i class="fa-solid fa-moon" aria-hidden="true"></i></span> ' : ''}${colorsOn ? colorDotHtml(colors[k]) : ''}${esc(r.name || k)} ${r.role ? `<span class="gf-muted">— ${esc(r.role)}</span>` : ''}
        </button>
    `).join('');

    const formHtml = rec ? `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:6px;flex-wrap:wrap;">
            <strong>${esc(rec.name)}</strong>
            <div style="display:flex;gap:4px;">
                <button type="button" id="gf-npc-save-lib" class="gf-btn"><i class="fa-solid fa-book" aria-hidden="true"></i> Save to Library</button>
                <button type="button" id="gf-npc-refresh" class="gf-btn"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i> Force Refresh</button>
                <button type="button" id="gf-npc-delete" class="gf-btn"><i class="fa-solid fa-trash-can" aria-hidden="true"></i> Delete</button>
            </div>
        </div>
        ${injectionSwitchHtml(rec)}
        <div class="gf-grid-2" style="gap:6px;">
            ${layout.map(f => {
                if (f.storage === 'section') return sectionInputsHtml([f], rec.sections, { cls: 'gf-npc-section' });
                const val = Array.isArray(rec[f.id]) ? rec[f.id].join('\n') : (rec[f.id] || '');
                if (f.type === 'longtext' || f.type === 'list') {
                    return `<label style="grid-column:span 2;">${esc(f.label)}${f.type === 'list' ? ' (1 per line)' : ''}<textarea class="gf-input gf-npc-field" data-field="${esc(f.id)}" data-type="${esc(f.type)}" rows="2">${esc(val)}</textarea></label>`;
                }
                return `<label>${esc(f.label)}<input class="gf-input gf-npc-field" data-field="${esc(f.id)}" data-type="${esc(f.type)}" value="${esc(val)}"></label>`;
            }).join('')}
 
            ${addCardSectionFormHtml('gf-npc-cs')}
            <label style="grid-column:span 2;">Portrait URL<input id="gf-npc-portrait" class="gf-input" value="${esc(rec.portrait || '')}"></label>
            ${dialogueColorHtml(color, colorsOn)}
            <label style="grid-column:span 2;display:flex;align-items:center;gap:6px;">
                <input id="gf-npc-imageonly" type="checkbox" ${rec.imageOnly ? 'checked' : ''}> Image-Only (withhold from prose injection)
            </label>
        </div>
        <div style="display:flex;justify-content:flex-end;margin-top:8px;">
            <button type="button" id="gf-npc-save" class="gf-btn gf-btn-primary">Save NPC</button>
        </div>
        ${npcLifePanelHtml(rec, { globalEnabled: Boolean(runtime.getConfig().npcs?.life?.enabled) })}
        ${npcFormsPanelHtml(rec)}
        ${rec.history?.length ? `
            <h5 style="margin:10px 0 4px;">Edit History</h5>
            <div style="max-height:110px;overflow:auto;">
                ${rec.history.slice(-6).reverse().map(h => `
                    <div style="display:flex;justify-content:space-between;font-size:0.85em;padding:2px 0;">
                        <span>${h.field === '__forms' || h.field === '__life' || h.field === '__customSections' ? esc(h.op) : `${esc(h.field)} (${esc(h.op)})`}</span>
                        <button type="button" class="gf-btn gf-npc-undo" data-hid="${esc(h.id)}">Undo</button>
                    </div>
                `).join('')}
            </div>
        ` : ''}
    ` : '<div class="gf-muted">Select or scan an NPC to edit.</div>';

    const ignoredNames = state.ignoredNames || [];
    const ignoredHtml = ignoredNames.map(n => `
        <span class="gf-chip gf-ignored-chip">${esc(n)} <button type="button" class="gf-icon-btn gf-npc-unignore" data-name="${esc(n)}" title="Stop ignoring ${esc(n)}" aria-label="Stop ignoring ${esc(n)}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></span>
    `).join('');

    const html = `
        <div class="gf-npcbank-toolbar">
            <div class="gf-toolbar gf-npcbank-main">
                <button type="button" id="gf-npc-scan" class="gf-btn gf-btn-primary" title="Find characters in the recent story and add or update their dossiers"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i> Scan Story</button>
                <button type="button" id="gf-npc-import-st" class="gf-btn" title="Pick one of your saved SillyTavern character cards"><i class="fa-solid fa-file-import" aria-hidden="true"></i> Import from SillyTavern</button>
                <button type="button" id="gf-npc-global-lib" class="gf-btn"><i class="fa-solid fa-book" aria-hidden="true"></i> Global Library</button>
            </div>
            <div class="gf-toolbar gf-npcbank-files">
                <button type="button" id="gf-npc-import" class="gf-btn-xs" title="Card (.png/.json), NPC backup, or .gfchar/.mnpc file"><i class="fa-solid fa-upload" aria-hidden="true"></i> Import file</button>
                <button type="button" id="gf-npc-export" class="gf-btn-xs" title="Download this chat's NPC Bank as a backup file"><i class="fa-solid fa-download" aria-hidden="true"></i> Export backup</button>
            </div>
            <input id="gf-npc-import-file" type="file" accept=".json,.png,application/json,image/png" style="display:none;">
        </div>
        <details class="gf-details gf-npc-ignore" ${npcIgnoreOpen ? 'open' : ''}>
            <summary>Ignored names (${ignoredNames.length}) <span class="gf-muted-sm">· the scanner skips these</span></summary>
            ${ignoredHtml ? `<div class="gf-chips">${ignoredHtml}</div>` : ''}
            <div class="gf-form-inline">
                <input id="gf-npc-ignore-input" class="gf-input" placeholder="Name to ignore…">
                <button type="button" id="gf-npc-ignore-add" class="gf-btn-xs"><i class="fa-solid fa-plus" aria-hidden="true"></i> Ignore</button>
            </div>
        </details>
        ${entries.length ? contextPreviewHtml(runtime, { open: ctxOpen }) : ''}
        ${entries.length ? `
        <div class="gf-grid-side" style="gap:12px;">
            <div class="gf-npcbank-list">${listHtml}</div>
            <div class="gf-npcbank-detail">${formHtml}</div>
        </div>` : `
        <div class="gf-empty-state">
            <i class="fa-solid fa-users gf-empty-icon" aria-hidden="true"></i>
            <strong>No NPCs in this chat's bank yet</strong>
            <span class="gf-muted-sm">Use <strong>Scan Story</strong> to pick up the characters already in your chat, or import a character card.</span>
        </div>`}
    `;

    const { backdrop } = openModal('gf-npc-bank-modal', 'NPC Bank Editor', html, { maxWidth: '880px' });

    backdrop.querySelectorAll('.gf-npc-select').forEach(btn => {
        btn.addEventListener('click', () => openNpcBankEditor(runtime, { focusKey: btn.dataset.key }));
    });

    backdrop.querySelector('#gf-npc-global-lib')?.addEventListener('click', () => {
        openCharacterLibraryModal(runtime, { onOpenInCreator: (r) => openCharacterCreatorModal(runtime, { initialSource: 'library', initialRecord: r }) });
    });
    backdrop.querySelector('#gf-npc-save-lib')?.addEventListener('click', () => {
        if (rec) openSaveToLibraryDialog(runtime, extractIdentityFromNpc(rec), { hasBuildSnapshot: false });
    });
    backdrop.querySelector('#gf-npc-scan')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const label = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Scanning…';
        let res = null;
        try {
            res = await runtime.clerk?.scanStoryForNpcs?.({ depth: 12 });
        } catch (err) {
            res = { ok: false, message: String(err?.message || err) };
        } finally {
            btn.disabled = false;
            btn.innerHTML = label;
        }
        if (res?.ok) {
            window.toastr?.[res.created ? 'success' : 'info']?.(res.message, 'GameFramework');
            openNpcBankEditor(runtime, { focusKey: selectedKey });
        } else {
            window.toastr?.error?.(`NPC scan failed: ${res?.message || 'no response'}`, 'GameFramework');
        }
    });

    backdrop.querySelector('#gf-npc-refresh')?.addEventListener('click', async (e) => {
        if (!selectedKey) return;
        e.target.disabled = true;
        try {
            await runtime.clerk?.refreshNpcDossier?.(selectedKey);
            openNpcBankEditor(runtime, { focusKey: selectedKey });
        } finally {
            e.target.disabled = false;
        }
    });

    backdrop.querySelector('#gf-npc-save')?.addEventListener('click', () => {
        if (!selectedKey) return;
        const newColor = readDialogueColor(backdrop);
        if (newColor === null) {
            window.toastr?.error?.('The dialogue color is not a hex code like #4fc3f7.', 'GameFramework');
            backdrop.querySelector('#gf-npc-color-hex')?.focus();
            return;
        }
        const updates = [];
        backdrop.querySelectorAll('.gf-npc-field').forEach(el => {
            const field = el.dataset.field;
            const value = el.dataset.type === 'list'
                ? String(el.value || '').split('\n').map(s => s.trim()).filter(Boolean)
                : el.value;
            updates.push({ key: selectedKey, field, op: '~', value });
        });
        // Sections: only send the ones that changed, so history stays readable.
        for (const [id, value] of Object.entries(readSectionInputs(backdrop, 'gf-npc-section'))) {
            const before = rec?.sections?.[id];
            const same = isEmptySectionValue(before) ? isEmptySectionValue(value) : JSON.stringify(before) === JSON.stringify(value);
            if (!same) updates.push({ key: selectedKey, field: `sections.${id}`, op: '~', value });
        }
        updates.push({ key: selectedKey, field: 'portrait', op: '~', value: backdrop.querySelector('#gf-npc-portrait')?.value || '' });
        updates.push({ key: selectedKey, field: 'imageOnly', op: '~', value: Boolean(backdrop.querySelector('#gf-npc-imageonly')?.checked) });
        if (newColor !== color) updates.push({ key: selectedKey, field: 'dialogueColor', op: '~', value: newColor });
        recordUserEdit(runtime, 'npcs', { update: updates }, `Edited NPC ${rec?.name || selectedKey}`);
        openNpcBankEditor(runtime, { focusKey: selectedKey });
    });

    backdrop.querySelector('#gf-npc-cs-add')?.addEventListener('click', () => {
        if (!selectedKey) return;
        const def = readAddCardSectionForm(backdrop, 'gf-npc-cs', npcCardLayout(runtime.getConfig(), rec, { includeHidden: true }).map(e => e.id));
        if (!def) return;
        recordUserEdit(runtime, 'npcs', { addCustomSection: { key: selectedKey, def } }, `Added section ${def.label} to ${rec?.name || selectedKey}`);
        openNpcBankEditor(runtime, { focusKey: selectedKey });
    });
    backdrop.querySelectorAll('.gf-card-section-remove').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            if (!selectedKey) return;
            recordUserEdit(runtime, 'npcs', { removeCustomSection: { key: selectedKey, id: btn.dataset.section } }, `Removed section from ${rec?.name || selectedKey}`);
            openNpcBankEditor(runtime, { focusKey: selectedKey });
        });
    });

    backdrop.querySelector('#gf-npc-delete')?.addEventListener('click', () => {
        if (!selectedKey) return;
        recordUserEdit(runtime, 'npcs', { deleteKey: selectedKey }, `Deleted NPC ${rec?.name || selectedKey}`);
        openNpcBankEditor(runtime);
    });

    backdrop.querySelectorAll('.gf-npc-undo').forEach(btn => {
        btn.addEventListener('click', () => {
            recordUserEdit(runtime, 'npcs', { undo: { key: selectedKey, historyId: btn.dataset.hid } }, `Undid NPC edit`);
            openNpcBankEditor(runtime, { focusKey: selectedKey });
        });
    });

    backdrop.querySelector('.gf-npc-ignore')?.addEventListener('toggle', (e) => { npcIgnoreOpen = e.currentTarget.open; });
    backdrop.querySelector('#gf-npc-ignore-add')?.addEventListener('click', () => {
        const name = backdrop.querySelector('#gf-npc-ignore-input')?.value?.trim();
        if (!name) return;
        recordUserEdit(runtime, 'npcs', { ignoreName: name }, `Ignored NPC name ${name}`);
        openNpcBankEditor(runtime, { focusKey: selectedKey });
    });

    backdrop.querySelectorAll('.gf-npc-unignore').forEach(btn => {
        btn.addEventListener('click', () => {
            recordUserEdit(runtime, 'npcs', { unignoreName: btn.dataset.name }, `Unignored ${btn.dataset.name}`);
            openNpcBankEditor(runtime, { focusKey: selectedKey });
        });
    });

    bindDialogueColor(backdrop);
    const reopen = (key) => openNpcBankEditor(runtime, { focusKey: key || selectedKey });
    if (rec) bindNpcFormsPanel(backdrop, runtime, selectedKey, rec, reopen);
    if (rec) bindNpcLifePanel(backdrop, runtime, selectedKey, rec, reopen, (delta, summary) => recordUserEdit(runtime, 'npcs', delta, summary));
    bindNpcCastingControls(backdrop, runtime, selectedKey,
        (key, opts = {}) => openNpcBankEditor(runtime, { focusKey: key || selectedKey, ...opts }),
        (delta, summary) => recordUserEdit(runtime, 'npcs', delta, summary));

    backdrop.querySelector('#gf-npc-import-st')?.addEventListener('click', () => {
        openCardImportModal(runtime, { onDone: reopen });
    });

    backdrop.querySelector('#gf-npc-export')?.addEventListener('click', () => {
        const json = exportPortableNpcs(state.records);
        downloadTextFile(`gf_npcs_${new Date().toISOString().slice(0, 10)}.json`, json);
    });

    const fileInput = backdrop.querySelector('#gf-npc-import-file');
    backdrop.querySelector('#gf-npc-import')?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        fileInput.value = '';
        if (!file) return;
        try {
            await handleNpcImportFile(runtime, file, state, reopen);
        } catch (err) {
            alertDialog(String(err?.message || err), { title: 'Import failed' });
        }
    });
}

function downloadTextFile(filename, text) {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result || ''));
        r.onerror = () => reject(r.error);
        r.readAsDataURL(file);
    });
}

/**
 * Routes an uploaded file:
 *  - .png / ST card JSON  → card import picker (preview + as-is / fit)
 *  - GameFramework NPC backup → merge into this chat's bank
 *  - .gfchar / .mnpc packages → Character Library
 */
async function handleNpcImportFile(runtime, file, state, reopen) {
    const isPng = /\.png$/i.test(file.name) || file.type === 'image/png';
    if (isPng) {
        const card = extractCardFromPng(await file.arrayBuffer());
        if (!card) throw new Error('This PNG has no embedded character card data.');
        const portrait = await readFileAsDataUrl(file);
        openCardImportModal(runtime, { fileCard: card, filePortrait: portrait, onDone: reopen });
        return;
    }
    const text = await file.text();
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (err) {
        throw new Error(`Not valid JSON (${err.message}).`);
    }
    if (/gameframework-char|multihog-npc/.test(String(parsed?.format || parsed?.type || '')) || (typeof parsed?.content === 'string' && parsed?.name)) {
        const res = await importLibraryPackagesFromText(text);
        if (!res.ok) throw new Error(res.error);
        alertDialog(`Added ${res.imported.length} character(s) to the Global Library. Open Global Library to place them in this chat.`, { title: 'Imported to Global Library' });
        return;
    }
    if (parsed?.format === 'gameframework-npcs-v1' || Array.isArray(parsed) || Array.isArray(parsed?.npcs)) {
        const res = importPortableNpcs(parsed, { mode: 'merge', existing: state.records });
        if (!res.ok) throw new Error(res.error);
        if (!(await confirmDialog(`Merge ${res.count} NPC(s) from "${file.name}" into this chat's NPC Bank? NPCs with the same name are overwritten.`, { title: 'Merge NPC backup?', confirmLabel: 'Merge' }))) return;
        recordUserEdit(runtime, 'npcs', { importRecords: res.records, importMode: 'replace' }, `Imported ${res.count} NPC(s) from file`);
        reopen();
        return;
    }
    if (looksLikeStCard(parsed)) {
        openCardImportModal(runtime, { fileCard: parsed, onDone: reopen });
        return;
    }
    throw new Error('Unrecognized file. Expected a character card (.png/.json), an NPC Bank backup, or a .gfchar/.mnpc package.');
}

export function openCustomTrackerEditor(runtime) {
    const cfg = runtime.getConfig();
    const state = runtime.store.getState('customTrackers') || { values: {}, dynamicTrackers: {}, meta: {} };
    const all = resolveAllTrackers(state, cfg).filter(t => t.status !== 'archived');

    const newFieldRow = (i) => `
        <div class="gf-form-inline gf-ct-new-field">
            <input class="gf-input gf-nf-label" placeholder="Field ${i + 1} label (e.g. Alert)" style="flex:1;" />
            <select class="gf-select-xs gf-nf-type">${TRACKER_FIELD_TYPES.map(t => `<option value="${t}">${t}</option>`).join('')}</select>
            <input class="gf-input gf-nf-max" type="number" value="100" style="width:65px;" title="Max (for meter)" />
            <select class="gf-select-xs gf-nf-display" title="Look (bar, orbs, slots, pill, colored text, pills)">
                <option value="">default look</option>
                ${[...new Set(Object.values(TRACKER_DISPLAY_STYLES).flat())].map(d => `<option value="${d}">${d}</option>`).join('')}
            </select>
            <select class="gf-select-xs gf-nf-color" title="Color (heat: green to red as it rises, vital: red to green)">
                ${TRACKER_COLORS.map(c => `<option value="${c}">${c}</option>`).join('')}
            </select>
        </div>
    `;

    const body = all.map(s => {
        const val = state.values?.[s.id];
        const badge = `<span class="gf-badge">${s.scope === 'temporary' ? 'TEMP' : 'PERM'}</span>`;
        if (s.kind === 'text') {
            return `
                <div class="gf-card" style="margin-bottom:8px;">
                    <div class="gf-card-title"><strong>${esc(s.name)}</strong> ${badge}</div>
                    <textarea class="gf-input gf-ct-text" data-tid="${esc(s.id)}" rows="2" style="width:100%;margin-top:4px;">${esc(val || '')}</textarea>
                </div>
            `;
        }
        return `
            <div class="gf-card gf-ct-group" data-tid="${esc(s.id)}" style="margin-bottom:8px;">
                <div class="gf-card-title"><strong>${esc(s.name)}</strong> ${badge}</div>
                <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:6px;margin-top:6px;">
                    ${(s.fields || []).map(f => {
                        const fv = val?.[f.id] ?? '';
                        let disp = fv;
                        if (f.type === 'checklist' && Array.isArray(fv)) {
                            disp = fv.map(x => `${x.done ? '[x] ' : '[ ] '}${x.label}`).join(', ');
                        } else if (Array.isArray(fv)) {
                            disp = fv.join(', ');
                        }
                        return `<label class="gf-form-row"><span>${esc(f.label || f.id)} (${esc(f.type)})</span><input class="gf-input gf-ct-field" data-fid="${esc(f.id)}" data-type="${esc(f.type)}" value="${esc(disp)}"></label>`;
                    }).join('')}
                </div>
            </div>
        `;
    }).join('');

    const html = `
        <div class="gf-section-label">Quick Templates (1-Click Spawn)</div>
        <div class="gf-chips" style="margin-bottom:10px;">
            ${Object.entries(TRACKER_TEMPLATES).map(([k, tpl]) => `<button type="button" class="gf-btn-xs gf-ct-tpl" data-tpl="${k}">+ ${esc(tpl.name)} (${tpl.scope === 'temporary' ? 'Temp' : 'Perm'})</button>`).join('')}
        </div>

        <details class="gf-card" style="margin-bottom:10px;">
            <summary style="cursor:pointer;font-weight:600;">+ Create Custom Tracker (Visual Field Builder)</summary>
            <div class="gf-form-grid" style="margin-top:8px;">
                <div class="gf-form-row"><label>Tracker Name</label><input id="gf-ctb-name" class="gf-input" placeholder="e.g. Guild Standing, Poison Clock" /></div>
                <div class="gf-form-row"><label>Scope</label>
                    <select id="gf-ctb-scope" class="gf-input"><option value="permanent">Permanent</option><option value="temporary">Temporary (Arc/Event)</option></select>
                </div>
                <div class="gf-form-row"><label>Kind</label>
                    <select id="gf-ctb-kind" class="gf-input"><option value="fields">Structured Multi-Field Card</option><option value="text">Single Text Note</option></select>
                </div>
                <div class="gf-form-row"><label>Goal / Expiry Condition</label><input id="gf-ctb-goal" class="gf-input" placeholder="Optional goal or when it retires" /></div>
            </div>
            <div id="gf-ctb-fields" style="margin-top:6px;">
                ${newFieldRow(0)}${newFieldRow(1)}
            </div>
            <div class="gf-chips" style="margin-top:6px;">
                <button type="button" id="gf-ctb-add-field" class="gf-btn-xs">+ Add Field (max 5)</button>
                <button type="button" id="gf-ctb-create" class="gf-btn-xs gf-btn-primary">Create Tracker</button>
            </div>
        </details>

        <div class="gf-section-label">Active Tracker Values (${all.length})</div>
        ${body || '<div class="gf-muted-sm">No active custom trackers yet. Pick a template or create one above.</div>'}
        <div style="display:flex;justify-content:flex-end;margin-top:12px;">
            <button type="button" id="gf-ct-save" class="gf-btn gf-btn-primary">Save Values</button>
        </div>
    `;

    const { backdrop, close } = openModal('gf-custom-tracker-modal', 'Custom & Dynamic Trackers Builder', html);

    backdrop.querySelectorAll('.gf-ct-tpl').forEach(btn => btn.addEventListener('click', () => {
        const tpl = TRACKER_TEMPLATES[btn.dataset.tpl];
        if (!tpl) return;
        recordUserEdit(runtime, 'customTrackers', { spawnTrackers: [{ ...tpl, origin: 'manual' }] }, `Added template tracker: ${tpl.name}`);
        openCustomTrackerEditor(runtime);
    }));

    backdrop.querySelector('#gf-ctb-add-field')?.addEventListener('click', () => {
        const wrap = backdrop.querySelector('#gf-ctb-fields');
        if (!wrap || wrap.querySelectorAll('.gf-ct-new-field').length >= 5) return;
        wrap.insertAdjacentHTML('beforeend', newFieldRow(wrap.querySelectorAll('.gf-ct-new-field').length));
    });

    backdrop.querySelector('#gf-ctb-create')?.addEventListener('click', () => {
        const name = backdrop.querySelector('#gf-ctb-name')?.value.trim();
        if (!name) return;
        const scope = backdrop.querySelector('#gf-ctb-scope')?.value || 'permanent';
        const kind = backdrop.querySelector('#gf-ctb-kind')?.value || 'fields';
        const goal = backdrop.querySelector('#gf-ctb-goal')?.value.trim() || '';
        const fields = [];
        if (kind === 'fields') {
            backdrop.querySelectorAll('.gf-ct-new-field').forEach((row, i) => {
                const label = row.querySelector('.gf-nf-label')?.value.trim();
                if (!label) return;
                const type = row.querySelector('.gf-nf-type')?.value || 'text';
                const max = Number(row.querySelector('.gf-nf-max')?.value) || 100;
                const display = row.querySelector('.gf-nf-display')?.value || '';
                const color = row.querySelector('.gf-nf-color')?.value || '';
                // Styles that don't fit the field type are dropped by normalizeTrackerField.
                fields.push({ id: slugifyTracker(label) || `f_${i}`, label, type, display, color, ...(type === 'meter' ? { min: 0, max } : {}) });
            });
        }
        recordUserEdit(runtime, 'customTrackers', {
            spawnTrackers: [{ name, scope, kind, goal, expiryCondition: scope === 'temporary' ? goal : '', fields, origin: 'manual' }],
        }, `Created custom tracker: ${name}`);
        openCustomTrackerEditor(runtime);
    });

    backdrop.querySelector('#gf-ct-save')?.addEventListener('click', () => {
        const trackers = {};
        backdrop.querySelectorAll('.gf-ct-text').forEach(el => {
            trackers[el.dataset.tid] = el.value;
        });
        backdrop.querySelectorAll('.gf-ct-group').forEach(grp => {
            const obj = {};
            grp.querySelectorAll('.gf-ct-field').forEach(inp => {
                const t = inp.dataset.type;
                if (t === 'meter' || t === 'number') {
                    obj[inp.dataset.fid] = Number(inp.value);
                } else if (t === 'checklist') {
                    obj[inp.dataset.fid] = inp.value.split(',').map(s => s.trim()).filter(Boolean).map(tok => ({
                        done: /^\[x\]/i.test(tok),
                        label: tok.replace(/^\[[ x]\]\s*/i, '').trim(),
                    })).filter(x => x.label);
                } else if (t === 'list') {
                    obj[inp.dataset.fid] = inp.value.split(',').map(s => s.trim()).filter(Boolean);
                } else {
                    obj[inp.dataset.fid] = inp.value;
                }
            });
            trackers[grp.dataset.tid] = obj;
        });
        recordUserEdit(runtime, 'customTrackers', { trackers }, 'User edited Custom Trackers');
        close();
    });
}

export function openPromptLogModal(runtime) {
    const entries = runtime.clerk?.getPromptLog?.() || [];
    const listHtml = entries.map((e, idx) => {
        const ts = new Date(e.at).toLocaleTimeString();
        const combined = (e.messages || []).map(m => `[${m.role.toUpperCase()}]\n${m.content}`).join('\n\n---\n\n');
        const spoiler = isPlanLog(e);
        return `
            <details style="border:1px solid rgba(255,255,255,0.12);border-radius:6px;padding:8px;margin-bottom:8px;">
                <summary style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;">
                    <span><strong>${esc(e.job)}</strong> — ${esc(ts)} (~${e.tokenEstimate} tokens)</span>
                    <button type="button" class="gf-btn gf-pl-copy" data-idx="${idx}">Copy</button>
                </summary>
                ${spoiler ? '<div class="gf-muted-sm">Contains story plans. Click the text to reveal it.</div>' : ''}
                <pre class="${spoiler ? 'gf-spoiler' : ''}" style="white-space:pre-wrap;font-size:0.8em;max-height:240px;overflow:auto;margin-top:8px;">${esc(combined)}</pre>
            </details>
        `;
    }).join('');

    const html = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <span class="gf-muted">Last ${entries.length} background Clerk prompt(s)</span>
            <button type="button" id="gf-pl-clear" class="gf-btn">Clear Log</button>
        </div>
        ${listHtml || '<div class="gf-muted">No background Clerk prompts logged yet.</div>'}
    `;

    const { backdrop } = openModal('gf-prompt-log-modal', 'Clerk Prompt Log', html, { maxWidth: '820px' });

    backdrop.querySelectorAll('.gf-spoiler').forEach(el => el.addEventListener('click', () => el.classList.add('revealed')));

    backdrop.querySelectorAll('.gf-pl-copy').forEach(btn => {
        btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const e = entries[Number(btn.dataset.idx)];
            if (!e) return;
            const text = (e.messages || []).map(m => `[${m.role.toUpperCase()}]\n${m.content}`).join('\n\n---\n\n');
            navigator.clipboard?.writeText(text).catch(() => {});
            btn.textContent = 'Copied!';
            setTimeout(() => { btn.textContent = 'Copy'; }, 1200);
        });
    });

    backdrop.querySelector('#gf-pl-clear')?.addEventListener('click', () => {
        runtime.clerk?.clearPromptLog?.();
        openPromptLogModal(runtime);
    });
}
