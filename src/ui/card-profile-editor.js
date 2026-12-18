/**
 * Card Profile editor (Ruleset Builder) and per-character card override editor (Sheet Editor).
 * Thin DOM layer over src/core/entities/card-profiles.js.
 */

import {
    CARD_BLOCKS,
    CARD_PROFILE_PRESETS,
    DEFAULT_VITALS,
    resolveCardProfile,
    normalizeCardProfile,
    normalizeCardOverrides,
    normalizeResourceDef,
    legacySectionsFromProfile,
    combatVitalsWarning,
    advancementHasLevels,
    unitPools,
    isBlockOn,
} from '../core/entities/card-profiles.js';

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const SW_LABELS = { show: 'Card', inject: 'Prompt', aiUpdate: 'AI' };
const SW_TITLES = {
    show: 'Shown on the card / HUD',
    inject: 'Sent to the narrator in the prompt',
    aiUpdate: 'The Clerk may update it (and sees it in its JSON schema)',
};

function blockTable(profile, { cls, disabledIds = new Set(), noteFor = () => '' }) {
    const rows = CARD_BLOCKS.map(b => {
        const dis = disabledIds.has(b.id);
        const note = noteFor(b.id);
        return `<tr>
            <td title="${esc(b.hint || '')}">${esc(b.label)}${note ? ` <span class="gf-muted-sm">${esc(note)}</span>` : ''}</td>
            ${['show', 'inject', 'aiUpdate'].map(k => `<td style="text-align:center;"><input type="checkbox" class="${cls}" data-block="${b.id}" data-sw="${k}" ${profile.blocks[b.id]?.[k] ? 'checked' : ''} ${dis ? 'disabled' : ''} aria-label="${esc(`${b.label}: ${SW_TITLES[k]}`)}" /></td>`).join('')}
        </tr>`;
    }).join('');
    return `
        <div style="overflow:auto;max-height:320px;">
            <table class="gf-table" style="width:100%;border-collapse:collapse;font-size:0.92em;">
                <thead><tr><th style="text-align:left;">Block</th>${['show', 'inject', 'aiUpdate'].map(k => `<th title="${esc(SW_TITLES[k])}">${SW_LABELS[k]}</th>`).join('')}</tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>`;
}

function vitalsHtml(vitals, cls) {
    return `<div class="gf-form-grid">${['hp', 'willpower'].map(k => `
        <div class="gf-form-row"><label>${k === 'hp' ? 'HP' : 'Willpower'} (rename, e.g. ${k === 'hp' ? 'Stamina, Health' : 'Stress, Sanity, Humanity'})</label>
            <div class="gf-form-inline" style="margin:0;">
                <input type="checkbox" class="${cls}-on" data-vital="${k}" ${vitals[k].on !== false ? 'checked' : ''} title="Track this vital on the card" aria-label="Show ${k}" />
                <input class="gf-input ${cls}-label" data-vital="${k}" value="${esc(vitals[k].label)}" placeholder="${esc(DEFAULT_VITALS[k].label)}" style="flex:1;" />
            </div>
        </div>`).join('')}</div>`;
}

