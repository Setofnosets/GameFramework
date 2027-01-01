/**
 * Character Creator Modal & Game Cartridge Export/Import Modal.
 */

import { confirmProgressionSystemSwitch } from './point-allocation-modal.js';
import {
    CREATOR_GENRES,
    generateCharacterWithAi,
    buildQuickStartCampaign,
    buildCharacterDraftFromSource,
    collectKnownClassNames,
    commitCharacterDraftToRuntime,
    completeDraftWithAi,
    emptyDraftFields,
    isAiDraft,
    rulesetHasSpells,
} from '../host/character-creator.js';
import {
    listCharacterCards,
    hydrateCharacterCard,
    listSillyTavernPersonas,
} from '../host/st.js';
import { listLibraryCharacters } from '../host/character-library.js';
import { openCharacterLibraryModal } from './character-library-modal.js';
import {
    CARTRIDGE_GROUPS,
    exportCartridge,
    validateCartridge,
    applyCartridgeSelective,
} from '../core/config/cartridges.js';
import { importScriptJson } from '../core/scripting/script-schema.js';
import { normalizeCustomRuleset } from '../core/rulesets/rulesets.js';
import { applyImport, updateScopedConfig } from '../host/storage.js';
import { importCartridgeSettings, mergeScriptsIntoLibrary } from '../host/cartridge-import.js';
import { gatherStoryContext } from '../host/story-context.js';
import { aiSectionSpecForConfig, resolveSectionLayout } from '../core/entities/card-sections.js';
import { characterTrackerSpec, trackerValueToText, trackerValueFromText } from '../modules/character-trackers.js';
import { sectionInputsHtml, readSectionInputs, mergeSectionInputs } from './card-sections-ui.js';
import { portraitOptions, portraitLookNote } from '../host/portrait-look.js';
import { thumbUrl, portraitHtml, portraitToggleHtml } from './portrait-thumb.js';

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function createModalShell(title) {
    const overlay = document.createElement('div');
    overlay.className = 'gf-modal-overlay';
    overlay.style.zIndex = '9999';

    const dialog = document.createElement('div');
    dialog.className = 'gf-modal-dialog';
    dialog.style.setProperty('--gf-dialog-w', '580px');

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
    overlay.addEventListener('click', e => {
        if (e.target === overlay) close();
    });
    document.body.appendChild(overlay);
    return { overlay, dialog, body: dialog.querySelector('.gf-modal-body'), close };
}

