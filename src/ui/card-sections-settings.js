/**
 * Settings → NPC Registry → "Character Card Sections" manager.
 * Add global custom sections, hide / rename / reorder built-in ones (and the NPC Bank's fixed fields),
 * and choose per section whether it goes into the prompt and whether the AI may update it.
 */

import { NPC_DEFAULT_FIELDS } from '../modules/npcs.js';
import {
    SECTION_TYPES,
    INJECT_MODES,
    INJECT_LABELS,
    resolveCardLayout,
    normalizeSectionsConfig,
    makeSectionId,
    normalizeSectionDef,
    NEVER_AI_FIELD_IDS,
} from '../core/entities/card-sections.js';

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const TYPE_LABELS = { text: 'Short text', longtext: 'Long text', list: 'List' };
const SCOPE_LABELS = { fixed: 'NPC field', builtin: 'Built-in', global: 'Custom' };
// Fixed fields whose prompt placement is handled elsewhere (vitals line, image prompts, roster stub).
const NO_INJECT_CHOICE = new Set(['name', 'vitals', 'imageTags', 'hook']);

function fullLayout(cfg) {
    return resolveCardLayout(cfg, { baseFields: NPC_DEFAULT_FIELDS, includeHidden: true });
}

export function cardSectionsSettingsHtml(cfg) {
    const layout = fullLayout(cfg);
    const rows = layout.map((e, i) => {
        const isName = e.system === 'name';
        const injectSel = NO_INJECT_CHOICE.has(e.system || '')
            ? '<span class="gf-muted-sm">—</span>'
            : `<select class="gf-input gf-cs-inject" data-id="${esc(e.id)}" style="width:auto;">${INJECT_MODES.map(m => `<option value="${m}" ${e.inject === m ? 'selected' : ''}>${esc(INJECT_LABELS[m])}</option>`).join('')}</select>`;
        const aiLocked = isName || NEVER_AI_FIELD_IDS.has(e.id) || (e.system && e.system !== 'hook');
        return `
            <tr style="${e.hidden ? 'opacity:0.55;' : ''}">
                <td style="white-space:nowrap;">
                    <button type="button" class="gf-btn-xs gf-cs-move" data-id="${esc(e.id)}" data-dir="-1" ${isName || i <= 1 ? 'disabled' : ''} title="Move up">↑</button>
                    <button type="button" class="gf-btn-xs gf-cs-move" data-id="${esc(e.id)}" data-dir="1" ${isName || i === layout.length - 1 ? 'disabled' : ''} title="Move down">↓</button>
                </td>
                <td>
                    ${isName ? `<strong>${esc(e.label)}</strong>` : `<input class="gf-input gf-cs-label" data-id="${esc(e.id)}" data-scope="${esc(e.scope)}" value="${esc(e.label)}" style="min-width:110px;">`}
                    <div class="gf-muted-sm">${esc(SCOPE_LABELS[e.scope] || e.scope)} · ${esc(e.scope === 'global' ? TYPE_LABELS[e.type] : (TYPE_LABELS[e.type] || e.type))}${e.locked ? ' · 🔒 core' : ''}</div>
                </td>
                <td>${injectSel}</td>
                <td style="text-align:center;"><input type="checkbox" class="gf-cs-ai" data-id="${esc(e.id)}" ${e.aiUpdate ? 'checked' : ''} ${aiLocked ? 'disabled' : ''} title="Let the AI update this during play"></td>
                <td style="text-align:center;"><input type="checkbox" class="gf-cs-hidden" data-id="${esc(e.id)}" ${e.hidden ? 'checked' : ''} ${e.locked ? 'disabled title="Core identity field — always shown"' : ''}></td>
                <td>${e.scope === 'global' ? `<button type="button" class="gf-btn-xs gf-cs-del" data-id="${esc(e.id)}" title="Delete this custom section"><i class="fa-solid fa-trash-can" aria-hidden="true"></i></button>` : ''}</td>
            </tr>`;
    }).join('');

    return `
        <div class="gf-section-label">Character Card Sections</div>
        <div class="gf-muted-sm" style="margin-bottom:6px;">
            Sections appear on every NPC, Global Library and player/party card. Use “Add a section to this card only” inside a card for one-offs.
            <b>In prompt</b>: always, only while the character is in the scene, or never (private notes). <b>AI</b>: the scanner/Clerk may fill and update it.
        </div>
        <div style="overflow:auto;max-height:340px;">
            <table class="gf-table" style="width:100%;border-collapse:collapse;font-size:0.92em;">
                <thead><tr><th></th><th style="text-align:left;">Section</th><th style="text-align:left;">In prompt</th><th>AI</th><th>Hide</th><th></th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
        <div class="gf-form-inline" style="margin-top:6px;flex-wrap:wrap;">
            <input id="gf-cs-new-label" class="gf-input" placeholder="New section (e.g. Rivals, Hobbies)" style="flex:1;min-width:160px;">
            <select id="gf-cs-new-type" class="gf-input" style="width:auto;">${SECTION_TYPES.map(t => `<option value="${t}" ${t === 'list' ? 'selected' : ''}>${TYPE_LABELS[t]}</option>`).join('')}</select>
            <select id="gf-cs-new-inject" class="gf-input" style="width:auto;">${INJECT_MODES.map(m => `<option value="${m}">${esc(INJECT_LABELS[m])}</option>`).join('')}</select>
            <button type="button" id="gf-cs-new-add" class="gf-btn">+ Add Section</button>
            <button type="button" id="gf-cs-reset" class="gf-btn" title="Restore default order, labels and visibility (keeps your custom sections)">Reset layout</button>
        </div>`;
}

