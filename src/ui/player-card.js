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
import { thumbUrl, portraitHtml, portraitToggleHtml } from './portrait-thumb.js';
import { portraitOptions, portraitLookNote } from '../host/portrait-look.js';
import { tipAttr } from './tooltip.js';
import { openSaveToLibraryDialog } from './character-library-modal.js';
import { extractCharacterFromSheetUnit } from '../core/entities/character-library.js';
import { getContext, listCharacterCards, listSillyTavernPersonas } from '../host/st.js';
import { listLibraryCharacters, blobToDataUrl } from '../host/character-library.js';
import { gatherStoryContext } from '../host/story-context.js';
import { generateNarrativeCard, applyNarrativeFields, readCardFile } from '../host/narrative-card-generator.js';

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
                    <button type="button" class="gf-btn-xs gf-pcard-gen" data-k="${esc(key)}" title="Write this card with AI, from a character card, or both"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Generate</button>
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
                ? '<div class="gf-muted-sm">Empty card. Use Generate to write it with AI or from a character card, or fill it in with Edit. Once it has content it is sent to the narrator and kept up to date by the Clerk.</div>'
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
    container.querySelectorAll('.gf-pcard-gen').forEach(b => b.addEventListener('click', () => openPlayerCardEditor(runtime, b.dataset.k, { generate: true })));
    container.querySelectorAll('.gf-pcard-save').forEach(b => b.addEventListener('click', () => {
        const unit = b.dataset.k === 'pc' ? rpg.pc : rpg.party?.[b.dataset.k];
        if (unit) openSaveToLibraryDialog(runtime, extractCharacterFromSheetUnit(unit, { includeBuildSnapshot: false }), { hasBuildSnapshot: false });
    }));
    return container;
}

const GEN_SOURCES = [
    ['none', 'No character: AI writes a new one'],
    ['st_card', 'SillyTavern character card'],
    ['library', 'Character Library'],
    ['st_persona', 'SillyTavern persona'],
    ['file', 'Card file (.png / .json)'],
];

/** The "Generate" panel of the card editor. `gen` is its state, `items` the pickable characters. */
function generatePanelHtml(gen, items) {
    const picks = gen.type !== 'none' && gen.type !== 'file';
    const hasSource = gen.type !== 'none';
    const aiOn = gen.useAi || !hasSource;
    const dis = gen.busy ? 'disabled' : '';
    return `
        <details class="gf-card pce-gen" ${gen.open ? 'open' : ''}>
            <summary style="cursor:pointer;"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> <strong>Generate this card</strong></summary>
            <div class="gf-form-row" style="margin-top:8px;">
                <label for="pce-gen-type">Start from</label>
                <select id="pce-gen-type" class="gf-input" ${dis}>${GEN_SOURCES.map(([id, label]) => `<option value="${id}" ${gen.type === id ? 'selected' : ''}>${label}</option>`).join('')}</select>
            </div>
            ${picks ? `
                <div class="gf-form-row">
                    <span id="pce-gen-pick-label">Character</span>
                    ${gen.search || items.length > 12 ? `<input id="pce-gen-search" type="search" class="gf-input" autocomplete="off" placeholder="Type to narrow the list" aria-label="Search characters" value="${esc(gen.search)}" ${dis} />` : ''}
                    <div id="pce-gen-list" class="gf-pick-list" role="group" aria-labelledby="pce-gen-pick-label">${generateListHtml(gen, items)}</div>
                </div>` : ''}
            ${gen.type === 'file' ? `
                <div class="gf-form-inline" style="align-items:center;">
                    <input id="pce-gen-file" type="file" accept=".json,.png,application/json,image/png" style="display:none;" />
                    <button type="button" id="pce-gen-file-btn" class="gf-btn-xs" ${dis}><i class="fa-solid fa-upload" aria-hidden="true"></i> Choose file</button>
                    <span class="gf-muted-sm">${gen.fileCard ? esc(gen.fileCard.name || gen.fileCard.data?.name || 'Card loaded') : 'No file chosen.'}</span>
                </div>` : ''}
            ${hasSource ? `<label class="gf-toggle-row" title="Off: a free local parse that copies the text as it is. Long text stays on the card but is cut short in the prompt."><input id="pce-gen-ai" type="checkbox" ${gen.useAi ? 'checked' : ''} ${dis} /><span>Use AI to sort and shorten it to card length</span></label>` : ''}
            ${hasSource && !(gen.type === 'file' && gen.fileCard && !gen.filePortrait) ? portraitToggleHtml({ id: 'pce-gen-portrait', checked: gen.usePortrait, disabled: gen.busy }) : ''}
            ${hasSource && aiOn ? `<label class="gf-toggle-row"><input id="pce-gen-fit" type="checkbox" ${gen.fitStory ? 'checked' : ''} ${dis} /><span>Fit the character into the current story</span></label>` : ''}
            ${aiOn ? `
                <div class="gf-form-row">
                    <label for="pce-gen-concept">${hasSource ? 'Changes or directions (optional)' : 'Describe the character (optional)'}</label>
                    <textarea id="pce-gen-concept" class="gf-input" rows="2" placeholder="${hasSource ? 'e.g. Ten years older, and she lost the ship.' : 'e.g. A disgraced court physician hiding from her old patron. Blank: AI reads the story and decides.'}" ${dis}>${esc(gen.concept)}</textarea>
                </div>` : ''}
            <label class="gf-toggle-row"><input id="pce-gen-keep" type="checkbox" ${gen.keepFilled ? 'checked' : ''} ${dis} /><span>Keep what is already filled in</span></label>
            <div class="gf-chips">
                <button type="button" id="pce-gen-go" class="gf-btn gf-btn-primary" ${dis}>${gen.busy ? 'Working…' : (aiOn ? 'Generate' : 'Copy from character')}</button>
                ${gen.undo && !gen.busy ? '<button type="button" id="pce-gen-undo" class="gf-btn">Undo</button>' : ''}
            </div>
            <div class="gf-muted-sm" role="status">${esc(gen.status)}</div>
        </details>`;
}