/** Profile editor HTML for a schema draft (Ruleset Builder). */
export function cardProfileEditorHtml(draft, { config = null } = {}) {
    const p = resolveCardProfile(draft);
    const stored = draft.cardProfile ? normalizeCardProfile(draft.cardProfile) : null;
    const presetId = stored?.preset || 'full';
    const warn = combatVitalsWarning(config, draft);
    const noLevels = !advancementHasLevels(draft);
    return `
        <div class="gf-section-label">Character Card Profile</div>
        <div class="gf-muted-sm" style="margin-bottom:6px;">
            Pick what the character card shows, what is sent to the narrator (<b>Prompt</b>) and what the Clerk may update (<b>AI</b>).
            Hidden blocks are left out of the prompt and the Clerk schema to save tokens; their data is kept and returns when shown again.
            ${stored ? '' : '<br><b>Currently using the classic sheet sections</b> (changing anything here saves a profile with this system).'}
        </div>
        ${warn ? `<div class="gf-card" style="border-color:var(--gf-warn);"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> ${esc(warn)}</div>` : ''}
        <div class="gf-chips">
            ${Object.values(CARD_PROFILE_PRESETS).map(pr => `<button type="button" class="gf-btn-xs rb-cp-preset ${presetId === pr.id && stored ? 'gf-btn-primary' : ''}" data-id="${pr.id}" title="${esc(pr.description)}">${esc(pr.label)}</button>`).join('')}
            ${stored ? '<button type="button" class="gf-btn-xs rb-cp-legacy" title="Drop the profile and go back to the classic sheet sections">Use classic sections</button>' : ''}
        </div>
        ${presetId === 'custom' && stored ? `<div class="gf-muted-sm">Custom profile based on ${esc(CARD_PROFILE_PRESETS[stored.basedOn || 'full'].label)}.</div>` : ''}
        ${blockTable(p, { cls: 'rb-cp-sw', noteFor: id => (id === 'levelXp' && noLevels ? '(off: no advancement)' : '') })}
        <div class="gf-section-label">Vitals</div>
        ${vitalsHtml(p.vitals, 'rb-cp-vital')}
        <div class="gf-section-label">Custom Resources (${p.resources.length})</div>
        <div class="gf-muted-sm">Tracked pools with a current / max value (Stress, Mana, Ammo, Corruption ...). The Clerk can move them when Resources is AI-updatable.</div>
        <div class="gf-chips">${p.resources.map((r, i) => `
            <span class="gf-chip">${esc(r.label)} <span class="gf-muted-sm">(${r.start}/${r.max})</span>
                <button type="button" class="gf-icon-btn rb-cp-res-del" data-idx="${i}" style="padding:0 3px;" aria-label="Remove ${esc(r.label)}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </span>`).join('') || '<span class="gf-muted-sm">None yet.</span>'}
        </div>
        <div class="gf-form-inline">
            <input id="rb-cp-res-label" class="gf-input" placeholder="Resource name (e.g. Stress)" style="flex:1;" />
            <input id="rb-cp-res-max" type="number" class="gf-input" value="10" min="1" style="width:70px;" title="Max" />
            <input id="rb-cp-res-start" type="number" class="gf-input" value="0" min="0" style="width:70px;" title="Starting value" />
            <button type="button" id="rb-cp-res-add" class="gf-btn-xs gf-btn-primary">+ Add Resource</button>
        </div>
    `;
}

/** Wires the profile editor; `rerender()` redraws the builder. Mutates `draft.cardProfile`. */
export function bindCardProfileEditor(root, draft, rerender) {
    const ensure = () => {
        if (!draft.cardProfile) {
            const cur = resolveCardProfile(draft);
            draft.cardProfile = {
                preset: 'custom',
                basedOn: 'full',
                blocks: cur.blocks,
                vitals: { hp: { on: cur.vitals.hp.on, label: cur.vitals.hp.label }, willpower: { on: cur.vitals.willpower.on, label: cur.vitals.willpower.label } },
                resources: cur.resources,
            };
        }
        draft.cardProfile = normalizeCardProfile(draft.cardProfile);
        return draft.cardProfile;
    };
    root.querySelectorAll('.rb-cp-preset').forEach(b => b.addEventListener('click', () => {
        const prev = draft.cardProfile ? normalizeCardProfile(draft.cardProfile) : null;
        const id = b.dataset.id;
        draft.cardProfile = normalizeCardProfile({
            preset: id,
            basedOn: id === 'custom' ? (prev && prev.preset !== 'custom' ? prev.preset : (prev?.basedOn || 'full')) : undefined,
            blocks: id === 'custom' && prev ? prev.blocks : undefined,
            vitals: prev?.vitals,
            resources: prev?.resources,
        });
        rerender();
    }));
    root.querySelector('.rb-cp-legacy')?.addEventListener('click', () => {
        delete draft.cardProfile;
        rerender();
    });
    root.querySelectorAll('.rb-cp-sw').forEach(cb => cb.addEventListener('change', () => {
        const cp = ensure();
        if (cp.preset !== 'custom') {
            cp.basedOn = cp.preset;
            cp.preset = 'custom';
        }
        cp.blocks[cb.dataset.block] = { ...cp.blocks[cb.dataset.block], [cb.dataset.sw]: cb.checked };
        rerender();
    }));
    root.querySelectorAll('.rb-cp-vital-on').forEach(cb => cb.addEventListener('change', () => {
        const cp = ensure();
        cp.vitals[cb.dataset.vital] = { ...cp.vitals[cb.dataset.vital], on: cb.checked };
        rerender();
    }));
    root.querySelectorAll('.rb-cp-vital-label').forEach(inp => inp.addEventListener('change', () => {
        const cp = ensure();
        cp.vitals[inp.dataset.vital] = { ...cp.vitals[inp.dataset.vital], label: inp.value.trim() || DEFAULT_VITALS[inp.dataset.vital].label };
        rerender();
    }));
    root.querySelectorAll('.rb-cp-res-del').forEach(b => b.addEventListener('click', () => {
        const cp = ensure();
        cp.resources.splice(Number(b.dataset.idx), 1);
        rerender();
    }));
    root.querySelector('#rb-cp-res-add')?.addEventListener('click', () => {
        const def = normalizeResourceDef({
            label: root.querySelector('#rb-cp-res-label')?.value,
            max: root.querySelector('#rb-cp-res-max')?.value,
            start: root.querySelector('#rb-cp-res-start')?.value,
        });
        if (!def) return;
        const cp = ensure();
        if (cp.resources.some(r => r.id === def.id) || def.id === 'hp' || def.id === 'willpower') return;
        cp.resources.push(def);
        rerender();
    });
}

/** Before saving a schema: normalize the profile and mirror its show flags into legacy `sections`. */
export function finalizeCardProfileDraft(draft) {
    if (!draft?.cardProfile) return draft;
    draft.cardProfile = normalizeCardProfile(draft.cardProfile);
    draft.sections = { ...(draft.sections || {}), ...legacySectionsFromProfile(draft.cardProfile) };
    return draft;
}

// ── Per-character overrides (Sheet Editor) ───────────────────────────────

/**
 * Collapsible "Card for this character" block: preset override, per-block switches (stored only
 * where they differ from the system profile), vital renames and this character's resource values.
 */
export function cardOverrideEditorHtml(schema, unit) {
    const ov = normalizeCardOverrides(unit?.cardOverrides) || {};
    const eff = resolveCardProfile(schema, unit);
    const pools = unitPools(unit, eff);
    return `
        <details class="gf-card-overrides" ${ov.preset || ov.blocks || ov.vitals ? 'open' : ''} style="margin-top:6px;">
            <summary class="gf-section-label" style="cursor:pointer;">Card profile for this character ${ov.preset || ov.blocks || ov.vitals ? '<span class="gf-badge">Override</span>' : ''}</summary>
            <div class="gf-form-inline" style="margin-top:4px;">
                <label class="gf-muted-sm">Profile
                    <select id="se-cp-preset" class="gf-input">
                        <option value="" ${!ov.preset ? 'selected' : ''}>Same as system (${esc(CARD_PROFILE_PRESETS[resolveCardProfile(schema).preset]?.label || 'Full')})</option>
                        ${['full', 'lite_rpg', 'narrative'].map(id => `<option value="${id}" ${ov.preset === id ? 'selected' : ''}>${esc(CARD_PROFILE_PRESETS[id].label)}</option>`).join('')}
                    </select>
                </label>
                <button type="button" id="se-cp-reset" class="gf-btn-xs" title="Remove every override for this character">Clear overrides</button>
            </div>
            ${blockTable(eff, { cls: 'se-cp-sw' })}
            ${vitalsHtml(eff.vitals, 'se-cp-vital')}
            <div class="gf-section-label">Resources (${pools.length})</div>
            <div class="gf-form-inline" style="flex-wrap:wrap;gap:6px;">
                ${pools.map(r => `
                    <span class="gf-chip">${esc(r.label)}:
                        <input type="number" class="gf-input se-pool-cur" data-pool="${esc(r.id)}" data-label="${esc(r.label)}" value="${r.cur}" style="width:50px;" /> /
                        <input type="number" class="gf-input se-pool-max" data-pool="${esc(r.id)}" value="${r.max}" style="width:50px;" />
                        ${r.defined ? '' : `<button type="button" class="gf-icon-btn se-pool-del" data-pool="${esc(r.id)}" aria-label="Remove ${esc(r.label)}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>`}
                    </span>`).join('') || '<span class="gf-muted-sm">No resources. Add one for this character only:</span>'}
            </div>
            <div class="gf-form-inline">
                <input id="se-pool-new-label" class="gf-input" placeholder="New resource for this character (e.g. Ammo)" style="flex:1;" />
                <input id="se-pool-new-max" type="number" class="gf-input" value="10" min="1" style="width:70px;" title="Max" />
                <button type="button" id="se-pool-add" class="gf-btn-xs">+ Add</button>
            </div>
            ${!isBlockOn(eff, 'resources', 'show') && pools.length ? '<div class="gf-muted-sm">Resources are hidden on this card; values are kept.</div>' : ''}
        </details>`;
}

/**
 * Reads the override block into `unit` (cardOverrides + customPools). Switches equal to the
 * system profile (with the chosen preset) are not stored, so later system edits still apply.
 */
export function readCardOverrideInputs(root, unit, schema) {
    if (!root.querySelector('.gf-card-overrides') || !unit) return;
    const preset = root.querySelector('#se-cp-preset')?.value || '';
    const baseUnit = { cardOverrides: preset ? { preset } : null };
    const base = resolveCardProfile(schema, baseUnit);
    const prevPreset = normalizeCardOverrides(unit.cardOverrides)?.preset || '';
    const blocks = {};
    if (preset === prevPreset) {
        root.querySelectorAll('.se-cp-sw').forEach(cb => {
            const { block, sw } = cb.dataset;
            if (Boolean(base.blocks[block]?.[sw]) === cb.checked) return;
            (blocks[block] ||= {})[sw] = cb.checked;
        });
    }
    const vitals = {};
    for (const k of ['hp', 'willpower']) {
        const on = root.querySelector(`.se-cp-vital-on[data-vital="${k}"]`)?.checked;
        const label = root.querySelector(`.se-cp-vital-label[data-vital="${k}"]`)?.value.trim() || DEFAULT_VITALS[k].label;
        const v = {};
        if (typeof on === 'boolean' && on !== base.vitals[k].on) v.on = on;
        if (label !== base.vitals[k].label) v.label = label;
        if (Object.keys(v).length) vitals[k] = v;
    }
    const ov = normalizeCardOverrides({ preset: preset || undefined, blocks, vitals });
    if (ov) unit.cardOverrides = ov;
    else delete unit.cardOverrides;

    const pools = { ...(unit.customPools || {}) };
    root.querySelectorAll('.se-pool-cur').forEach(inp => {
        const id = inp.dataset.pool;
        const max = Math.max(1, Number(root.querySelector(`.se-pool-max[data-pool="${CSS.escape(id)}"]`)?.value) || 1);
        pools[id] = { label: inp.dataset.label || id, cur: Math.max(0, Math.min(max, Number(inp.value) || 0)), max };
    });
    unit.customPools = pools;
}

/** Binds the override block; `resync()` reads the form into the unit, `rerender()` redraws. */
export function bindCardOverrideEditor(root, getUnit, resync, rerender) {
    root.querySelector('#se-cp-preset')?.addEventListener('change', () => { resync(); rerender(); });
    root.querySelector('#se-cp-reset')?.addEventListener('click', () => {
        resync();
        delete getUnit().cardOverrides;
        rerender();
    });
    root.querySelectorAll('.se-pool-del').forEach(b => b.addEventListener('click', () => {
        resync();
        const u = getUnit();
        if (u.customPools) delete u.customPools[b.dataset.pool];
        rerender();
    }));
    root.querySelector('#se-pool-add')?.addEventListener('click', () => {
        const def = normalizeResourceDef({ label: root.querySelector('#se-pool-new-label')?.value, max: root.querySelector('#se-pool-new-max')?.value });
        if (!def) return;
        resync();
        const u = getUnit();
        u.customPools = { ...(u.customPools || {}) };
        if (!u.customPools[def.id]) u.customPools[def.id] = { label: def.label, cur: def.max, max: def.max };
        rerender();
    });
}