export function openCharacterCreatorModal(runtime = {}, { initialSource = 'scratch', initialRecord = null } = {}) {
    const { body, close } = createModalShell('Character Creator & Quick Start');
    const cfg = runtime.getConfig?.() || {};
    let sourceTab = initialSource; // 'scratch' | 'library' | 'st_card' | 'st_persona'
    let draft = null;
    let statusMsg = '';
    let stCards = listCharacterCards();
    let stPersonas = [];
    let selectedPersonaId = '';
    let searchFilter = '';
    let sortWithAi = true; // As-Is from an ST card / persona: let the AI sort the text into the sheet
    let usePortrait = false; // also base the appearance on the source's picture
    let steering = ''; // the user's direction for "Fit into Story"
    let lastRun = null; // re-runs the AI step that built the draft; null when no AI was involved
    let otherDraft = null; // the version "Regenerate" replaced (or the newer one, after going back)
    let busy = false;
    // Levels mean nothing on a narrative card, but combat boards still scale with them.
    const usesLevels = Boolean(cfg.modules?.rpgSheet || cfg.modules?.combat);
    let wantTrackers = Boolean(cfg.modules?.customTrackers);

    listSillyTavernPersonas().then(list => {
        stPersonas = list || [];
        const active = stPersonas.find(p => p.isActive) || stPersonas[0];
        selectedPersonaId = active?.avatarId || '';
        if (sourceTab === 'st_persona') render();
    }).catch(() => {});

    async function loadInitialRecord() {
        if (initialRecord && initialSource === 'library') {
            draft = await buildCharacterDraftFromSource({
                sourceType: 'library',
                sourceData: initialRecord,
                mode: 'as_is',
                schema: runtime.getActiveSchema?.(),
            });
            statusMsg = `Loaded "${draft.name}" from Character Library (As-Is). Edit below or click Fit into Story.`;
            render();
        }
    }

    // Scratch form values survive re-renders (status updates, tab switches).
    let scratch = { genre: 'fantasy', name: '', species: '', archetype: '', level: 1, gearTier: 'starter', concept: '' };
    const SCRATCH_FIELDS = { genre: '.gf-cc-genre', name: '.gf-cc-name', species: '.gf-cc-species', archetype: '.gf-cc-archetype', level: '.gf-cc-level', gearTier: '.gf-cc-gear', concept: '.gf-cc-concept' };
    function saveScratchInputs() {
        if (sourceTab !== 'scratch') return scratch;
        const next = { ...scratch };
        for (const [k, sel] of Object.entries(SCRATCH_FIELDS)) {
            const el = body.querySelector(sel);
            if (el) next[k] = k === 'level' ? el.value : String(el.value || '').trim();
        }
        scratch = next;
        return scratch;
    }
    function restoreScratchInputs() {
        if (sourceTab !== 'scratch') return;
        for (const [k, sel] of Object.entries(SCRATCH_FIELDS)) {
            const el = body.querySelector(sel);
            if (el && scratch[k] !== undefined && scratch[k] !== '') el.value = scratch[k];
        }
    }

    const entryNames = (list) => (list || []).map(x => (typeof x === 'string' ? x : x?.name)).filter(Boolean);
    /** Keeps existing entry objects (descriptions, effects) for names the user left in place. */
    function readEntryList(raw, prev = []) {
        const byName = new Map((prev || []).map(x => [String(typeof x === 'string' ? x : x?.name || '').toLowerCase(), x]));
        return raw.split(',').map(t => t.trim()).filter(Boolean).map(t => byName.get(t.toLowerCase()) ?? t);
    }

    /** Cantrips plus one row per slot level, and an empty row to start the next level. */
    function spellsHtml(d) {
        if (!rulesetHasSpells(runtime.getActiveSchema?.())) return '';
        const levels = Object.keys(d.spellSlots || {}).map(Number).filter(n => n > 0).sort((a, b) => a - b);
        const nextLvl = (levels[levels.length - 1] || 0) + 1;
        const rows = [...levels, nextLvl].map(lvl => {
            const pool = d.spellSlots?.[lvl] || { max: 0, spells: [] };
            return `
                <div class="gf-cc-prev-slot" data-lvl="${lvl}" style="grid-column:span 2;display:flex;gap:6px;align-items:flex-end;">
                    <label style="flex:1;">Level ${lvl} spells${lvl === nextLvl ? ' (optional)' : ''}<input class="gf-input gf-cc-slot-spells" value="${esc(entryNames(pool.spells).join(', '))}" placeholder="${lvl === nextLvl ? 'Add spells to give this slot level' : ''}" /></label>
                    <label style="width:70px;">Slots<input type="number" min="0" max="9" class="gf-input gf-cc-slot-max" value="${Number(pool.max) || 0}" /></label>
                </div>`;
        }).join('');
        return `
            <label style="grid-column:span 2;">Cantrips (comma-separated)<input id="gf-cc-prev-cantrips" class="gf-input" value="${esc(entryNames(d.cantrips).join(', '))}" placeholder="None" /></label>
            ${rows}`;
    }

    function readDraftFromPreviewInputs() {
        if (!draft) return null;
        const next = { ...draft };
        next.name = body.querySelector('#gf-cc-prev-name')?.value.trim() || next.name;
        next.species = body.querySelector('#gf-cc-prev-species')?.value.trim() || '';
        next.className = body.querySelector('#gf-cc-prev-class')?.value.trim() || next.className;
        next.level = Math.max(1, Math.min(20, Number(body.querySelector('#gf-cc-prev-level')?.value || next.level || 1)));
        next.bio = body.querySelector('#gf-cc-prev-bio')?.value.trim() || '';
        next.appearance = body.querySelector('#gf-cc-prev-app')?.value.trim() || '';
        next.personality = body.querySelector('#gf-cc-prev-pers')?.value.trim() || '';
        for (const [k, sel] of [['gender', '#gf-cc-prev-gender'], ['age', '#gf-cc-prev-age'], ['voice', '#gf-cc-prev-voice']]) {
            const el = body.querySelector(sel);
            if (el) next[k] = el.value.trim();
        }
        // An edited placeholder bio is the user's own now.
        if (next.bioGenerated && next.bio !== String(draft.bio || '').trim()) next.bioGenerated = false;
        if (body.querySelector('.gf-cc-prev-section')) {
            next.sections = mergeSectionInputs(draft.sections, readSectionInputs(body, 'gf-cc-prev-section'));
        }
        const gearRaw = body.querySelector('#gf-cc-prev-gear')?.value;
        if (gearRaw !== undefined) next.gear = gearRaw.split(',').map(s => s.trim()).filter(Boolean);
        const traitsRaw = body.querySelector('#gf-cc-prev-traits')?.value;
        if (traitsRaw !== undefined) next.traits = readEntryList(traitsRaw, draft.traits);
        const abilitiesRaw = body.querySelector('#gf-cc-prev-abilities')?.value;
        if (abilitiesRaw !== undefined) next.abilities = readEntryList(abilitiesRaw, draft.abilities);
        const cantripsRaw = body.querySelector('#gf-cc-prev-cantrips')?.value;
        if (cantripsRaw !== undefined) {
            next.cantrips = readEntryList(cantripsRaw, draft.cantrips)
                .map(c => (typeof c === 'string' ? { name: c, category: 'Cantrip', description: '', effect: '' } : c));
        }
        const slotRows = body.querySelectorAll('.gf-cc-prev-slot');
        if (slotRows.length) {
            const slots = {};
            slotRows.forEach(row => {
                const lvl = row.dataset.lvl;
                const prev = draft.spellSlots?.[lvl] || {};
                const spells = readEntryList(row.querySelector('.gf-cc-slot-spells')?.value || '', prev.spells)
                    .map(sp => (typeof sp === 'string' ? { name: sp, category: `L${lvl} Spell`, description: '', effect: '' } : sp));
                let max = Math.max(0, Math.min(9, Number(row.querySelector('.gf-cc-slot-max')?.value) || 0));
                if (!spells.length && !max) return;
                if (spells.length && !max) max = 2; // spells typed into a level with no slots yet
                slots[lvl] = { cur: Math.min(prev.cur ?? max, max), max, spells };
            });
            next.spellSlots = slots;
        }
        const trackerRows = [...body.querySelectorAll('.gf-cc-trk')];
        if (trackerRows.length) {
            next.trackers = trackerRows.map(row => {
                const t = draft.trackers[Number(row.dataset.idx)];
                const out = { ...t, skip: !row.querySelector('.gf-cc-trk-on')?.checked };
                const name = row.querySelector('.gf-cc-trk-name')?.value.trim();
                if (name) out.name = name;
                if (t.kind === 'text') {
                    out.value = row.querySelector('.gf-cc-trk-text')?.value.trim() || '';
                } else {
                    out.values = { ...t.values };
                    row.querySelectorAll('.gf-cc-trk-val').forEach(el => {
                        out.values[el.dataset.fid] = trackerValueFromText(t.fields.find(f => f.id === el.dataset.fid), el.value);
                    });
                }
                return out;
            });
        }
        const attrs = { ...(next.attributes || next.stats || {}) };
        body.querySelectorAll('.gf-cc-prev-attr').forEach(inp => {
            attrs[inp.dataset.id] = Number(inp.value) || 10;
        });
        next.attributes = attrs;
        next.stats = attrs;
        return next;
    }

    function libItems() {
        const all = listLibraryCharacters();
        const q = searchFilter.toLowerCase();
        return q ? all.filter(c => `${c.name} ${c.species} ${c.role}`.toLowerCase().includes(q)) : all;
    }
    function cardItems() {
        const q = searchFilter.toLowerCase();
        return q ? stCards.filter(c => c.name.toLowerCase().includes(q)) : stCards;
    }

    function listHtml() {
        if (sourceTab === 'library') {
            const list = libItems();
            if (!list.length) return `<div class="gf-muted-sm">${searchFilter ? 'No matching characters.' : 'No characters in Global Library yet.'}</div>`;
            return list.map(c => `
                <div class="gf-card gf-cc-row">
                    ${portraitHtml(c.portrait)}
                    <div class="gf-cc-row-main"><strong>${esc(c.name)}</strong> ${c.species ? `<span class="gf-badge">${esc(c.species)}</span>` : ''} ${c.buildSnapshot ? `<span class="gf-badge">Lv.${c.buildSnapshot.level} ${esc(c.buildSnapshot.className)}</span>` : ''}</div>
                    <div class="gf-chips" style="margin:0;">
                        <button type="button" class="gf-btn-xs gf-cc-lib-asis" data-id="${esc(c.id)}" ${busy ? 'disabled' : ''}><i class="fa-solid fa-clipboard" aria-hidden="true"></i> As-Is</button>
                        <button type="button" class="gf-btn-xs gf-btn-primary gf-cc-lib-ai" data-id="${esc(c.id)}" ${busy ? 'disabled' : ''}><i class="fa-solid fa-robot" aria-hidden="true"></i> Fit Story</button>
                    </div>
                </div>`).join('');
        }
        const list = cardItems();
        if (!list.length) return `<div class="gf-muted-sm">${searchFilter ? 'No matching cards.' : 'No SillyTavern character cards detected.'}</div>`;
        return list.slice(0, 50).map((c, idx) => `
            <div class="gf-card gf-cc-row">
                ${portraitHtml(thumbUrl(c.avatar))}
                <div class="gf-cc-row-main" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>${esc(c.name)}</strong> ${c.shallow ? '<span class="gf-badge">Lazy</span>' : ''}</div>
                <div class="gf-chips" style="margin:0;">
                    <button type="button" class="gf-btn-xs gf-cc-card-asis" data-idx="${idx}" ${busy ? 'disabled' : ''}><i class="fa-solid fa-clipboard" aria-hidden="true"></i> As-Is</button>
                    <button type="button" class="gf-btn-xs gf-btn-primary gf-cc-card-ai" data-idx="${idx}" ${busy ? 'disabled' : ''}><i class="fa-solid fa-robot" aria-hidden="true"></i> Fit Story</button>
                </div>
            </div>`).join('') + (list.length > 50 ? `<div class="gf-muted-sm">${list.length - 50} more — type to narrow the list.</div>` : '');
    }

    const trackerSpec = () => (wantTrackers ? characterTrackerSpec(runtime.store?.getState?.('customTrackers'), runtime.getConfig?.() || {}) : null);

    /** The draft's trackers with editable names and start values. Unticked ones are not added. */
    function trackersHtml() {
        if (!wantTrackers) return '';
        const list = draft.trackers || [];
        const rows = list.map((t, i) => {
            const input = t.kind === 'text'
                ? `<label style="grid-column:span 2;">Note<input class="gf-input gf-cc-trk-text" value="${esc(t.value || '')}" /></label>`
                : t.fields.filter(f => t.values?.[f.id] !== undefined).map(f => {
                    const num = f.type === 'meter' || f.type === 'number';
                    const hint = f.type === 'meter' ? ` (${f.min}-${f.max})` : (f.type === 'list' || f.type === 'checklist' ? ' (comma-separated)' : '');
                    return `<label>${esc(f.label)}${hint}<input class="gf-input gf-cc-trk-val" data-fid="${esc(f.id)}" ${num ? 'type="number"' : ''} ${f.type === 'meter' ? `min="${f.min}" max="${f.max}"` : ''} value="${esc(trackerValueToText(f, t.values[f.id]))}" /></label>`;
                }).join('');
            return `
                <div class="gf-card gf-cc-trk" data-idx="${i}" style="margin-top:6px;">
                    <div style="display:flex;gap:8px;align-items:center;">
                        <input type="checkbox" class="gf-cc-trk-on" ${t.skip ? '' : 'checked'} aria-label="Add this tracker" />
                        ${t.existingId
                            ? `<strong style="flex:1;">${esc(t.name)}</strong><span class="gf-badge">Existing tracker: sets start values</span>`
                            : `<input class="gf-input gf-cc-trk-name" value="${esc(t.name)}" aria-label="Tracker name" style="flex:1;" /><span class="gf-badge">${t.scope === 'temporary' ? 'Temp' : 'Perm'}</span>`}
                    </div>
                    ${t.goal ? `<div class="gf-muted-sm" style="margin-top:4px;">${esc(t.goal)}</div>` : ''}
                    <div class="gf-grid-2" style="gap:6px;margin-top:4px;">${input}</div>
                </div>`;
        }).join('');
        const empty = draft.trackers ? 'No trackers fit this character.' : 'None found yet. "Fill the rest with AI" can suggest some.';
        return `
            <details class="gf-cc-trackers" style="margin-top:8px;" ${list.length ? 'open' : ''}>
                <summary style="cursor:pointer;">Character trackers (${list.length})</summary>
                ${rows || `<div class="gf-muted-sm" style="margin-top:4px;">${empty}</div>`}
            </details>`;
    }

    const sectionSpec = () => aiSectionSpecForConfig(runtime.getConfig?.() || {});

    /** "Fill the rest" button: writes only the draft's empty fields and sections, keeps everything filled. */
    function fillButtonHtml() {
        const e = emptyDraftFields(draft, sectionSpec(), trackerSpec());
        const n = e.fields.length + e.sections.length + (e.undescribed.length ? 1 : 0) + (e.trackers ? 1 : 0);
        if (!n) return '';
        const what = [
            ...[...e.fields, ...e.sections].slice(0, 6),
            ...(e.undescribed.length ? ['trait/ability descriptions'] : []),
            ...(e.trackers ? ['trackers'] : []),
        ].join(', ');
        return `<button type="button" class="gf-btn gf-cc-fill" ${busy ? 'disabled' : ''} title="Keeps every filled field as it is. Empty: ${esc(what)}"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Fill the rest with AI</button>`;
    }

    const getAiOpts = () => ({
        schema: runtime.getActiveSchema?.(),
        knownClasses: collectKnownClassNames(runtime),
        worldContext: gatherStoryContext(runtime),
        sectionSpec: aiSectionSpecForConfig(runtime.getConfig?.() || {}),
        trackerSpec: trackerSpec(),
        profileId: cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '',
        maxTokens: cfg.workers?.maxTokens || 1800,
    });

    /** AI options for a card, Library or persona source, which can bring a picture. */
    const sourceAiOpts = () => {
        const opts = getAiOpts();
        return { ...opts, portrait: portraitOptions(runtime.getConfig?.(), usePortrait, opts.profileId) };
    };

    /** Runs one draft-building step with the buttons disabled (no double requests). */
    async function runBusy(fn) {
        if (busy) return;
        busy = true;
        try { await fn(); } finally { busy = false; render(); }
    }

    /** Builds a new draft. `run(previousDraft)` is kept for "Regenerate" when it asks the AI. */
    async function buildDraft(run, { usesAi, pending, done }) {
        statusMsg = pending;
        render();
        draft = await run(null);
        otherDraft = null;
        lastRun = usesAi ? run : null;
        statusMsg = done(draft) + portraitLookNote(draft.portraitLook);
    }

    /** Runs the last AI step again with the current direction and inputs. The old version stays one click away. */
    function regenerate() {
        const current = readDraftFromPreviewInputs();
        if (busy || !current || !lastRun) return;
        saveScratchInputs();
        draft = current;
        void runBusy(async () => {
            statusMsg = `Regenerating ${current.name}...`;
            render();
            const next = await lastRun(isAiDraft(current) ? current : null);
            if (!isAiDraft(next)) {
                statusMsg = 'The AI gave no usable reply, so this draft was kept. Try again, or check the connection.';
                return;
            }
            otherDraft = current;
            draft = next;
            statusMsg = `Regenerated: ${next.name} (${next.className}). "Previous version" brings the last one back.${portraitLookNote(next.portraitLook)}`;
        });
    }

    /** "Regenerate", plus a switch between the new version and the one it replaced. */
    function regenerateButtonsHtml() {
        if (!lastRun) return '';
        return `
            ${otherDraft ? `<button type="button" class="gf-btn gf-cc-swap" ${busy ? 'disabled' : ''} title="Switch between the last two versions. Your edits to both are kept."><i class="fa-solid fa-clock-rotate-left" aria-hidden="true"></i> Previous version</button>` : ''}
            <button type="button" class="gf-btn gf-cc-regen" ${busy ? 'disabled' : ''} title="Runs the AI again on the same character, with the fields and direction above as they are now"><i class="fa-solid fa-rotate" aria-hidden="true"></i> Regenerate</button>`;
    }

    /** Same field as the NPC card import's "Direction for the AI". */
    const directionHtml = () => `
        <label style="display:block;margin-bottom:8px;">Direction for Fit into Story (optional)
            <textarea class="gf-input gf-cc-steer" rows="2" placeholder="e.g. They arrived last week and owe the harbor guild money." style="width:100%;">${esc(steering)}</textarea>
        </label>`;

    function bindList() {
        body.querySelectorAll('.gf-cc-lib-asis, .gf-cc-lib-ai').forEach(b => b.addEventListener('click', () => runBusy(async () => {
            const rec = listLibraryCharacters().find(c => c.id === b.dataset.id);
            if (!rec) return;
            const mode = b.classList.contains('gf-cc-lib-ai') ? 'fit_story' : 'as_is';
            await buildDraft(
                previousDraft => buildCharacterDraftFromSource({ sourceType: 'library', sourceData: rec, mode, steeringNote: steering, previousDraft, ...sourceAiOpts() }),
                {
                    usesAi: mode === 'fit_story',
                    pending: mode === 'fit_story' ? `Adapting "${rec.name}" to current story...` : `Loading "${rec.name}" As-Is...`,
                    done: d => `Draft ready: ${d.name} [${d.source}]`,
                },
            );
        })));

        body.querySelectorAll('.gf-cc-card-asis, .gf-cc-card-ai').forEach(b => b.addEventListener('click', () => runBusy(async () => {
            let card = cardItems()[Number(b.dataset.idx)];
            if (!card) return;
            const mode = b.classList.contains('gf-cc-card-ai') ? 'fit_story' : 'as_is';
            const sort = sortWithAi;
            await buildDraft(
                async (previousDraft) => {
                    if (card.shallow && card.avatar) card = await hydrateCharacterCard(card.avatar) || card;
                    return buildCharacterDraftFromSource({ sourceType: 'st_card', sourceData: card, mode, sortWithAi: sort, steeringNote: steering, previousDraft, ...sourceAiOpts() });
                },
                {
                    usesAi: mode === 'fit_story' || sort,
                    pending: mode === 'fit_story'
                        ? `Adapting "${card.name}" to current story...`
                        : (sort ? `Sorting "${card.name}" into the sheet (As-Is)...` : `Loading "${card.name}" As-Is...`),
                    done: d => `Draft ready from ST Card: ${d.name} [${d.source}]`,
                },
            );
        })));
    }

    function render() {
        const genreOptions = CREATOR_GENRES.map(g => `<option value="${esc(g)}">${esc(g.toUpperCase())}</option>`).join('');
        const libChars = listLibraryCharacters();
        const activePersona = stPersonas.find(p => p.avatarId === selectedPersonaId) || stPersonas[0] || null;

        let sourceHtml = '';
        if (sourceTab === 'scratch') {
            sourceHtml = `
                <div class="gf-grid-2" style="gap:8px;margin-bottom:8px;">
                    <label>Genre<br/><select class="gf-input gf-cc-genre" style="width:100%;">${genreOptions}</select></label>
                    <label>Name<br/><input type="text" class="gf-input gf-cc-name" placeholder="Optional name..." style="width:100%;" /></label>
                    <label>Species / Race<br/><input type="text" class="gf-input gf-cc-species" placeholder="e.g. High Elf, Human..." style="width:100%;" /></label>
                    <label>Class / Archetype<br/><input type="text" class="gf-input gf-cc-archetype" placeholder="Leave blank to fit the character (or type e.g. Paladin, Fixer)" style="width:100%;" /></label>
                    ${usesLevels ? '<label>Level<br/><input type="number" class="gf-input gf-cc-level" min="1" max="20" value="1" style="width:100%;" /></label>' : ''}
                    <label>Gear Tier<br/>
                        <select class="gf-input gf-cc-gear" style="width:100%;">
                            <option value="starter">Starter</option>
                            <option value="standard">Standard</option>
                            <option value="veteran">Veteran</option>
                        </select>
                    </label>
                    <label style="grid-column:span 2;">Concept / Notes<br/><textarea class="gf-input gf-cc-concept" rows="2" placeholder="Optional: who they are, background, skills, quirks... (AI also reads the chat and character card)" style="width:100%;"></textarea></label>
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                    <button type="button" class="gf-btn gf-cc-ai"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Generate with AI</button>
                    <button type="button" class="gf-btn gf-cc-quick"><i class="fa-solid fa-bolt" aria-hidden="true"></i> Instant Action Quick Start</button>
                    <button type="button" class="gf-btn gf-cc-det"><i class="fa-solid fa-file-pen" aria-hidden="true"></i> Deterministic Draft</button>
                </div>
            `;
        } else if (sourceTab === 'library' || sourceTab === 'st_card') {
            const isLib = sourceTab === 'library';
            sourceHtml = `
                <div style="display:flex;gap:6px;margin-bottom:8px;">
                    <input type="search" class="gf-input gf-cc-search" placeholder="🔍 Search ${isLib ? 'Character Library' : 'SillyTavern Character Cards'}..." value="${esc(searchFilter)}" style="flex:1;min-width:0;" autocomplete="off" />
                    ${isLib ? '<button type="button" class="gf-btn-xs gf-cc-open-lib"><i class="fa-solid fa-book" aria-hidden="true"></i> Full Library Manager</button>' : ''}
                </div>
                ${isLib ? '' : `<label class="gf-toggle-row" style="margin-bottom:6px;" title="As-Is never changes the character. With this on, the AI only moves the card's facts into the right sheet sections (class, traits, abilities, gear, appearance...). Off: a free local parse."><input type="checkbox" class="gf-cc-sort-ai" ${sortWithAi ? 'checked' : ''} /><span>As-Is: let AI sort the card into sheet sections (no changes to the character)</span></label>`}
                <div class="gf-cc-list" style="max-height:220px;overflow:auto;display:flex;flex-direction:column;gap:6px;margin-bottom:8px;">${listHtml()}</div>
                ${portraitToggleHtml({ cls: 'gf-cc-use-portrait', checked: usePortrait })}
                ${directionHtml()}
            `;
        } else if (sourceTab === 'st_persona') {
            sourceHtml = `
                <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:8px;">
                    ${stPersonas.length ? `
                        <label>Choose SillyTavern Persona<br/>
                            <select class="gf-input gf-cc-persona-sel" style="width:100%;">
                                ${stPersonas.map(p => `<option value="${esc(p.avatarId)}" ${p.avatarId === selectedPersonaId ? 'selected' : ''}>${esc(p.name || p.avatarId)}${p.isActive ? ' (Active)' : ''}</option>`).join('')}
                            </select>
                        </label>
                        <div class="gf-muted-sm" style="background:rgba(0,0,0,0.25);padding:6px 8px;border-radius:6px;max-height:80px;overflow:auto;">${esc(activePersona?.description || '(No persona description set)')}</div>
                        <label class="gf-toggle-row"><input type="checkbox" class="gf-cc-sort-ai" ${sortWithAi ? 'checked' : ''} /><span>As-Is: let AI sort the description into sheet sections (no changes to the character)</span></label>
                        ${portraitToggleHtml({ cls: 'gf-cc-use-portrait', checked: usePortrait })}
                        ${directionHtml()}
                        <div style="display:flex;gap:8px;">
                            <button type="button" class="gf-btn gf-cc-pers-asis"><i class="fa-solid fa-clipboard" aria-hidden="true"></i> Use As-Is</button>
                            <button type="button" class="gf-btn gf-btn-primary gf-cc-pers-ai"><i class="fa-solid fa-robot" aria-hidden="true"></i> Fit into Story (AI)</button>
                        </div>
                    ` : '<div class="gf-muted-sm">No SillyTavern personas detected in this session.</div>'}
                </div>
            `;
        }

        const previewHtml = draft ? `
            <div class="gf-card" style="border-color:var(--gf-accent,#7c8cff);margin-top:8px;">
                <div class="gf-card-title"><strong><i class="fa-solid fa-pen" aria-hidden="true"></i> Review &amp; Edit Draft (${esc(draft.source || 'draft')})</strong></div>
                <div class="gf-grid-2" style="gap:6px;margin-top:6px;">
                    <label>Name<input id="gf-cc-prev-name" class="gf-input" value="${esc(draft.name || '')}" /></label>
                    <label>Species / Race<input id="gf-cc-prev-species" class="gf-input" value="${esc(draft.species || '')}" /></label>
                    <label>Class<input id="gf-cc-prev-class" class="gf-input" value="${esc(draft.className || '')}" /></label>
                    ${usesLevels ? `<label>Level<input id="gf-cc-prev-level" type="number" min="1" max="20" class="gf-input" value="${draft.level || 1}" /></label>` : ''}
                    <label>Gender<input id="gf-cc-prev-gender" class="gf-input" value="${esc(draft.gender || '')}" /></label>
                    <label>Age<input id="gf-cc-prev-age" class="gf-input" value="${esc(draft.age || '')}" /></label>
                    <label style="grid-column:span 2;">Appearance<textarea id="gf-cc-prev-app" class="gf-input" rows="2">${esc(draft.appearance || '')}</textarea></label>
                    <label style="grid-column:span 2;">Personality<textarea id="gf-cc-prev-pers" class="gf-input" rows="2">${esc(draft.personality || '')}</textarea></label>
                    <label style="grid-column:span 2;">Voice / Speech<input id="gf-cc-prev-voice" class="gf-input" value="${esc(draft.voice || '')}" /></label>
                    <label style="grid-column:span 2;">Bio / Background<textarea id="gf-cc-prev-bio" class="gf-input" rows="3">${esc(draft.bio || '')}</textarea></label>
                    <label style="grid-column:span 2;">Starting Gear (comma-separated)<input id="gf-cc-prev-gear" class="gf-input" value="${esc((draft.gear || []).map(g => typeof g === 'string' ? g : g.name).join(', '))}" /></label>
                    <label style="grid-column:span 2;">Traits (comma-separated)<input id="gf-cc-prev-traits" class="gf-input" value="${esc(entryNames(draft.traits).join(', '))}" /></label>
                    <label style="grid-column:span 2;">Abilities / Skills (comma-separated)<input id="gf-cc-prev-abilities" class="gf-input" value="${esc(entryNames(draft.abilities).join(', '))}" /></label>
                    ${spellsHtml(draft)}
                    <details class="gf-cc-prev-sections" style="grid-column:span 2;" ${Object.keys(draft.sections || {}).length ? 'open' : ''}>
                        <summary style="cursor:pointer;">Card sections (${Object.keys(draft.sections || {}).length} filled)</summary>
                        <div class="gf-grid-2" style="gap:6px;margin-top:4px;">
                            ${sectionInputsHtml(resolveSectionLayout(cfg, draft), draft.sections, { cls: 'gf-cc-prev-section', allowRemove: false })}
                        </div>
                    </details>
                </div>
                <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">
                    ${Object.entries(draft.attributes || draft.stats || {}).map(([k, v]) => `
                        <label class="gf-muted-sm">${esc(k)} <input type="number" class="gf-input gf-cc-prev-attr" data-id="${esc(k)}" value="${Number(v) || 10}" style="width:54px;" /></label>
                    `).join('')}
                </div>
                ${trackersHtml()}
                <div style="display:flex;flex-direction:column;gap:4px;margin-top:8px;">
                    ${cfg.modules?.classSystem ? '<label class="gf-toggle-row"><input id="gf-cc-opt-cs" type="checkbox" checked /><span>Seed Class System (and Race if enabled)</span></label>' : ''}
                    ${cfg.modules?.economy ? '<label class="gf-toggle-row"><input id="gf-cc-opt-eco" type="checkbox" checked /><span>Add starting gear to Inventory / Economy</span></label>' : ''}
                    <label class="gf-toggle-row"><input id="gf-cc-opt-lib" type="checkbox" /><span>Save finished character to Global Character Library</span></label>
                    <label class="gf-toggle-row"><input id="gf-cc-opt-persona" type="checkbox" /><span>Sync &amp; Lock SillyTavern Persona (name-only; preserves description if built from Persona)</span></label>
                    ${draft.sourceType === 'st_card' ? `<label class="gf-toggle-row" title="Makes an empty SillyTavern persona named after this character and selects it. If a persona with that name already exists, it is selected and its description is kept. Default comes from Settings > RPG, Classes &amp; Combat."><input id="gf-cc-opt-card-persona" type="checkbox" ${cfg.rpg?.autoPersonaFromCard ? 'checked' : ''} /><span>Create &amp; select an empty SillyTavern Persona with this name</span></label>` : ''}
                </div>
                <div style="display:flex;justify-content:flex-end;flex-wrap:wrap;gap:6px;margin-top:8px;">
                    ${regenerateButtonsHtml()}
                    ${fillButtonHtml()}
                    <button type="button" class="gf-btn gf-btn-primary gf-cc-apply" ${busy ? 'disabled' : ''}><i class="fa-solid fa-check" aria-hidden="true"></i> Apply as Active PC</button>
                </div>
            </div>
        ` : '<div class="gf-muted-sm" style="margin-top:8px;">Pick a source above to generate or load a draft for review.</div>';

        body.innerHTML = `
            <div class="gf-subtabs" style="margin-bottom:10px;">
                <button type="button" class="gf-btn-xs ${sourceTab === 'scratch' ? 'gf-btn-primary' : ''} gf-cc-tab" data-tab="scratch"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Scratch</button>
                <button type="button" class="gf-btn-xs ${sourceTab === 'library' ? 'gf-btn-primary' : ''} gf-cc-tab" data-tab="library"><i class="fa-solid fa-book" aria-hidden="true"></i> Library (${libChars.length})</button>
                <button type="button" class="gf-btn-xs ${sourceTab === 'st_card' ? 'gf-btn-primary' : ''} gf-cc-tab" data-tab="st_card">🃏 ST Cards (${stCards.length})</button>
                <button type="button" class="gf-btn-xs ${sourceTab === 'st_persona' ? 'gf-btn-primary' : ''} gf-cc-tab" data-tab="st_persona"><i class="fa-solid fa-masks-theater" aria-hidden="true"></i> ST Persona</button>
            </div>
            ${sourceHtml}
            <label class="gf-toggle-row" title="Looks for things worth tracking on this character, such as a hunger, a curse or a special resource. You review them before anything is added."><input type="checkbox" class="gf-cc-want-trk" ${wantTrackers ? 'checked' : ''} ${busy ? 'disabled' : ''} /><span>Add trackers that fit this character${cfg.modules?.customTrackers ? '' : ' (turns on the Custom Schema Trackers module)'}</span></label>
            ${statusMsg ? `<div class="gf-cc-status gf-muted-sm" style="margin:6px 0;color:var(--gf-accent,#7c8cff);">${esc(statusMsg)}</div>` : ''}
            ${previewHtml}
        `;

        restoreScratchInputs();
        body.querySelectorAll('.gf-cc-tab').forEach(b => b.addEventListener('click', () => { saveScratchInputs(); sourceTab = b.dataset.tab; render(); }));
        // Only the list re-renders while typing: rebuilding the input would close the mobile keyboard.
        body.querySelector('.gf-cc-search')?.addEventListener('input', e => {
            searchFilter = e.target.value;
            const list = body.querySelector('.gf-cc-list');
            if (list) list.innerHTML = listHtml();
            bindList();
        });
        body.querySelectorAll('.gf-cc-sort-ai').forEach(el => el.addEventListener('change', e => { sortWithAi = e.target.checked; }));
        body.querySelector('.gf-cc-use-portrait')?.addEventListener('change', e => { usePortrait = e.target.checked; });
        body.querySelector('.gf-cc-want-trk')?.addEventListener('change', e => {
            saveScratchInputs();
            draft = readDraftFromPreviewInputs();
            wantTrackers = e.target.checked;
            render();
        });
        body.querySelector('.gf-cc-open-lib')?.addEventListener('click', () => {
            close();
            openCharacterLibraryModal(runtime, { onOpenInCreator: (rec) => openCharacterCreatorModal(runtime, { initialSource: 'library', initialRecord: rec }) });
        });


        body.querySelector('.gf-cc-ai')?.addEventListener('click', () => runBusy(async () => {
            saveScratchInputs();
            await buildDraft((previousDraft) => {
                const f = scratch; // read again on each run, so a regenerate uses the fields as they are now
                return generateCharacterWithAi({
                    genre: f.genre || 'fantasy',
                    name: f.name,
                    species: f.species,
                    archetype: f.archetype,
                    concept: f.concept,
                    level: Number(f.level || 1),
                    gearTier: f.gearTier || 'starter',
                    previousDraft,
                    ...getAiOpts(),
                    // The creator reads more of the chat and the card's first message than other adapters.
                    worldContext: gatherStoryContext(runtime, { detailed: true, recentCount: 12, maxChars: 9000 }),
                });
            }, {
                usesAi: true,
                pending: 'Generating character with AI...',
                done: pc => `Generated ${pc.name} (${pc.className}${usesLevels ? `, Lv.${pc.level}` : ''}) [${pc.source}]`,
            });
        }));
        body.querySelector('.gf-cc-quick')?.addEventListener('click', () => {
            const genre = body.querySelector('.gf-cc-genre')?.value || 'fantasy';
            const campaign = buildQuickStartCampaign({ genre, schema: runtime.getActiveSchema?.() });
            draft = { ...campaign.pc, worldSeed: campaign.world };
            lastRun = otherDraft = null;
            statusMsg = `Quick Start ready: ${campaign.pc.name} @ ${campaign.world.location}`;
            render();
        });
        body.querySelector('.gf-cc-det')?.addEventListener('click', async () => {
            const f = saveScratchInputs();
            draft = await buildCharacterDraftFromSource({
                sourceType: 'scratch',
                sourceData: {
                    name: f.name,
                    species: f.species,
                    archetype: f.archetype,
                    bio: f.concept,
                },
                mode: 'as_is',
                genre: f.genre || 'fantasy',
                level: Number(f.level || 1),
                gearTier: f.gearTier || 'starter',
                schema: runtime.getActiveSchema?.(),
                knownClasses: collectKnownClassNames(runtime),
                trackerSpec: trackerSpec(),
            });
            lastRun = otherDraft = null;
            statusMsg = `Built deterministic draft for ${draft.name}. Use "Fill the rest with AI" below to complete the other sections.`;
            render();
        });

        bindList();

        body.querySelector('.gf-cc-persona-sel')?.addEventListener('change', e => { selectedPersonaId = e.target.value; render(); });
        body.querySelectorAll('.gf-cc-pers-asis, .gf-cc-pers-ai').forEach(b => b.addEventListener('click', () => runBusy(async () => {
            if (!activePersona) return;
            const mode = b.classList.contains('gf-cc-pers-ai') ? 'fit_story' : 'as_is';
            const sort = sortWithAi;
            await buildDraft(
                previousDraft => buildCharacterDraftFromSource({ sourceType: 'st_persona', sourceData: activePersona, mode, sortWithAi: sort, steeringNote: steering, previousDraft, ...sourceAiOpts() }),
                {
                    usesAi: mode === 'fit_story' || sort,
                    pending: mode === 'fit_story'
                        ? `Adapting Persona "${activePersona.name}"...`
                        : (sort ? `Sorting Persona "${activePersona.name}" into the sheet (As-Is)...` : `Loading Persona "${activePersona.name}" As-Is...`),
                    done: d => `Draft ready from ST Persona: ${d.name} [${d.source}]`,
                },
            );
        })));

        body.querySelector('.gf-cc-steer')?.addEventListener('input', e => { steering = e.target.value; });
        body.querySelector('.gf-cc-regen')?.addEventListener('click', regenerate);
        body.querySelector('.gf-cc-swap')?.addEventListener('click', () => {
            const current = readDraftFromPreviewInputs();
            saveScratchInputs();
            [draft, otherDraft] = [otherDraft, current];
            statusMsg = `Showing the other version: ${draft.name}.`;
            render();
        });

        body.querySelector('.gf-cc-fill')?.addEventListener('click', () => {
            const current = readDraftFromPreviewInputs();
            if (!current) return;
            draft = current;
            void runBusy(async () => {
                statusMsg = `Filling the empty parts of ${draft.name}'s sheet...`;
                render();
                const opts = getAiOpts();
                const r = await completeDraftWithAi(draft, {
                    mode: 'fill',
                    sourceText: draft.sourceText || '',
                    ...opts,
                    worldContext: gatherStoryContext(runtime, { detailed: true, recentCount: 12, maxChars: 9000 }),
                });
                draft = r.draft;
                statusMsg = r.aiUsed ? `Filled the rest of ${draft.name}'s sheet. Filled fields were kept as they were.` : `Could not fill the sheet: ${r.error}`;
            });
        });

        body.querySelector('.gf-cc-apply')?.addEventListener('click', async () => {
            const finalDraft = readDraftFromPreviewInputs();
            if (!finalDraft) return;
            if (finalDraft.trackers) finalDraft.trackers = finalDraft.trackers.filter(t => !t.skip);
            if (wantTrackers && finalDraft.trackers?.length && !runtime.getConfig?.()?.modules?.customTrackers) {
                updateScopedConfig('blueprints', runtime.getCharKey?.(), t => { t.modules = { ...(t.modules || {}), customTrackers: true }; });
            }
            await commitCharacterDraftToRuntime(runtime, finalDraft, {
                target: 'pc',
                seedClassSystem: Boolean(body.querySelector('#gf-cc-opt-cs')?.checked ?? true),
                seedEconomyGear: Boolean(body.querySelector('#gf-cc-opt-eco')?.checked ?? true),
                seedTrackers: wantTrackers,
                saveToLibrary: Boolean(body.querySelector('#gf-cc-opt-lib')?.checked),
                syncStPersona: Boolean(body.querySelector('#gf-cc-opt-persona')?.checked),
                preservePersonaDesc: Boolean(finalDraft.fromStPersona),
                createCardPersona: finalDraft.sourceType === 'st_card' && Boolean(body.querySelector('#gf-cc-opt-card-persona')?.checked),
            });
            runtime.onUpdated?.();
            close();
        });
    }

    render();
    void loadInitialRecord();
    return { close };
}

