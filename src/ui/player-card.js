/**
 * HUD "Card" tab: the automatic narrative player card shown while the RPG Sheet module is off.
 * Reads and writes the rpgSheet store slice (see src/modules/player-card.js) through user edits.
 */

import { deepClone } from '../core/store/json-patch.js';
import { playerCardProfile } from '../modules/player-card.js';
import { unitPools, blockFlags, normalizeResourceDef, DEFAULT_VITALS } from '../core/entities/card-profiles.js';
import { resolveSectionLayout } from '../core/entities/card-sections.js';
import { sectionKvHtml, sectionInputsHtml, readSectionInputs, mergeSectionInputs, addCardSectionFormHtml, readAddCardSectionForm } from './card-sections-ui.js';
import { normalizeRichEntry } from '../modules/rpg-sheet.js';
import { tipAttr } from './tooltip.js';
import { openSaveToLibraryDialog } from './character-library-modal.js';
import { extractCharacterFromSheetUnit } from '../core/entities/character-library.js';
import { getContext } from '../host/st.js';

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function meterHtml(r) {
    const pct = Math.round((r.cur / Math.max(1, r.max)) * 100);
    return `
        <div class="gf-meter-row">
            <div class="gf-meter-label"><span>${esc(r.label)}</span><span>${r.cur}/${r.max}</span></div>
            <div class="gf-meter-track"><div class="gf-meter-fill" style="width:${pct}%"></div></div>
        </div>`;
}

function unitCardHtml(runtime, unit, key, userName) {
    const cfg = runtime.getConfig();
    const profile = playerCardProfile(cfg, unit);
    const f = blockFlags(profile, 'show');
    const name = key === 'pc' && (!unit.name || unit.name === 'Hero') && userName ? userName : (unit.name || 'Hero');
    const identity = f.identity ? [unit.species, unit.gender].filter(Boolean).map(esc).join(' · ') : '';
    const vitals = [
        f.hp ? { label: profile.vitals.hp.label, cur: Number(unit.hp) || 0, max: Number(unit.maxHp) || 1 } : null,
        f.willpower ? { label: profile.vitals.willpower.label, cur: Number(unit.willpower) || 0, max: Number(unit.maxWillpower) || 1 } : null,
    ].filter(Boolean);
    const pools = f.resources ? unitPools(unit, profile) : [];
    const sections = f.sections ? sectionKvHtml(resolveSectionLayout(cfg, unit), unit.sections) : '';
    return `
        <div class="gf-card">
            <div class="gf-card-title">
                <span>${esc(name)}${identity ? ` <span class="gf-badge">${identity}</span>` : ''}</span>
                <div class="gf-chips" style="margin:0;">
                    <button type="button" class="gf-btn-xs gf-pcard-edit" data-k="${esc(key)}"><i class="fa-solid fa-pen" aria-hidden="true"></i> Edit</button>
                    <button type="button" class="gf-btn-xs gf-pcard-save" data-k="${esc(key)}" title="Save to Global Character Library"><i class="fa-solid fa-book" aria-hidden="true"></i> Save</button>
                </div>
            </div>
            ${f.identity && unit.appearance ? `<div class="gf-muted-sm">${esc(String(unit.appearance).slice(0, 200))}</div>` : ''}
            ${f.identity && unit.personality ? `<div class="gf-kv"><span>Personality</span><span>${esc(String(unit.personality).slice(0, 160))}</span></div>` : ''}
            ${f.identity && unit.bio ? `<div class="gf-muted-sm" style="margin:4px 0;">${esc(String(unit.bio).slice(0, 200))}</div>` : ''}
            ${[...vitals, ...pools].map(meterHtml).join('')}
            ${sections}
            ${f.statuses && unit.statuses?.length ? `<div class="gf-section-label">Statuses</div><div class="gf-chips">${unit.statuses.map(s => {
                const r = normalizeRichEntry(s, 'Status');
                const tip = tipAttr({ title: r.name, badge: 'Status', description: r.description || 'Active condition.', effect: r.effect, meta: r.meta });
                return `<span class="gf-chip gf-has-tip" ${tip}>${esc(r.name)}</span>`;
            }).join('')}</div>` : ''}
            ${!sections && !pools.length && !(unit.statuses || []).length && !unit.appearance && !unit.personality && !unit.bio
                ? '<div class="gf-muted-sm">Empty card. Add goals, likes, fears or a meter with Edit; once it has content it is sent to the narrator and kept up to date by the Clerk.</div>'
                : ''}
        </div>`;
}

