/**
 * Shared DOM helpers for customizable character card sections
 * (NPC Bank, Global Library editor, Player / Party sheet editor, dossier views).
 */

import {
    SECTION_TYPES,
    coerceSectionValue,
    isEmptySectionValue,
    formatSectionValue,
    makeSectionId,
    normalizeSectionDef,
} from '../core/entities/card-sections.js';

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const TYPE_LABELS = { text: 'Short text', longtext: 'Long text', list: 'List (1 per line)' };

/** Display string for a value in an input (lists = one entry per line). */
export function sectionInputValue(type, v) {
    if (Array.isArray(v)) return v.join('\n');
    return String(v ?? '');
}

/**
 * Renders inputs for the section entries of a layout.
 * @param {Array} layout   resolved entries (only storage === 'section' are rendered)
 * @param {object} values  record.sections
 * @param {object} opts    { cls: input class, allowRemove: show ✕ on per-card sections, span: grid span css }
 */
export function sectionInputsHtml(layout, values = {}, { cls = 'gf-card-section', allowRemove = true, span = 'grid-column:span 2;' } = {}) {
    return (layout || []).filter(e => e.storage === 'section').map(e => {
        const val = sectionInputValue(e.type, values?.[e.id]);
        const remove = allowRemove && e.scope === 'card'
            ? ` <button type="button" class="gf-btn-xs gf-card-section-remove" data-section="${esc(e.id)}" title="Remove this section from this card"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>`
            : '';
        const tag = e.scope === 'card' ? ' <span class="gf-muted-sm">(this card)</span>' : '';
        const title = e.hint ? ` title="${esc(e.hint)}"` : '';
        const label = `${esc(e.label)}${e.type === 'list' ? ' <span class="gf-muted-sm">(1 per line)</span>' : ''}${tag}${remove}`;
        if (e.type === 'text') {
            return `<label style="${span}"${title}>${label}<input class="gf-input ${cls}" data-section="${esc(e.id)}" data-type="text" value="${esc(val)}" placeholder="${esc(e.hint || '')}"></label>`;
        }
        return `<label style="${span}"${title}>${label}<textarea class="gf-input ${cls}" data-section="${esc(e.id)}" data-type="${esc(e.type)}" rows="2" placeholder="${esc(e.hint || '')}">${esc(val)}</textarea></label>`;
    }).join('');
}

/** Reads every section input under `root` into { id: value } (empty values included as '' / []). */
export function readSectionInputs(root, cls = 'gf-card-section') {
    const out = {};
    root?.querySelectorAll(`.${cls}`).forEach(el => {
        const id = el.dataset.section;
        if (!id) return;
        out[id] = coerceSectionValue(el.dataset.type || 'longtext', el.value);
    });
    return out;
}

/** Applies read inputs onto an existing sections map (drops emptied ones). Returns a new map. */
export function mergeSectionInputs(prev = {}, read = {}) {
    const next = { ...(prev || {}) };
    for (const [id, v] of Object.entries(read)) {
        if (isEmptySectionValue(v)) delete next[id];
        else next[id] = v;
    }
    return next;
}

/** Small inline form to add a one-off section to this card. */
export function addCardSectionFormHtml(prefix = 'gf-cs') {
    return `
        <details class="gf-card-section-add" style="grid-column:span 2;margin-top:2px;">
            <summary style="cursor:pointer;" class="gf-muted-sm">＋ Add a section to this card only</summary>
            <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;">
                <input id="${prefix}-label" class="gf-input" placeholder="Section name (e.g. Rivals)" style="flex:1;min-width:140px;">
                <select id="${prefix}-type" class="gf-input" style="width:auto;">
                    ${SECTION_TYPES.map(t => `<option value="${t}" ${t === 'list' ? 'selected' : ''}>${TYPE_LABELS[t]}</option>`).join('')}
                </select>
                <button type="button" id="${prefix}-add" class="gf-btn gf-btn-xs">Add</button>
            </div>
            <div class="gf-muted-sm" style="margin-top:2px;">For sections on every card, use Settings → NPC Registry → Character Card Sections.</div>
        </details>`;
}

/**
 * Reads the add-section form and returns a normalized definition, or null.
 * `takenIds` = ids already on this card's layout.
 */
export function readAddCardSectionForm(root, prefix = 'gf-cs', takenIds = []) {
    const label = String(root?.querySelector(`#${prefix}-label`)?.value || '').trim();
    if (!label) return null;
    const type = root?.querySelector(`#${prefix}-type`)?.value || 'list';
    return normalizeSectionDef({ id: makeSectionId(label, takenIds), label, type, inject: 'always', aiUpdate: true });
}

/** Read-only key/value rows (dossier views). Empty sections are skipped. */
export function sectionKvHtml(layout, values = {}) {
    return (layout || []).filter(e => e.storage === 'section' && !isEmptySectionValue(values?.[e.id])).map(e => `
        <div class="gf-kv"><span>${esc(e.label)}</span><span>${esc(formatSectionValue(e.type, values[e.id]).replace(/; /g, ', '))}</span></div>
    `).join('');
}
