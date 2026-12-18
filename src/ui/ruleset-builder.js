/**
 * Visual Stat Sheet & Ruleset Customizer Modal (#gf-ruleset-builder).
 * Clone any of the 5 starter templates or Blank, edit arbitrary Attributes, Modifier Modes,
 * Role Bindings, Custom Saves, Derived Sheet Formulas, Leveling (advancement profile), and Toggleable Sheet Sections.
 */

import { deepClone } from '../core/store/json-patch.js';
import {
    RULESET_PACKS,
    MODIFIER_MODES,
    DEFAULT_SHEET_SECTIONS,
    createBlankCustomSchema,
    normalizeCustomRuleset,
} from '../core/rulesets/rulesets.js';
import { normalizeProgression, normalizeProgressionPool, getProgressionPreset, PROGRESSION_PRESETS, validateProgressionConfig } from '../core/rulesets/progression.js';
import { confirmProgressionSystemSwitch } from './point-allocation-modal.js';
import { alertDialog } from './dialogs.js';
import { levelingSectionHtml, bindLeveling, applyAdvancementPreset, advancementErrors } from './leveling-editor.js';

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function openRulesetBuilder({ runtime, onApply }) {
    document.getElementById('gf-ruleset-builder')?.remove();
    let draft = deepClone(runtime.getActiveSchema());
    const backdrop = document.createElement('div');
    backdrop.id = 'gf-ruleset-builder';
    backdrop.className = 'gf-modal-backdrop';

    function prog() {
        draft.progression = draft.progression || normalizeProgression({});
        draft.progression.pools = draft.progression.pools || [];
        return draft.progression;
    }

    function progressionSectionHtml() {
        const p = prog();
        const errs = validateProgressionConfig(p, (draft.attributes || []).map(a => a.id));
        const field = (idx, f, label, val, opts = {}) => `
            <div class="gf-form-row"><label>${label}</label>
                <input class="gf-input rb-pool-f ${opts.code ? 'gf-code' : ''}" data-idx="${idx}" data-f="${f}" ${opts.type ? `type="${opts.type}"` : ''} value="${esc(val ?? '')}" placeholder="${esc(opts.ph || '')}" ${errs[`${idx}.${f}`] ? 'style="border-color:var(--gf-danger);"' : ''} />
                ${errs[`${idx}.${f}`] ? `<div class="gf-muted-sm" style="color:var(--gf-danger);">${esc(errs[`${idx}.${f}`])}</div>` : ''}
            </div>`;
        return `
            <div class="gf-section-label">Point Allocation (Level-Up Points)</div>
            <div class="gf-mod-grid">
                <label class="gf-toggle-row"><input type="checkbox" class="rb-prog-flag" data-f="enabled" ${p.enabled ? 'checked' : ''} /><span>Enabled: players spend points from the sheet</span></label>
                <label class="gf-toggle-row"><input type="checkbox" class="rb-prog-flag" data-f="respec" ${p.respec ? 'checked' : ''} /><span>Allow full respec (refund all)</span></label>
                <label class="gf-toggle-row"><input type="checkbox" class="rb-prog-flag" data-f="aiBonusAwards" ${p.aiBonusAwards ? 'checked' : ''} /><span>AI may award bonus points</span></label>
            </div>
            <div class="gf-chips">
                <span class="gf-muted-sm">Presets:</span>
                ${Object.keys(PROGRESSION_PRESETS).map(id => `<button type="button" class="gf-btn-xs rb-prog-preset" data-id="${id}">${esc(RULESET_PACKS[id]?.name || id)}</button>`).join('')}
                <button type="button" class="gf-btn-xs gf-btn-primary rb-pool-add" data-target="attributes">+ Attribute Pool</button>
                <button type="button" class="gf-btn-xs gf-btn-primary rb-pool-add" data-target="skills">+ Skill Rank Pool</button>
            </div>
            <div class="gf-muted-sm">Formulas can use <code>level</code>, stat scores (e.g. <code>INT</code>), modifiers (<code>mod.INT</code>) and, in cost, <code>val</code> (current score or bought ranks). Functions: min, max, floor, ceil, round, clamp, pow. Caps use each stat's max.</div>
            ${p.pools.map((pool, idx) => `
                <div class="gf-card">
                    <div class="gf-card-title">
                        <span>${esc(pool.label || pool.id)} <span class="gf-badge">${pool.target === 'skills' ? 'Skill ranks' : 'Attributes'}</span></span>
                        <button type="button" class="gf-icon-btn rb-pool-del" data-idx="${idx}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                    </div>
                    <div class="gf-form-grid">
                        ${field(idx, 'label', 'Name', pool.label)}
                        <div class="gf-form-row"><label>Buys</label>
                            <select class="gf-input rb-pool-f" data-idx="${idx}" data-f="target">
                                <option value="attributes" ${pool.target !== 'skills' ? 'selected' : ''}>Attributes</option>
                                <option value="skills" ${pool.target === 'skills' ? 'selected' : ''}>Skill ranks</option>
                            </select>
                        </div>
                        ${field(idx, 'perLevel', 'Points per level (formula)', pool.perLevel, { code: true, ph: '2' })}
                        ${field(idx, 'everyNLevels', 'Grant every N levels', pool.everyNLevels, { type: 'number' })}
                        ${field(idx, 'atCreation', 'Creation budget', pool.atCreation, { type: 'number' })}
                        ${field(idx, 'cost', 'Cost per +1 (formula)', pool.cost, { code: true, ph: '1' })}
                        ${field(idx, 'maxPerLevel', 'Max +N per target per level (blank = none)', pool.maxPerLevel, { type: 'number' })}
                        ${field(idx, 'allowedTargets', `Only these ${pool.target === 'skills' ? 'skills' : 'stats'} (comma list, blank = all)`, (pool.allowedTargets || []).join(', '))}
                        ${pool.target === 'skills' ? field(idx, 'maxRank', 'Max bought ranks (formula, blank = none)', pool.maxRank, { code: true, ph: 'level + 3' }) : ''}
                        ${pool.target === 'skills' ? field(idx, 'trainCost', 'Cost to train a new skill (blank = not allowed)', pool.trainCost, { type: 'number' }) : ''}
                        <div class="gf-form-row"><label>Spends</label>
                            <select class="gf-input rb-pool-f" data-idx="${idx}" data-f="source">
                                <option value="level" ${pool.source !== 'currency' ? 'selected' : ''}>Points granted per level</option>
                                <option value="currency" ${pool.source === 'currency' ? 'selected' : ''}>Earned currency (skill-based systems)</option>
                            </select>
                        </div>
                    </div>
                </div>
            `).join('') || '<div class="gf-empty">No point pools yet. Add one or load a preset.</div>'}
        `;
    }

    function bindProgression() {
        backdrop.querySelectorAll('.rb-prog-flag').forEach(cb => cb.addEventListener('change', () => {
            prog()[cb.dataset.f] = cb.checked;
        }));
        backdrop.querySelectorAll('.rb-prog-preset').forEach(b => b.addEventListener('click', () => {
            const preset = getProgressionPreset(b.dataset.id);
            if (!preset) return;
            const p = prog();
            draft.progression = { ...preset, enabled: p.enabled, respec: p.respec, aiBonusAwards: p.aiBonusAwards };
            render();
        }));
        backdrop.querySelectorAll('.rb-pool-add').forEach(b => b.addEventListener('click', () => {
            const p = prog();
            const target = b.dataset.target;
            const base = target === 'skills'
                ? { id: `skill_${p.pools.length + 1}`, label: 'Skill Ranks', target, perLevel: '2', cost: '1', maxRank: 'level + 3' }
                : { id: `attr_${p.pools.length + 1}`, label: 'Attribute Points', target, perLevel: '2', cost: '1' };
            p.pools.push(normalizeProgressionPool(base, p.pools.length));
            render();
        }));
        backdrop.querySelectorAll('.rb-pool-del').forEach(b => b.addEventListener('click', () => {
            prog().pools.splice(Number(b.dataset.idx), 1);
            render();
        }));
        backdrop.querySelectorAll('.rb-pool-f').forEach(inp => inp.addEventListener('change', () => {
            const pool = prog().pools[Number(inp.dataset.idx)];
            if (!pool) return;
            const f = inp.dataset.f;
            const v = inp.value;
            if (f === 'allowedTargets') pool[f] = v.split(',').map(x => x.trim()).filter(Boolean);
            else if (['maxPerLevel', 'trainCost', 'maxRank'].includes(f)) pool[f] = v.trim() === '' ? null : v.trim();
            else pool[f] = v;
            if (f === 'source') { if (v === 'currency') pool.source = 'currency'; else delete pool.source; }
            if (f === 'target' || f === 'source' || ['perLevel', 'cost', 'maxRank'].includes(f)) render();
        }));
    }

    function render() {
        const attrIds = (draft.attributes || []).map(a => a.id);
        const attrOpts = (selected) => attrIds.map(id => `<option value="${esc(id)}" ${selected === id ? 'selected' : ''}>${esc(id)}</option>`).join('');

        backdrop.innerHTML = `
            <div class="gf-modal gf-combat-modal">
                <div class="gf-modal-header">
                    <strong><i class="fa-solid fa-gear" aria-hidden="true"></i> Stat Sheet & Ruleset Customizer — ${esc(draft.name)}</strong>
                    <div class="gf-header-right">
                        <button type="button" class="gf-btn-xs gf-rb-import"><i class="fa-solid fa-upload" aria-hidden="true"></i> Import JSON</button>
                        <button type="button" class="gf-btn-xs gf-rb-export"><i class="fa-solid fa-download" aria-hidden="true"></i> Export JSON</button>
                        <button type="button" class="gf-btn-xs gf-btn-primary gf-rb-save">Save & Apply System</button>
                        <button type="button" class="gf-icon-btn gf-rb-close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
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
                            <span class="gf-chip">${esc(a.id)} (${esc(a.label)}: ${a.default}) <button type="button" class="gf-icon-btn gf-del-attr" data-idx="${idx}" style="padding:0 3px;"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></span>
                        `).join('')}
                    </div>

                    <div class="gf-section-label">Combat Role Bindings</div>
                    <div class="gf-form-grid">
                        <div class="gf-form-row"><label>Melee Stat</label><select class="gf-input rb-role" data-role="meleeStat">${attrOpts(draft.roles?.meleeStat)}</select></div>
                        <div class="gf-form-row"><label>Ranged Stat</label><select class="gf-input rb-role" data-role="rangedStat">${attrOpts(draft.roles?.rangedStat)}</select></div>
                        <div class="gf-form-row"><label>Defense/AC Stat</label><select class="gf-input rb-role" data-role="defenseStat">${attrOpts(draft.roles?.defenseStat)}</select></div>
                        <div class="gf-form-row"><label>Caster Stat</label><select class="gf-input rb-role" data-role="casterStat">${attrOpts(draft.roles?.casterStat)}</select></div>
                    </div>

                    ${levelingSectionHtml(draft, { unit: runtime.store?.getState?.('rpgSheet')?.pc || null })}

                    ${progressionSectionHtml()}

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

        bindProgression();
        bindLeveling(backdrop, () => draft, render);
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
                } catch (err) { alertDialog(err.message, { title: 'Invalid ruleset JSON' }); }
            });
            inp.click();
        });
        backdrop.querySelector('.gf-rb-save').addEventListener('click', async (e) => {
            const errs = validateProgressionConfig(prog(), (draft.attributes || []).map(a => a.id));
            if (Object.keys(errs).length) {
                alertDialog(Object.values(errs).join('\n'), { title: 'Fix the Point Allocation formulas first' });
                return;
            }
            const advErrs = advancementErrors(draft);
            if (Object.keys(advErrs).length) {
                alertDialog(Object.entries(advErrs).map(([k, v]) => `${k}: ${v}`).join('\n'), { title: 'Fix the Leveling settings first' });
                return;
            }
            const norm = normalizeCustomRuleset(draft);
            const btn = e.currentTarget;
            btn.disabled = true;
            const ok = await confirmProgressionSystemSwitch(runtime, norm.id);
            btn.disabled = false;
            if (!ok || !backdrop.isConnected) return;
            onApply?.(norm);
            backdrop.remove();
        });
        backdrop.querySelectorAll('.gf-rb-tpl').forEach(b => b.addEventListener('click', () => {
            draft = deepClone(RULESET_PACKS[b.dataset.tpl]);
            applyAdvancementPreset(draft, b.dataset.tpl);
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