/** Renders the HUD "Card" tab into `container` and returns it. */
export function renderPlayerCardTab(runtime, container) {
    const rpg = runtime.store.getState('rpgSheet') || {};
    const userName = getContext()?.name1 || '';
    const party = Object.entries(rpg.party || {});
    container.innerHTML = `
        <div class="gf-muted-sm" style="margin-bottom:6px;">Narrative card (the RPG Sheet module is off): no dice, classes or combat numbers.</div>
        ${rpg.pc ? unitCardHtml(runtime, rpg.pc, 'pc', userName) : '<div class="gf-empty">No player card yet.</div>'}
        ${party.length ? `<div class="gf-section-label">Companions (${party.length})</div>${party.map(([k, m]) => unitCardHtml(runtime, m, k, '')).join('')}` : ''}
    `;
    container.querySelectorAll('.gf-pcard-edit').forEach(b => b.addEventListener('click', () => openPlayerCardEditor(runtime, b.dataset.k)));
    container.querySelectorAll('.gf-pcard-save').forEach(b => b.addEventListener('click', () => {
        const unit = b.dataset.k === 'pc' ? rpg.pc : rpg.party?.[b.dataset.k];
        if (unit) openSaveToLibraryDialog(runtime, extractCharacterFromSheetUnit(unit, { includeBuildSnapshot: false }), { hasBuildSnapshot: false });
    }));
    return container;
}