export function openCartridgeModal(runtime = {}) {
    const { body, close } = createModalShell('Game Cartridges — Export & Selective Import');

    const groupCheckboxes = CARTRIDGE_GROUPS.map(g =>
        `<label style="display:inline-flex;align-items:center;gap:4px;margin-right:10px;font-size:12px;">
            <input type="checkbox" class="gf-cart-group" value="${esc(g)}" checked /> ${esc(g)}
        </label>`
    ).join('');

    const openKey = runtime.getCharKey?.() || 'default';
    const targetText = openKey === 'default'
        ? 'No character is open, so imported settings are saved for all characters. Cards with their own settings keep them.'
        : `Imported settings are saved for this ${openKey.startsWith('group::') ? 'group' : 'character'} only. To import for all characters, close the chat first.`;

    body.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:10px;">
            <div class="gf-grid-2" style="gap:8px;">
                <input type="text" class="gf-input gf-cart-name" placeholder="Cartridge Name" value="My Campaign Cartridge" />
                <input type="text" class="gf-input gf-cart-desc" placeholder="Short description..." />
            </div>
            <div>
                <div style="font-size:12px;margin-bottom:4px;opacity:0.85;">Select Groups (for Export or Selective Import):</div>
                <div style="display:flex;flex-wrap:wrap;gap:4px;">${groupCheckboxes}</div>
            </div>
            <div class="gf-muted-sm gf-cart-target">${targetText}</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="gf-btn gf-cart-export">Export Cartridge JSON</button>
                <button type="button" class="gf-btn gf-cart-copy">Copy JSON</button>
                <button type="button" class="gf-btn gf-cart-download"><i class="fa-solid fa-download" aria-hidden="true"></i> Download .json</button>
                <button type="button" class="gf-btn gf-cart-upload"><i class="fa-solid fa-upload" aria-hidden="true"></i> Upload .json File</button>
                <button type="button" class="gf-btn gf-btn-primary gf-cart-import">Import (Auto-Detect)</button>
            </div>
            <div class="gf-cart-status gf-muted-sm"></div>
            <textarea class="gf-input gf-cart-json" rows="10" placeholder="Cartridge JSON appears here on export, or paste a cartridge JSON to import..."></textarea>
        </div>
    `;

    const statusEl = body.querySelector('.gf-cart-status');
    const jsonEl = body.querySelector('.gf-cart-json');

    function getSelectedGroups() {
        return [...body.querySelectorAll('.gf-cart-group:checked')].map(cb => cb.value);
    }

    body.querySelector('.gf-cart-export')?.addEventListener('click', () => {
        const cfg = runtime.getConfig?.() || {};
        const groups = getSelectedGroups();
        const cart = exportCartridge({
            name: body.querySelector('.gf-cart-name')?.value || 'Game Cartridge',
            description: body.querySelector('.gf-cart-desc')?.value || '',
            config: cfg,
            classCodex: runtime.store?.getState?.('classSystem')?.codex || null,
            skillRegistry: runtime.store?.getState?.('skills') || null,
            scripts: cfg.scripts || null,
            groups,
        });
        jsonEl.value = JSON.stringify(cart, null, 2);
        statusEl.textContent = `Exported cartridge "${cart.name}" (${cart.groups.length} group(s)).`;
    });

    body.querySelector('.gf-cart-copy')?.addEventListener('click', async () => {
        if (!jsonEl.value.trim()) return;
        try {
            await navigator.clipboard?.writeText(jsonEl.value);
            statusEl.textContent = 'Copied cartridge JSON to clipboard.';
        } catch {
            statusEl.textContent = 'Clipboard unavailable — copy directly from the text box.';
        }
    });

    body.querySelector('.gf-cart-download')?.addEventListener('click', () => {
        if (!jsonEl.value.trim()) return;
        const name = (body.querySelector('.gf-cart-name')?.value || 'cartridge').replace(/[^a-zA-Z0-9_-]/g, '_');
        const blob = new Blob([jsonEl.value], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${name}.cartridge.json`;
        a.click();
        URL.revokeObjectURL(url);
        statusEl.textContent = `Downloaded ${a.download}`;
    });

    body.querySelector('.gf-cart-upload')?.addEventListener('click', () => {
        const inp = document.createElement('input');
        inp.type = 'file';
        inp.accept = '.json,.script.json,.cartridge.json,application/json';
        inp.addEventListener('change', async () => {
            const file = inp.files?.[0];
            if (!file) return;
            jsonEl.value = await file.text();
            statusEl.textContent = `Loaded "${file.name}". Click "Import (Auto-Detect)" to apply.`;
        });
        inp.click();
    });

    body.querySelector('.gf-cart-import')?.addEventListener('click', async () => {
        const raw = jsonEl.value.trim();
        if (!raw) return;
        let parsed;
        try { parsed = JSON.parse(raw); } catch (err) { statusEl.textContent = `Invalid JSON: ${err.message}`; return; }
        const charKey = runtime.getCharKey?.() || 'default';
        const hasCard = charKey !== 'default';
        const savedFor = !hasCard ? 'Saved for all characters.' : `Saved for this ${charKey.startsWith('group::') ? 'group' : 'character'} only.`;

        // 1. Auto-detect standalone Script JSON (GameFramework or Combat-Multihog)
        if (!parsed.payload && (parsed.code || parsed.eventPacks || parsed.lang || parsed.toolActions || parsed.format === 'GameFramework.Script')) {
            const res = importScriptJson(parsed);
            if (!res.ok) { statusEl.textContent = res.error; return; }
            applyImport('scripts', charKey, t => {
                t.scripts = { ...(t.scripts || {}), library: mergeScriptsIntoLibrary(t.scripts?.library, [parsed]) };
            });
            runtime.refreshAllUi?.();
            statusEl.textContent = `Imported script "${res.script.name}" (adapted from ${res.adaptedFrom}). ${savedFor}`;
            return;
        }

        // 2. Auto-detect standalone Ruleset / GameSystem JSON
        if (!parsed.payload && Array.isArray(parsed.attributes)) {
            const schema = normalizeCustomRuleset(parsed);
            if (!(await confirmProgressionSystemSwitch(runtime, schema.id))) {
                statusEl.textContent = 'Import cancelled.';
                return;
            }
            applyImport('rpgCombat', charKey, t => {
                t.rpg = { ...(t.rpg || {}), rulesetId: schema.id, customSchemas: { ...(t.rpg?.customSchemas || {}), [schema.id]: schema } };
            });
            runtime.store?.recordUserEdit?.('rpgSheet', { delta: { applySchema: schema }, summary: `Imported ruleset ${schema.name}` });
            runtime.refreshAllUi?.();
            statusEl.textContent = `Imported RPG System "${schema.name}". ${savedFor}`;
            return;
        }

        // 3. GameFramework Cartridge bundle
        const check = validateCartridge(parsed);
        if (!check.ok) {
            statusEl.textContent = `Validation failed: ${check.error}`;
            return;
        }
        const selected = getSelectedGroups();
        const applied = applyCartridgeSelective(runtime.getConfig?.() || {}, check.cartridge, selected);
        if (!applied.ok) {
            statusEl.textContent = `Import failed: ${applied.error}`;
            return;
        }
        const { payload } = check.cartridge;
        const chatGroups = applied.appliedGroups.filter(g => g === 'classCodex' || g === 'skillRegistry');
        const chatNote = hasCard ? 'Saved in this chat' : 'Not imported, because they belong to a chat and none is open';
        const imported = hasCard ? applied.appliedGroups : applied.appliedGroups.filter(g => !chatGroups.includes(g));
        const notes = [
            ...(imported.length ? [`Imported ${imported.length} group(s): ${imported.join(', ')}.`] : []),
            ...(applied.appliedGroups.length > chatGroups.length ? [savedFor] : []),
            ...(chatGroups.length ? [`${chatNote}: ${chatGroups.join(', ')}.`] : []),
        ];
        importCartridgeSettings(payload, applied.appliedGroups, charKey);
        if (hasCard && chatGroups.includes('classCodex') && payload.classCodex) {
            runtime.store?.recordUserEdit?.('classSystem', { delta: { hydrateCards: payload.classCodex }, summary: 'Imported Class Codex from cartridge' });
        }
        if (hasCard && chatGroups.includes('skillRegistry') && payload.skillRegistry) {
            runtime.store?.recordUserEdit?.('skills', { delta: { importJson: payload.skillRegistry, force: true }, summary: 'Imported Skill Registry from cartridge' });
        }
        runtime.refreshAllUi?.();
        statusEl.textContent = notes.join(' ');
    });

    return { close };
}