/**
 * @param {HTMLElement} body
 * @param {object} cfg  current effective config (for computing order)
 * @param {(fn: (cs: object) => void) => void} update  mutates the normalized `npcs.cardSections` object and saves
 */
export function bindCardSectionsSettings(body, cfg, update) {
    const layout = fullLayout(cfg);
    const override = (cs, id) => (cs.overrides[id] = cs.overrides[id] || {});

    body.querySelectorAll('.gf-cs-move').forEach(btn => btn.addEventListener('click', () => {
        const ids = layout.map(e => e.id);
        const i = ids.indexOf(btn.dataset.id);
        const j = i + Number(btn.dataset.dir);
        if (i < 1 || j < 1 || j >= ids.length) return;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        update(cs => { cs.order = ids; });
    }));
    body.querySelectorAll('.gf-cs-label').forEach(inp => inp.addEventListener('change', () => {
        const id = inp.dataset.id;
        const label = inp.value.trim();
        update(cs => {
            if (inp.dataset.scope === 'global') {
                const def = cs.custom.find(d => d.id === id);
                if (def && label) def.label = label.slice(0, 60);
                return;
            }
            const o = override(cs, id);
            if (label) o.label = label.slice(0, 60);
            else delete o.label;
        });
    }));
    body.querySelectorAll('.gf-cs-inject').forEach(sel => sel.addEventListener('change', () => {
        update(cs => {
            const def = cs.custom.find(d => d.id === sel.dataset.id);
            if (def) def.inject = sel.value;
            else override(cs, sel.dataset.id).inject = sel.value;
        });
    }));
    body.querySelectorAll('.gf-cs-ai').forEach(cb => cb.addEventListener('change', () => {
        update(cs => {
            const def = cs.custom.find(d => d.id === cb.dataset.id);
            if (def) def.aiUpdate = cb.checked;
            else override(cs, cb.dataset.id).aiUpdate = cb.checked;
        });
    }));
    body.querySelectorAll('.gf-cs-hidden').forEach(cb => cb.addEventListener('change', () => {
        update(cs => { override(cs, cb.dataset.id).hidden = cb.checked; });
    }));
    body.querySelectorAll('.gf-cs-del').forEach(btn => btn.addEventListener('click', () => {
        const id = btn.dataset.id;
        update(cs => {
            cs.custom = cs.custom.filter(d => d.id !== id);
            delete cs.overrides[id];
            cs.order = cs.order.filter(x => x !== id);
        });
    }));
    body.querySelector('#gf-cs-new-add')?.addEventListener('click', () => {
        const label = body.querySelector('#gf-cs-new-label')?.value.trim();
        if (!label) return;
        const def = normalizeSectionDef({
            id: makeSectionId(label, layout.map(e => e.id)),
            label,
            type: body.querySelector('#gf-cs-new-type')?.value || 'list',
            inject: body.querySelector('#gf-cs-new-inject')?.value || 'always',
            aiUpdate: true,
        });
        if (!def) return;
        update(cs => { cs.custom.push(def); });
    });
    body.querySelector('#gf-cs-reset')?.addEventListener('click', () => {
        update(cs => { cs.order = []; cs.overrides = {}; });
    });
}

/** Normalizes target.npcs.cardSections, applies fn, writes it back. */
export function mutateCardSectionsConfig(target, fn) {
    target.npcs = target.npcs || {};
    const cs = normalizeSectionsConfig(target.npcs.cardSections);
    fn(cs);
    target.npcs.cardSections = normalizeSectionsConfig(cs);
}