/** Small modal editor for the narrative card (identity, sections, statuses, meters, vital renames). */
export function openPlayerCardEditor(runtime, key = 'pc') {
    document.getElementById('gf-pcard-editor')?.remove();
    const rpg = runtime.store.getState('rpgSheet') || {};
    const source = key === 'pc' ? rpg.pc : rpg.party?.[key];
    if (!source) return;
    const unit = deepClone(source);
    const backdrop = document.createElement('div');
    backdrop.id = 'gf-pcard-editor';
    backdrop.className = 'gf-modal-backdrop';

    const sync = () => {
        const val = (id) => backdrop.querySelector(id)?.value.trim() ?? '';
        unit.name = val('#pce-name') || unit.name || 'Hero';
        for (const [f, id] of [['species', '#pce-species'], ['gender', '#pce-gender'], ['appearance', '#pce-appearance'], ['personality', '#pce-personality'], ['bio', '#pce-bio']]) {
            if (backdrop.querySelector(id)) unit[f] = val(id);
        }
        unit.sections = mergeSectionInputs(unit.sections, readSectionInputs(backdrop, 'pce-section'));
        const pools = { ...(unit.customPools || {}) };
        backdrop.querySelectorAll('.pce-pool-cur').forEach(inp => {
            const id = inp.dataset.pool;
            const max = Math.max(1, Number(backdrop.querySelector(`.pce-pool-max[data-pool="${CSS.escape(id)}"]`)?.value) || 1);
            pools[id] = { label: inp.dataset.label || id, cur: Math.max(0, Math.min(max, Number(inp.value) || 0)), max };
        });
        unit.customPools = pools;
        const wpOn = backdrop.querySelector('#pce-wp-on')?.checked;
        const wpLabel = val('#pce-wp-label') || DEFAULT_VITALS.willpower.label;
        const ov = { ...(unit.cardOverrides || {}) };
        if (wpOn) {
            ov.blocks = { ...(ov.blocks || {}), vitals: { show: true, inject: true, aiUpdate: true } };
            ov.vitals = { ...(ov.vitals || {}), hp: { on: false }, willpower: { on: true, label: wpLabel } };
            unit.willpower = Math.max(0, Number(backdrop.querySelector('#pce-wp-cur')?.value) || 0);
            unit.maxWillpower = Math.max(1, Number(backdrop.querySelector('#pce-wp-max')?.value) || 1);
        } else if (ov.blocks?.vitals) {
            delete ov.blocks.vitals;
            if (!Object.keys(ov.blocks).length) delete ov.blocks;
            delete ov.vitals;
        }
        if (Object.keys(ov).length) unit.cardOverrides = ov;
        else delete unit.cardOverrides;
    };

    const render = () => {
        const cfg = runtime.getConfig();
        const profile = playerCardProfile(cfg, unit);
        const pools = unitPools(unit, profile);
        const wpOn = Boolean(profile.blocks.vitals?.show && profile.vitals.willpower.on);
        const layout = resolveSectionLayout(cfg, unit);
        backdrop.innerHTML = `
            <div class="gf-modal">
                <div class="gf-modal-header">
                    <strong><i class="fa-solid fa-id-card" aria-hidden="true"></i> Player Card — ${esc(unit.name || 'Hero')}</strong>
                    <div class="gf-header-right">
                        <button type="button" class="gf-btn-xs gf-btn-primary pce-save">Save Card</button>
                        <button type="button" class="gf-icon-btn pce-close" aria-label="Close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                    </div>
                </div>
                <div class="gf-modal-body">
                    <div class="gf-form-grid">
                        <div class="gf-form-row"><label>Name</label><input id="pce-name" class="gf-input" value="${esc(unit.name || '')}" /></div>
                        <div class="gf-form-row"><label>Species</label><input id="pce-species" class="gf-input" value="${esc(unit.species || '')}" /></div>
                        <div class="gf-form-row"><label>Gender</label><input id="pce-gender" class="gf-input" value="${esc(unit.gender || '')}" /></div>
                        <div class="gf-form-row"><label>Appearance</label><input id="pce-appearance" class="gf-input" value="${esc(unit.appearance || '')}" /></div>
                        <div class="gf-form-row"><label>Personality</label><input id="pce-personality" class="gf-input" value="${esc(unit.personality || '')}" /></div>
                    </div>
                    <div class="gf-form-row"><label>Bio</label><textarea id="pce-bio" class="gf-input" rows="2">${esc(unit.bio || '')}</textarea></div>
                    <div class="gf-section-label">Card Sections</div>
                    <div class="gf-grid-2" style="gap:6px;">
                        ${sectionInputsHtml(layout, unit.sections, { cls: 'pce-section' })}
                        ${addCardSectionFormHtml('pce-cs')}
                    </div>
                    <div class="gf-section-label">Meters</div>
                    <div class="gf-form-inline" style="flex-wrap:wrap;gap:6px;">
                        ${pools.map(r => `
                            <span class="gf-chip">${esc(r.label)}:
                                <input type="number" class="gf-input pce-pool-cur" data-pool="${esc(r.id)}" data-label="${esc(r.label)}" value="${r.cur}" style="width:50px;" /> /
                                <input type="number" class="gf-input pce-pool-max" data-pool="${esc(r.id)}" value="${r.max}" style="width:50px;" />
                                ${r.defined ? '' : `<button type="button" class="gf-icon-btn pce-pool-del" data-pool="${esc(r.id)}" aria-label="Remove ${esc(r.label)}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>`}
                            </span>`).join('') || '<span class="gf-muted-sm">No meters yet (e.g. Stress, Hunger, Corruption).</span>'}
                    </div>
                    <div class="gf-form-inline">
                        <input id="pce-pool-label" class="gf-input" placeholder="New meter (e.g. Stress)" style="flex:1;" />
                        <input id="pce-pool-max" type="number" class="gf-input" value="10" min="1" style="width:70px;" title="Max" />
                        <button type="button" id="pce-pool-add" class="gf-btn-xs">+ Add Meter</button>
                    </div>
                    <label class="gf-toggle-row"><input id="pce-wp-on" type="checkbox" ${wpOn ? 'checked' : ''} /><span>Track Willpower on this card, renamed as:</span></label>
                    <div class="gf-form-inline" ${wpOn ? '' : 'style="display:none;"'}>
                        <input id="pce-wp-label" class="gf-input" value="${esc(profile.vitals.willpower.label)}" placeholder="Stress, Sanity, Humanity..." style="flex:1;" />
                        <input id="pce-wp-cur" type="number" class="gf-input" value="${unit.willpower ?? 20}" style="width:60px;" /> /
                        <input id="pce-wp-max" type="number" class="gf-input" value="${unit.maxWillpower ?? 20}" style="width:60px;" />
                    </div>
                    <div class="gf-section-label">Statuses (${(unit.statuses || []).length})</div>
                    <div class="gf-form-inline">
                        <input id="pce-st-name" class="gf-input" placeholder="Status (e.g. Exhausted)" style="flex:1;" />
                        <button type="button" id="pce-st-add" class="gf-btn-xs">+ Add Status</button>
                    </div>
                    <div class="gf-chips">${(unit.statuses || []).map((st, i) => `<span class="gf-chip">${esc(typeof st === 'string' ? st : st?.name)} <button type="button" class="gf-icon-btn pce-st-del" data-i="${i}" aria-label="Remove status"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></span>`).join('')}</div>
                </div>
            </div>`;

        backdrop.querySelector('.pce-close').addEventListener('click', () => backdrop.remove());
        backdrop.querySelector('.pce-save').addEventListener('click', () => {
            sync();
            const fields = ['name', 'species', 'gender', 'appearance', 'personality', 'bio', 'sections', 'customSections', 'statuses', 'customPools', 'willpower', 'maxWillpower'];
            const patch = Object.fromEntries(fields.map(f => [f, deepClone(unit[f] ?? (f === 'customSections' || f === 'statuses' ? [] : f === 'sections' || f === 'customPools' ? {} : ''))]));
            if (key === 'pc') {
                runtime.store.recordUserEdit('rpgSheet', { delta: { pc: { ...patch, cardOverrides: unit.cardOverrides || null } }, summary: `Edited ${unit.name}'s card` });
            } else {
                runtime.store.recordUserEdit('rpgSheet', { delta: { partyUpdate: { key, patch: { ...patch, cardOverrides: unit.cardOverrides || null } } }, summary: `Edited ${unit.name}'s card` });
            }
            backdrop.remove();
        });
        backdrop.querySelector('#pce-wp-on')?.addEventListener('change', () => { sync(); render(); });
        backdrop.querySelector('#pce-pool-add')?.addEventListener('click', () => {
            const def = normalizeResourceDef({ label: backdrop.querySelector('#pce-pool-label')?.value, max: backdrop.querySelector('#pce-pool-max')?.value });
            if (!def) return;
            sync();
            unit.customPools = { ...(unit.customPools || {}) };
            if (!unit.customPools[def.id]) unit.customPools[def.id] = { label: def.label, cur: 0, max: def.max };
            render();
        });
        backdrop.querySelectorAll('.pce-pool-del').forEach(b => b.addEventListener('click', () => {
            sync();
            delete unit.customPools?.[b.dataset.pool];
            render();
        }));
        backdrop.querySelector('#pce-st-add')?.addEventListener('click', () => {
            const name = backdrop.querySelector('#pce-st-name')?.value.trim();
            if (!name) return;
            sync();
            unit.statuses = [...(unit.statuses || []), name];
            render();
        });
        backdrop.querySelectorAll('.pce-st-del').forEach(b => b.addEventListener('click', () => {
            sync();
            unit.statuses.splice(Number(b.dataset.i), 1);
            render();
        }));
        backdrop.querySelector('#pce-cs-add')?.addEventListener('click', () => {
            sync();
            const def = readAddCardSectionForm(backdrop, 'pce-cs', resolveSectionLayout(runtime.getConfig(), unit, { includeHidden: true }).map(e => e.id));
            if (!def) return;
            unit.customSections = [...(unit.customSections || []), def];
            render();
        });
        backdrop.querySelectorAll('.gf-card-section-remove').forEach(b => b.addEventListener('click', (e) => {
            e.preventDefault();
            sync();
            unit.customSections = (unit.customSections || []).filter(d => d.id !== b.dataset.section);
            if (unit.sections) delete unit.sections[b.dataset.section];
            render();
        }));
    };

    document.body.appendChild(backdrop);
    render();
}