/** Character rows with portraits, like the Character Creator's lists. The picked one is highlighted. */
function generateListHtml(gen, items) {
    const q = gen.search.trim().toLowerCase();
    const list = q ? items.filter(i => `${i.label} ${i.badge || ''}`.toLowerCase().includes(q)) : items;
    if (!list.length) return `<div class="gf-muted-sm">${items.length ? 'No matching characters.' : 'No characters found here.'}</div>`;
    return list.map(i => {
        const on = i.id === gen.pick;
        return `
            <button type="button" class="gf-card gf-cc-row gf-pick-row ${on ? 'is-selected' : ''}" data-id="${esc(i.id)}" aria-pressed="${on}" ${gen.busy ? 'disabled' : ''}>
                ${portraitHtml(i.portrait)}
                <span class="gf-cc-row-main"><strong>${esc(i.label)}</strong>${i.badge ? ` <span class="gf-badge">${esc(i.badge)}</span>` : ''}</span>
            </button>`;
    }).join('');
}

/** Small modal editor for the narrative card (identity, sections, statuses, meters, vital renames). */
export function openPlayerCardEditor(runtime, key = 'pc', { generate = false } = {}) {
    document.getElementById('gf-pcard-editor')?.remove();
    const rpg = runtime.store.getState('rpgSheet') || {};
    const source = key === 'pc' ? rpg.pc : rpg.party?.[key];
    if (!source) return;
    const unit = deepClone(source);
    const backdrop = document.createElement('div');
    backdrop.id = 'gf-pcard-editor';
    backdrop.className = 'gf-modal-backdrop';

    const gen = {
        open: generate, type: 'none', pick: '', search: '', fileCard: null, filePortrait: '', usePortrait: false, concept: '',
        useAi: true, fitStory: false, keepFilled: true, busy: false, status: '', undo: null,
    };
    let personas = [];
    let abort = null;
    const close = () => { abort?.abort(); backdrop.remove(); };
    listSillyTavernPersonas().then(list => {
        personas = list || [];
        if (gen.type === 'st_persona' && backdrop.isConnected) { sync(); render(); }
    }).catch(() => {});

    /** Characters of the chosen source type: { id, label, badge, portrait, data }. */
    const genItems = () => {
        if (gen.type === 'st_card') return listCharacterCards().map((c, i) => ({ id: c.avatar || `#${i}`, label: c.name, portrait: thumbUrl(c.avatar), data: c }));
        if (gen.type === 'library') return listLibraryCharacters().map(c => ({ id: c.id, label: c.name, badge: c.species, portrait: c.portrait, data: c }));
        if (gen.type === 'st_persona') return personas.map(p => ({ id: p.avatarId, label: p.name || p.avatarId, badge: p.isActive ? 'Active' : '', portrait: thumbUrl(p.avatarId, 'persona'), data: p }));
        return [];
    };

    const runGenerate = async () => {
        if (gen.busy) return;
        sync();
        let source = null;
        if (gen.type === 'file') source = gen.fileCard ? { type: 'st_card', data: gen.fileCard, portraitSrc: gen.filePortrait } : null;
        else if (gen.type !== 'none') {
            const item = genItems().find(i => i.id === gen.pick);
            source = item ? { type: gen.type, data: item.data } : null;
        }
        if (gen.type !== 'none' && !source) {
            gen.status = gen.type === 'file' ? 'Choose a card file first.' : 'Choose a character first.';
            render();
            return;
        }
        const useAi = gen.useAi || !source;
        const opts = { keepFilled: gen.keepFilled, newCharacter: Boolean(source) };
        gen.busy = true;
        gen.status = useAi ? 'Writing the card…' : 'Reading the character…';
        render();
        abort = new AbortController();
        const config = runtime.getConfig();
        let res;
        try {
            res = await generateNarrativeCard({
                unit: deepClone(unit),
                config,
                isPc: key === 'pc',
                userName: getContext()?.name1 || '',
                concept: gen.concept,
                source,
                useAi,
                fitStory: gen.fitStory,
                keepFilled: gen.keepFilled,
                storyContext: gatherStoryContext(runtime, { exclude: unit.name, detailed: true, maxChars: 9000 }),
                portrait: portraitOptions(config, gen.usePortrait && Boolean(source) && (gen.type !== 'file' || Boolean(gen.filePortrait)), config.workers?.overrides?.wizards),
                signal: abort.signal,
            });
        } catch (err) {
            res = { ok: false, error: String(err?.message || err) };
        }
        if (!backdrop.isConnected) return;
        sync(); // keep anything typed into the card while the AI was working
        gen.busy = false;
        if (res.ok) {
            gen.undo = deepClone(unit);
            Object.assign(unit, applyNarrativeFields(unit, res.fields, { ...opts, config }));
            gen.status = res.error
                ? `The AI did not answer (${res.error}), so the text was copied from the character as it is. Review it below.`
                : 'Done. Review it below, then press Save Card.';
            gen.status += portraitLookNote(res.portraitLook);
        } else {
            gen.status = res.error || 'Nothing was generated.';
        }
        render();
    };

    const sync = () => {
        gen.open = backdrop.querySelector('.pce-gen')?.open ?? gen.open;
        for (const [k, id, prop] of [
            ['type', '#pce-gen-type', 'value'], ['search', '#pce-gen-search', 'value'], ['concept', '#pce-gen-concept', 'value'],
            ['useAi', '#pce-gen-ai', 'checked'], ['fitStory', '#pce-gen-fit', 'checked'], ['usePortrait', '#pce-gen-portrait', 'checked'], ['keepFilled', '#pce-gen-keep', 'checked'],
        ]) {
            const el = backdrop.querySelector(id);
            if (el) gen[k] = el[prop];
        }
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

    const bindGenerate = () => {
        const $ = (id) => backdrop.querySelector(id);
        const rerender = () => { sync(); render(); };
        $('#pce-gen-type').addEventListener('change', () => {
            sync();
            Object.assign(gen, { pick: '', search: '', status: '' });
            render();
            if ($('#pce-gen-list')) $('#pce-gen-list').scrollTop = 0;
        });
        $('#pce-gen-ai')?.addEventListener('change', rerender);
        $('#pce-gen-search')?.addEventListener('input', () => {
            gen.search = $('#pce-gen-search').value;
            $('#pce-gen-list').innerHTML = generateListHtml(gen, genItems());
        });
        $('#pce-gen-list')?.addEventListener('click', (e) => {
            const row = e.target.closest('.gf-pick-row');
            if (!row) return;
            gen.pick = row.dataset.id;
            // Marked in place, so the list keeps its scroll position and keyboard focus.
            backdrop.querySelectorAll('.gf-pick-row').forEach(b => {
                b.classList.toggle('is-selected', b === row);
                b.setAttribute('aria-pressed', String(b === row));
            });
        });
        $('#pce-gen-file-btn')?.addEventListener('click', () => $('#pce-gen-file').click());
        $('#pce-gen-file')?.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
                gen.filePortrait = '';
                gen.fileCard = await readCardFile(file);
                if (/\.png$/i.test(file.name) || file.type === 'image/png') gen.filePortrait = await blobToDataUrl(file);
                gen.status = `Loaded "${file.name}".`;
            } catch (err) {
                gen.fileCard = null;
                gen.status = `Could not load ${file.name}: ${err?.message || err}`;
            }
            if (backdrop.isConnected) rerender();
        });
        $('#pce-gen-go').addEventListener('click', runGenerate);
        $('#pce-gen-undo')?.addEventListener('click', () => {
            sync();
            for (const k of Object.keys(unit)) delete unit[k];
            Object.assign(unit, gen.undo);
            gen.undo = null;
            gen.status = 'Restored the card from before Generate.';
            render();
        });
    };

    const render = () => {
        const cfg = runtime.getConfig();
        const profile = playerCardProfile(cfg, unit);
        const pools = unitPools(unit, profile);
        const wpOn = Boolean(profile.blocks.vitals?.show && profile.vitals.willpower.on);
        const layout = resolveSectionLayout(cfg, unit);
        const listTop = backdrop.querySelector('#pce-gen-list')?.scrollTop || 0;
        const scrollTop = backdrop.querySelector('.gf-modal-body')?.scrollTop || 0;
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
                    ${generatePanelHtml(gen, genItems())}
                    <div class="gf-form-grid">
                        <div class="gf-form-row"><label>Name</label><input id="pce-name" class="gf-input" value="${esc(unit.name || '')}" /></div>
                        <div class="gf-form-row"><label>Species</label><input id="pce-species" class="gf-input" value="${esc(unit.species || '')}" /></div>
                        <div class="gf-form-row"><label>Gender</label><input id="pce-gender" class="gf-input" value="${esc(unit.gender || '')}" /></div>
                    </div>
                    <div class="gf-form-row"><label>Appearance</label><textarea id="pce-appearance" class="gf-input" rows="2">${esc(unit.appearance || '')}</textarea></div>
                    <div class="gf-form-row"><label>Personality</label><textarea id="pce-personality" class="gf-input" rows="2">${esc(unit.personality || '')}</textarea></div>
                    <div class="gf-form-row"><label>Bio</label><textarea id="pce-bio" class="gf-input" rows="3">${esc(unit.bio || '')}</textarea></div>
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

        backdrop.querySelector('.gf-modal-body').scrollTop = scrollTop;
        if (backdrop.querySelector('#pce-gen-list')) backdrop.querySelector('#pce-gen-list').scrollTop = listTop;
        backdrop.querySelector('.pce-close').addEventListener('click', close);
        bindGenerate();
        backdrop.querySelector('.pce-save').addEventListener('click', () => {
            sync();
            const fields = ['name', 'species', 'gender', 'appearance', 'personality', 'bio', 'sections', 'customSections', 'statuses', 'customPools', 'willpower', 'maxWillpower'];
            // Only sent when Generate replaced a character that was linked to a Library entry.
            if (unit.libraryId !== source.libraryId) fields.push('libraryId');
            const patch = Object.fromEntries(fields.map(f => [f, deepClone(unit[f] ?? (f === 'customSections' || f === 'statuses' ? [] : f === 'sections' || f === 'customPools' ? {} : ''))]));
            if (key === 'pc') {
                runtime.store.recordUserEdit('rpgSheet', { delta: { pc: { ...patch, cardOverrides: unit.cardOverrides || null } }, summary: `Edited ${unit.name}'s card` });
            } else {
                runtime.store.recordUserEdit('rpgSheet', { delta: { partyUpdate: { key, patch: { ...patch, cardOverrides: unit.cardOverrides || null } } }, summary: `Edited ${unit.name}'s card` });
            }
            close();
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
