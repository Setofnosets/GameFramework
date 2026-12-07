/**
 * Visual Stat Sheet & Ruleset Customizer Modal (#gf-ruleset-builder).
 * Clone any of the 5 starter templates or Blank, edit arbitrary Attributes, Modifier Modes,
 * Role Bindings, Custom Saves, Derived Sheet Formulas, and Toggleable Sheet Sections.
 */

import { deepClone } from '../core/store/json-patch.js';
import {
    RULESET_PACKS,
    MODIFIER_MODES,
    DEFAULT_SHEET_SECTIONS,
    createBlankCustomSchema,
    normalizeCustomRuleset,
} from '../core/rulesets/rulesets.js';

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function openRulesetBuilder({ runtime, onApply }) {
    document.getElementById('gf-ruleset-builder')?.remove();
    let draft = deepClone(runtime.getActiveSchema());
    const backdrop = document.createElement('div');
    backdrop.id = 'gf-ruleset-builder';
    backdrop.className = 'gf-modal-backdrop';

    function render() {
        const attrIds = (draft.attributes || []).map(a => a.id);
        const attrOpts = (selected) => attrIds.map(id => `<option value="${esc(id)}" ${selected === id ? 'selected' : ''}>${esc(id)}</option>`).join('');

        backdrop.innerHTML = `
            <div class="gf-modal gf-combat-modal">
                <div class="gf-modal-header">
                    <strong>⚙ Stat Sheet & Ruleset Customizer — ${esc(draft.name)}</strong>
                    <div class="gf-header-right">
                        <button type="button" class="gf-btn-xs gf-rb-import">⬆ Import JSON</button>
                        <button type="button" class="gf-btn-xs gf-rb-export">⬇ Export JSON</button>
                        <button type="button" class="gf-btn-xs gf-btn-primary gf-rb-save">Save & Apply System</button>
                        <button type="button" class="gf-icon-btn gf-rb-close">✕</button>
                    </div>
                </div>
                <div class="gf-modal-body">
                    <div class="gf-section-label">Clone Starter Template</div>
                    <div class="gf-chips">
                        ${Object.values(RULESET_PACKS).map(p => `<button type="button" class="gf-btn-xs gf-rb-tpl" data-tpl="${p.id}">${esc(p.name)}</button>`).join('')}
                        <button type="button" class="gf-btn-xs gf-rb-blank">+ Blank Custom</button>
                    </div>
                    <div class="gf-form-inline">
                        <input id="rb-ai-prompt" class="gf-input" style="flex:1;" placeholder="✨ AI Ruleset Builder: describe your custom stat system..." />
                        <button type="button" id="rb-ai-go" class="gf-btn-xs gf-btn-primary">Generate</button>
                    </div>

                    <div class="gf-form-grid">
                        <div class="gf-form-row"><label>System Name</label><input id="rb-name" class="gf-input" value="${esc(draft.name)}" /></div>
                        <div class="gf-form-row"><label>Modifier Formula Mode</label>
                            <select id="rb-mod-mode" class="gf-input">
                                ${MODIFIER_MODES.map(m => `<option value="${m.id}" ${draft.modifierMode === m.id ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}
                            </select>
                        </div>
                    </div>
                    ${draft.modifierMode === 'custom' ? `<div class="gf-form-row"><label>Custom Modifier Formula (uses \`val\`)</label><input id="rb-custom-mod" class="gf-input gf-code" value="${esc(draft.customModifierFormula || 'floor(val / 3)')}" /></div>` : ''}

                    <div class="gf-section-label">Custom Attributes (${draft.attributes.length})</div>
                    <div class="gf-form-inline">
                        <input id="rb-new-attr-id" class="gf-input" placeholder="Abbr (e.g. PER, LUK)" style="width:120px;" />
                        <input id="rb-new-attr-label" class="gf-input" placeholder="Full Name (e.g. Perception)" style="flex:1;" />
                        <input id="rb-new-attr-def" type="number" class="gf-input" value="6" style="width:70px;" />
                        <button type="button" id="rb-add-attr" class="gf-btn-xs gf-btn-primary">+ Add Stat</button>
                    </div>
                    <div class="gf-chips">
                        ${draft.attributes.map((a, idx) => `
                            <span class="gf-chip">${esc(a.id)} (${esc(a.label)}: ${a.default}) <button type="button" class="gf-icon-btn gf-del-attr" data-idx="${idx}" style="padding:0 3px;">✕</button></span>
                        `).join('')}
                    </div>

                    <div class="gf-section-label">Combat Role Bindings</div>
                    <div class="gf-form-grid">
                        <div class="gf-form-row"><label>Melee Stat</label><select class="gf-input rb-role" data-role="meleeStat">${attrOpts(draft.roles?.meleeStat)}</select></div>
                        <div class="gf-form-row"><label>Ranged Stat</label><select class="gf-input rb-role" data-role="rangedStat">${attrOpts(draft.roles?.rangedStat)}</select></div>
                        <div class="gf-form-row"><label>Defense/AC Stat</label><select class="gf-input rb-role" data-role="defenseStat">${attrOpts(draft.roles?.defenseStat)}</select></div>
                        <div class="gf-form-row"><label>Caster Stat</label><select class="gf-input rb-role" data-role="casterStat">${attrOpts(draft.roles?.casterStat)}</select></div>
                    </div>

                    <div class="gf-section-label">Toggleable Sheet Sections</div>
                    <div class="gf-mod-grid">
                        ${Object.keys(DEFAULT_SHEET_SECTIONS).map(sec => `
                            <label class="gf-toggle-row">
                                <input type="checkbox" class="rb-sec" data-sec="${sec}" ${draft.sections?.[sec] !== false ? 'checked' : ''} />
                                <span>${sec}</span>
                            </label>
                        `).join('')}
                    </div>
                </div>
            </div>
        `;

        backdrop.querySelector('.gf-rb-close').addEventListener('click', () => backdrop.remove());
        backdrop.querySelector('.gf-rb-export')?.addEventListener('click', () => {
            const json = JSON.stringify(normalizeCustomRuleset(draft), null, 2);
            const blob = new Blob([json], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${draft.id || 'ruleset'}.ruleset.json`;
            a.click();
            URL.revokeObjectURL(url);
        });
        backdrop.querySelector('.gf-rb-import')?.addEventListener('click', () => {
            const inp = document.createElement('input');
            inp.type = 'file';
            inp.accept = '.json,application/json';
            inp.addEventListener('change', async () => {
                const file = inp.files?.[0];
                if (!file) return;
                try {
                    draft = normalizeCustomRuleset(JSON.parse(await file.text()));
                    render();
                } catch (err) { window.alert(`Invalid ruleset JSON: ${err.message}`); }
            });
            inp.click();
        });
        backdrop.querySelector('.gf-rb-save').addEventListener('click', () => {
            const norm = normalizeCustomRuleset(draft);
            onApply?.(norm);
            backdrop.remove();
        });
        backdrop.querySelectorAll('.gf-rb-tpl').forEach(b => b.addEventListener('click', () => {
            draft = deepClone(RULESET_PACKS[b.dataset.tpl]);
            render();
        }));
        backdrop.querySelector('.gf-rb-blank').addEventListener('click', () => {
            draft = createBlankCustomSchema('My Custom RPG');
            render();
        });
        backdrop.querySelector('#rb-name').addEventListener('change', e => { draft.name = e.target.value; });
        backdrop.querySelector('#rb-mod-mode').addEventListener('change', e => { draft.modifierMode = e.target.value; render(); });
        backdrop.querySelector('#rb-custom-mod')?.addEventListener('change', e => { draft.customModifierFormula = e.target.value; });
        backdrop.querySelector('#rb-add-attr').addEventListener('click', () => {
            const id = backdrop.querySelector('#rb-new-attr-id').value.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '');
            const label = backdrop.querySelector('#rb-new-attr-label').value.trim() || id;
            const def = Number(backdrop.querySelector('#rb-new-attr-def').value) || 6;
            if (!id || draft.attributes.some(a => a.id === id)) return;
            draft.attributes.push({ id, label, default: def, min: 0, max: 99 });
            render();
        });
        backdrop.querySelectorAll('.gf-del-attr').forEach(b => b.addEventListener('click', () => {
            draft.attributes.splice(Number(b.dataset.idx), 1);
            render();
        }));
        backdrop.querySelectorAll('.rb-role').forEach(sel => sel.addEventListener('change', () => {
            draft.roles = { ...(draft.roles || {}), [sel.dataset.role]: sel.value };
        }));
        backdrop.querySelectorAll('.rb-sec').forEach(cb => cb.addEventListener('change', () => {
            draft.sections = { ...(draft.sections || DEFAULT_SHEET_SECTIONS), [cb.dataset.sec]: cb.checked };
        }));
        backdrop.querySelector('#rb-ai-go').addEventListener('click', async () => {
            const desc = backdrop.querySelector('#rb-ai-prompt').value.trim();
            if (!desc) return;
            const btn = backdrop.querySelector('#rb-ai-go');
            btn.disabled = true;
            btn.textContent = '…';
            try {
                const res = await runtime.generateCustomRulesetWithAi(desc);
                if (res.ok && res.schema) { draft = res.schema; render(); }
            } finally {
                btn.disabled = false;
                btn.textContent = 'Generate';
            }
        });
    }

    document.body.appendChild(backdrop);
    render();
}
