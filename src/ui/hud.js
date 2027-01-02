/**
 * Floating draggable/resizable HUD + Dock Left/Right/Float toggle + Detachable Per-Module Pop-Outs
 * + Floating Launcher Button (#gf-launcher-btn).
 */

import { getContext } from '../host/st.js';
import { BLUEPRINTS } from '../core/config/blueprints.js';
import { DEFAULT_LOREBOOK_CONFIG } from '../core/lorebook/schema.js';
import { resolveBondFields } from '../modules/bonds.js';
import { resolveAllTrackers } from '../modules/custom-trackers.js';
import { renderTrackerBody } from './tracker-render.js';
import { npcCardLayout } from '../modules/npcs.js';
import { isEmptySectionValue, formatSectionValue } from '../core/entities/card-sections.js';
import { whoIs } from '../core/entities/names.js';
import { loadUiGeometry, saveUiGeometry } from '../host/storage.js';
import { computeEquipmentBonuses } from '../core/economy/economy.js';
import { resolveCommittedRoll } from '../core/dice/dice.js';
import { renderCustomCardHud, renderMemoCards } from './custom-hud-renderer.js';
import { renderSpatialMap } from './map-viewer.js';
import { createSampleDungeonSite } from '../modules/maps-module.js';
import { computeDerivedSheetStats } from '../core/rulesets/rulesets.js';
import { openRulesetBuilder } from './ruleset-builder.js';
import { openSheetEditor } from './sheet-editor.js';
import { openClassCodexModal } from './class-codex.js';
import {
    openWorldStateEditor,
    openBondsEditor,
    openNotebookEditor,
    openNpcBankEditor,
    colorDotHtml,
    openCustomTrackerEditor,
} from './tracker-editors.js';
import { openCharacterCreatorModal } from './character-creator-modal.js';
import { openCharacterLibraryModal, openSaveToLibraryDialog } from './character-library-modal.js';
import { dialogueColorsOn, resolveDialogueColors } from '../core/entities/dialogue-color.js';
import { extractIdentityFromNpc, extractCharacterFromSheetUnit } from '../core/entities/character-library.js';
import { updateScopedConfig } from '../host/storage.js';
import { tipAttr } from './tooltip.js';
import { renderNarratedCombatPanel } from './narrated-combat-panel.js';
import { renderDefeatBanner, renderDefeatPanel } from './defeat-panel.js';
import { renderPlansPanel } from './plans-panel.js';
import { isNarratedCombatOn } from '../modules/narrated-combat.js';
import { normalizeRichEntry, resolveAdvancementRules } from '../modules/rpg-sheet.js';
import { skillGrowthActive, hasCharacterLevels } from '../core/rulesets/advancement.js';
import { levelBadgeText, xpLineHtml, levelUpButtonHtml, skillChipDecor, renderSkillsSubtab } from './skills-subtab.js';
import { computeActiveClassLoadout } from '../core/class-system/engine.js';
import { isMobileLayout, onMobileLayoutChange } from './mobile.js';
import { attachScrollFade, revealInStrip } from './scroll-fade.js';
import { openPointAllocationModal, getSheetProgressionRules, unitUnspentPoints } from './point-allocation-modal.js';
import { isProgressionActive } from '../core/rulesets/progression.js';
import { resolveCardProfile, blockFlags, unitPools } from '../core/entities/card-profiles.js';
import { resolveSectionLayout } from '../core/entities/card-sections.js';
import { sectionKvHtml } from './card-sections-ui.js';
import { isAutoPlayerCardOn } from '../modules/player-card.js';
import { renderPlayerCardTab } from './player-card.js';
import { needsScriptInit } from '../core/scripting/script-schema.js';

const SHEET_SNAPS = ['peek', 'half', 'full'];

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function initialsOf(name) {
    return String(name || '?')
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map(w => w[0].toUpperCase())
        .join('') || '?';
}

/**
 * Value snapshot of a rendered HUD tab, keyed by row label (plus occurrence, since labels like
 * "Outfit" repeat), so a re-render can briefly highlight the rows whose values changed.
 */
const FLASH_TARGETS = [
    ['.gf-kv', el => el.firstElementChild?.textContent],
    ['.gf-stat-box', el => el.querySelector('.gf-muted-sm')?.textContent],
    ['.gf-meter-row', el => el.querySelector('.gf-meter-label > :first-child')?.textContent],
    ['.gf-cast-row', el => el.querySelector('.gf-cast-row-head strong')?.textContent],
];

function snapshotValues(root) {
    const map = new Map();
    for (const [sel, keyOf] of FLASH_TARGETS) {
        const seen = new Map();
        root.querySelectorAll(sel).forEach(el => {
            const k = keyOf(el);
            if (!k) return;
            const n = (seen.get(k) || 0) + 1;
            seen.set(k, n);
            map.set(`${sel}|${k}|${n}`, { el, text: el.textContent.replace(/\s+/g, ' ').trim() });
        });
    }
    return map;
}

function flashChangedValues(root, before) {
    const after = snapshotValues(root);
    for (const [key, { el, text }] of after) {
        const prev = before.get(key);
        if (prev && prev.text !== text) {
            el.classList.remove('gf-flash');
            void el.offsetWidth; // restart the animation if it is already running
            el.classList.add('gf-flash');
            // Timer rather than animationend: with reduced motion there is no animation to end.
            clearTimeout(el._gfFlashTimer);
            el._gfFlashTimer = setTimeout(() => el.classList.remove('gf-flash'), 1500);
        }
    }
}

function makeDraggable(panelEl, handleEl, geomKey) {
    let dragging = false;
    let sx = 0, sy = 0, ox = 0, oy = 0;

    handleEl.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button, select, input')) return;
        if (isMobileLayout()) return; // mobile panels are laid out by CSS (bottom sheet / full screen)
        if (panelEl.classList.contains('gf-dock-left') || panelEl.classList.contains('gf-dock-right')) return;
        dragging = true;
        handleEl.setPointerCapture(e.pointerId);
        const rect = panelEl.getBoundingClientRect();
        sx = e.clientX;
        sy = e.clientY;
        ox = rect.left;
        oy = rect.top;
    });

    handleEl.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const nx = Math.max(8, Math.min(window.innerWidth - 120, ox + (e.clientX - sx)));
        const ny = Math.max(8, Math.min(window.innerHeight - 60, oy + (e.clientY - sy)));
        panelEl.style.left = `${nx}px`;
        panelEl.style.top = `${ny}px`;
        panelEl.style.right = 'auto';
    });

    handleEl.addEventListener('pointerup', () => {
        if (!dragging) return;
        dragging = false;
        const rect = panelEl.getBoundingClientRect();
        saveUiGeometry(geomKey, { left: rect.left, top: rect.top, width: rect.width, height: rect.height });
    });
}

/**
 * Mobile bottom-sheet gestures: drag the grab handle (or header) to resize, release to snap to
 * peek / half / full. A tap on the handle cycles the snaps; dragging well below "peek" dismisses.
 * Heights for each snap live in CSS (driven by `data-snap`); while dragging we set an inline
 * `--gf-sheet-h` that overrides them.
 */
function attachSheetGestures(sheetEl, handleEls, { getSnap, setSnap, onDismiss }) {
    let active = null;

    const snapHeights = () => {
        // Measure with transitions off, or each read returns the animation's start height.
        sheetEl.classList.add('gf-sheet-measuring');
        const saved = sheetEl.style.getPropertyValue('--gf-sheet-h');
        sheetEl.style.removeProperty('--gf-sheet-h');
        const prevSnap = sheetEl.dataset.snap;
        const heights = {};
        for (const s of SHEET_SNAPS) {
            sheetEl.dataset.snap = s;
            heights[s] = sheetEl.getBoundingClientRect().height;
        }
        sheetEl.dataset.snap = prevSnap;
        if (saved) sheetEl.style.setProperty('--gf-sheet-h', saved);
        void sheetEl.offsetHeight; // commit the restored height before transitions come back
        sheetEl.classList.remove('gf-sheet-measuring');
        return heights;
    };

    const onDown = (e) => {
        if (!isMobileLayout()) return;
        if (e.target.closest('button, select, input, textarea, a')) return;
        const heights = snapHeights();
        active = {
            id: e.pointerId,
            el: e.currentTarget,
            startY: e.clientY,
            startH: sheetEl.getBoundingClientRect().height,
            heights,
            moved: false,
        };
        e.currentTarget.setPointerCapture?.(e.pointerId);
    };

    const onMove = (e) => {
        if (!active || e.pointerId !== active.id) return;
        const dy = e.clientY - active.startY;
        if (!active.moved && Math.abs(dy) < 6) return;
        active.moved = true;
        const h = Math.max(48, Math.min(active.heights.full, active.startH - dy));
        sheetEl.classList.add('gf-sheet-dragging');
        sheetEl.style.setProperty('--gf-sheet-h', `${Math.round(h)}px`);
    };

    const onUp = (e) => {
        if (!active || e.pointerId !== active.id) return;
        const { moved, heights, el } = active;
        const h = sheetEl.getBoundingClientRect().height;
        active = null;
        sheetEl.classList.remove('gf-sheet-dragging');
        sheetEl.style.removeProperty('--gf-sheet-h');
        if (!moved) {
            if (el.classList.contains('gf-sheet-handle')) {
                const cur = getSnap();
                setSnap(cur === 'peek' ? 'half' : cur === 'half' ? 'full' : 'peek');
            }
            return;
        }
        if (h < heights.peek * 0.6) {
            onDismiss();
            return;
        }
        let best = 'half';
        let bestDist = Infinity;
        for (const s of SHEET_SNAPS) {
            const d = Math.abs(heights[s] - h);
            if (d < bestDist) { best = s; bestDist = d; }
        }
        setSnap(best);
    };

    for (const el of handleEls) {
        el.addEventListener('pointerdown', onDown);
        el.addEventListener('pointermove', onMove);
        el.addEventListener('pointerup', onUp);
        el.addEventListener('pointercancel', onUp);
    }
}

export function createHudController(runtime, { onOpenSettings, onToggleCompanion } = {}) {
    let launcherEl = null;
    let hudEl = null;
    let activeTab = 'world';
    let rpgSubTab = 'sheet';
    let rpgSkillsUnit = 'pc';
    let hudVisible = true;
    // Mobile bottom-sheet height; defaults to "peek" (header + tabs) so chat stays readable on load.
    const savedSheet = loadUiGeometry('hud_sheet', {});
    let sheetSnap = SHEET_SNAPS.includes(savedSheet?.snap) ? savedSheet.snap : 'peek';
    let clerkStatus = runtime.clerk.getStatus();
    const popouts = new Map(); // moduleId -> HTMLElement

    runtime.clerk.onStatus((st) => {
        clerkStatus = st;
        renderStatusLine();
        syncBusyIndicator();
    });

    // Lets the launcher / send-bar d20 pulse while the Clerk works, even with the HUD hidden.
    function syncBusyIndicator() {
        const busy = clerkStatus?.state === 'running' || clerkStatus?.state === 'holding_send';
        document.body?.classList.toggle('gf-clerk-busy', Boolean(busy));
    }
    let lastRenderedTab = null;

    function renderModuleContent(moduleId) {
        const cfg = runtime.getConfig();
        const state = runtime.store.getState(moduleId);
        const container = document.createElement('div');
        container.className = 'gf-mod-body';

        if (moduleId === 'world') {
            const w = state || {};
            const present = Object.entries(w.cast || {}).filter(([, c]) => c.presence === 'present');
            const remote = Object.entries(w.cast || {}).filter(([, c]) => c.presence === 'remote');
            const offscreen = Object.entries(w.cast || {}).filter(([, c]) => c.presence === 'offscreen');
            const npcRecords = runtime.store.getState('npcs')?.records || {};
            // One compact row per cast member: avatar, name + mood, outfit · position underneath,
            // agenda / secret as small lines. Same data as before, less vertical space.
            const castRow = (c) => {
                const npcKey = whoIs(npcRecords, c.name, { nickname: true });
                const portrait = npcKey ? npcRecords[npcKey]?.portrait : '';
                const avatar = portrait
                    ? `<img src="${esc(portrait)}" alt="" class="gf-cast-avatar-img" />`
                    : `<span class="gf-cast-avatar" aria-hidden="true">${esc(initialsOf(c.name))}</span>`;
                const sub = [c.outfit, c.position].filter(Boolean).map(esc).join(' · ');
                return `
                    <div class="gf-cast-row">
                        ${avatar}
                        <div class="gf-cast-row-main">
                            <div class="gf-cast-row-head"><strong>${esc(c.name)}</strong>${c.mood ? ` <span class="gf-badge">${esc(c.mood)}</span>` : ''}</div>
                            ${sub ? `<div class="gf-cast-row-sub">${sub}</div>` : ''}
                            ${c.agenda ? `<div class="gf-cast-row-sub"><span class="gf-muted">Agenda:</span> ${esc(c.agenda)}</div>` : ''}
                            ${c.secret ? `<div class="gf-cast-row-sub"><span class="gf-muted">Secret:</span> <span class="gf-secret" title="Hover to reveal">${esc(c.secret)}</span></div>` : ''}
                        </div>
                    </div>`;
            };

            container.innerHTML = `
                <div class="gf-toolbar"><button type="button" class="gf-btn-xs gf-btn-primary gf-open-world-ed"><i class="fa-solid fa-pen" aria-hidden="true"></i> Edit World State</button></div>
                <div class="gf-card">
                    <div class="gf-kv"><span>Time</span><strong>${esc(w.time || 'Not set')}</strong></div>
                    <div class="gf-kv"><span>Location</span><strong>${esc(w.location || 'Not set')}</strong></div>
                    <div class="gf-kv"><span>Weather</span><strong>${esc(w.weather || '—')}</strong></div>
                    <div class="gf-kv"><span>Pacing</span><strong>${esc(w.arcPhase || 'Setup')} · ${esc(w.scenePhase || 'Early Simmer')}</strong></div>
                </div>
                <div class="gf-card">
                    <div class="gf-card-title">Player Character</div>
                    <div class="gf-kv"><span>Outfit</span><span>${esc(w.pc?.outfit || '—')}</span></div>
                    <div class="gf-kv"><span>Position</span><span>${esc(w.pc?.position || '—')}</span></div>
                    <div class="gf-kv"><span>Condition</span><span>${esc(w.pc?.visibleCondition || '—')}</span></div>
                    ${w.pc?.carrying?.length ? `<div class="gf-kv"><span>Carrying</span><span>${esc(w.pc.carrying.join(', '))}</span></div>` : ''}
                </div>
                <div class="gf-section-label">Present (${present.length})</div>
                ${present.length ? `<div class="gf-cast-list">${present.map(([, c]) => castRow(c)).join('')}</div>` : '<div class="gf-empty">No present NPCs tracked yet.</div>'}
                ${remote.length ? `<div class="gf-section-label">Remote (${remote.length})</div><div class="gf-cast-list">${remote.map(([, c]) => castRow(c)).join('')}</div>` : ''}
                ${offscreen.length ? `<div class="gf-section-label">Offscreen (${offscreen.length})</div><div class="gf-chips">${offscreen.map(([, c]) => `<span class="gf-chip">${esc(c.name)}</span>`).join('')}</div>` : ''}
                ${w.threads?.length ? `<div class="gf-section-label">Threads</div><ul class="gf-list">${w.threads.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
                ${w.seeds?.length ? `<div class="gf-section-label">Seeds</div><ul class="gf-list">${w.seeds.map(s => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
                ${w.timers?.length ? `<div class="gf-section-label">Timers</div><ul class="gf-list">${w.timers.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
            `;
            container.querySelector('.gf-open-world-ed')?.addEventListener('click', () => openWorldStateEditor(runtime));
            return container;
        }

        if (moduleId === 'bonds') {
            const fields = resolveBondFields(cfg.bonds);
            const chars = Object.entries(state?.characters || {});
            const bondBar = `<div class="gf-toolbar"><button type="button" class="gf-btn-xs gf-btn-primary gf-open-bonds-ed"><i class="fa-solid fa-pen" aria-hidden="true"></i> Edit Bonds</button></div>`;
            if (!chars.length) {
                container.innerHTML = `${bondBar}<div class="gf-empty">No bonds tracked yet.</div>`;
                container.querySelector('.gf-open-bonds-ed').addEventListener('click', () => openBondsEditor(runtime));
                return container;
            }
            container.innerHTML = bondBar + chars.map(([, c]) => `
                <div class="gf-card">
                    <div class="gf-card-title">${esc(c.name)} ${c.values?.mood ? `<span class="gf-badge">${esc(c.values.mood)}</span>` : ''}</div>
                    ${fields.filter(f => f.type === 'meter').map(f => {
                        const val = Number(c.values?.[f.id] ?? f.defaultValue ?? 0);
                        const pct = Math.min(100, Math.max(0, (val / (f.max || 100)) * 100));
                        return `
                            <div class="gf-meter-row">
                                <div class="gf-meter-label"><span>${esc(f.label)}</span><span>${val}/${f.max || 100}</span></div>
                                <div class="gf-meter-track"><div class="gf-meter-fill" style="width:${pct}%"></div></div>
                            </div>
                        `;
                    }).join('')}
                    ${c.recentReason ? `<div class="gf-muted-sm">${esc(c.recentReason)}</div>` : ''}
                </div>
            `).join('');
            container.querySelector('.gf-open-bonds-ed')?.addEventListener('click', () => openBondsEditor(runtime));
            return container;
        }

        if (moduleId === 'notebook') {
            const truths = state?.truths || [];
            const headerBar = `<div class="gf-toolbar"><button type="button" class="gf-btn-xs gf-btn-primary gf-open-nb-ed"><i class="fa-solid fa-pen" aria-hidden="true"></i> Edit Notebook</button></div>`;
            if (!truths.length) {
                container.innerHTML = `${headerBar}<div class="gf-empty">No hidden truths in Author's Notebook yet.</div>`;
                container.querySelector('.gf-open-nb-ed').addEventListener('click', () => openNotebookEditor(runtime));
                return container;
            }
            container.innerHTML = headerBar + truths.map(t => `
                <div class="gf-card ${t.revealed ? 'gf-revealed' : ''}">
                    <div class="gf-card-title">[${esc(t.id)}] ${t.revealed ? '<span class="gf-badge">Revealed</span>' : '<span class="gf-badge">Hidden (click to peek)</span>'}</div>
                    <div class="gf-secret ${t.revealed ? '' : 'gf-spoiler'}">${esc(t.truth)}</div>
                    ${t.when ? `<div class="gf-muted-sm">Reveals when: ${esc(t.when)}</div>` : ''}
                    ${t.clues?.length ? `<ul class="gf-list">${t.clues.map(c => `<li>${c.found ? '✓' : '⚠'} ${esc(c.text)}</li>`).join('')}</ul>` : ''}
                </div>
            `).join('');
            container.querySelector('.gf-open-nb-ed').addEventListener('click', () => openNotebookEditor(runtime));
            container.querySelectorAll('.gf-spoiler').forEach(el => el.addEventListener('click', () => el.classList.toggle('revealed')));
            return container;
        }

        if (moduleId === 'npcs') {
            const records = Object.entries(state?.records || {});
            const topBar = document.createElement('div');
            topBar.className = 'gf-toolbar';
            topBar.innerHTML = `<button type="button" class="gf-btn-xs gf-btn-primary gf-open-npc-ed"><i class="fa-solid fa-pen" aria-hidden="true"></i> Open NPC Bank Editor</button><button type="button" class="gf-btn-xs gf-open-char-lib"><i class="fa-solid fa-book" aria-hidden="true"></i> Character Library</button>`;
            topBar.querySelector('.gf-open-npc-ed').addEventListener('click', () => openNpcBankEditor(runtime));
            topBar.querySelector('.gf-open-char-lib').addEventListener('click', () => openCharacterLibraryModal(runtime, { onOpenInCreator: (rec) => openCharacterCreatorModal(runtime, { initialSource: 'library', initialRecord: rec }) }));
            container.appendChild(topBar);
            if (!records.length) {
                const empty = document.createElement('div');
                empty.className = 'gf-empty';
                // The scene cast (World / Scene Cast bar) and the NPC Bank are separate lists, so an empty
                // bank while people are on screen looks broken. Say what the bank is and how to fill it.
                const castNames = Object.values(runtime.store.getState('world')?.cast || {})
                    .filter(c => c.presence !== 'offscreen').map(c => c.name).filter(Boolean);
                if (castNames.length) {
                    const shown = castNames.slice(0, 3).join(', ') + (castNames.length > 3 ? ` +${castNames.length - 3}` : '');
                    empty.innerHTML = `No NPC dossiers yet.<div class="gf-muted-sm gf-empty-hint">${esc(shown)} ${castNames.length === 1 ? 'is' : 'are'} in the scene, but the NPC Bank keeps full dossiers separately. Open the NPC Bank Editor and use <strong>Scan Story</strong> to add them.</div>`;
                } else {
                    empty.textContent = 'No NPCs registered yet.';
                }
                container.appendChild(empty);
                return container;
            }
            const colors = dialogueColorsOn(cfg) ? resolveDialogueColors(state.records) : {};
            for (const [key, rec] of records) {
                const card = document.createElement('div');
                card.className = 'gf-card';
                const vitals = [rec.age, rec.gender, rec.sex && rec.sex !== rec.gender ? rec.sex : '', rec.orientation].filter(Boolean).join(' · ');
                card.innerHTML = `
                    <div class="gf-card-title"><span>${colorDotHtml(colors[key])}${esc(rec.name)}</span> ${vitals ? `<span class="gf-badge">${esc(vitals)}</span>` : ''}</div>
                    ${rec.role ? `<div class="gf-kv"><span>Role</span><span>${esc(rec.role)}</span></div>` : ''}
                    ${rec.whereToFind ? `<div class="gf-kv"><span>Haunt</span><span>${esc(rec.whereToFind)}</span></div>` : ''}
                    ${rec.appearance ? `<div class="gf-muted-sm">${esc(rec.appearance)}</div>` : ''}
                    ${rec.agenda ? `<div class="gf-kv"><span>Agenda</span><span>${esc(rec.agenda)}</span></div>` : ''}
                    ${rec.secrets?.length ? `<div class="gf-kv"><span>Secrets</span><span class="gf-secret">${esc(rec.secrets.join(' | '))}</span></div>` : ''}
                    <div class="gf-card-actions">
                        <button type="button" class="gf-btn-xs gf-npc-edit"><i class="fa-solid fa-pen" aria-hidden="true"></i> Edit</button>
                        <button type="button" class="gf-btn-xs gf-npc-save-lib"><i class="fa-solid fa-book" aria-hidden="true"></i> Save</button>
                        <button type="button" class="gf-btn-xs gf-npc-del">Delete</button>
                    </div>
                `;
                card.querySelector('.gf-npc-edit').addEventListener('click', () => openNpcBankEditor(runtime, { focusKey: key }));
                card.querySelector('.gf-npc-save-lib').addEventListener('click', () => openSaveToLibraryDialog(runtime, extractIdentityFromNpc(rec), { hasBuildSnapshot: false }));
                card.querySelector('.gf-npc-del').addEventListener('click', () => {
                    runtime.store.recordUserEdit('npcs', { delta: { deleteKey: key }, summary: `Deleted ${rec.name}` });
                });
                container.appendChild(card);
            }
            return container;
        }

        if (moduleId === 'dungeonMaps') {
            const maps = runtime.store.getState('maps') || {};
            const site = maps.activeSiteId ? maps.sites?.[maps.activeSiteId] : null;
            const controls = document.createElement('div');
            controls.className = 'gf-chips';
            controls.innerHTML = `
                <button type="button" class="gf-btn-xs gf-btn-primary gf-map-sample">+ Create Sample Dungeon</button>
                ${site ? '<button type="button" class="gf-btn-xs gf-map-evolve"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i> Run Evolution Tick</button>' : ''}
            `;
            controls.querySelector('.gf-map-sample').addEventListener('click', () => {
                runtime.store.recordUserEdit('maps', { delta: { upsertSite: createSampleDungeonSite() }, summary: 'Created sample dungeon' });
            });
            controls.querySelector('.gf-map-evolve')?.addEventListener('click', () => {
                runtime.mapArchitect.evolveActiveSite({ force: true }).catch(() => {});
            });
            container.appendChild(controls);

            if (site) {
                container.appendChild(renderSpatialMap({
                    site,
                    mapsState: maps,
                    onMoveParty: (areaId) => {
                        runtime.store.recordUserEdit('maps', {
                            delta: { transactions: [{ type: 'MOVE_PARTY', areaId }] },
                            summary: `Moved party to ${areaId}`,
                        });
                    },
                    onMoveToArea: (areaId) => {
                        runtime.store.recordUserEdit('maps', {
                            delta: { transactions: [{ type: 'MOVE_PARTY', areaId }] },
                            summary: `Moved party to ${areaId}`,
                        });
                    },
                    onRevealAsset: (assetId) => {
                        runtime.store.recordUserEdit('maps', {
                            delta: { transactions: [{ type: 'SET_ASSET', assetId, playerKnowledge: 'KNOWN' }] },
                            summary: `Revealed asset ${assetId}`,
                        });
                    },
                    onNavigateSite: (siteId) => {
                        runtime.store.recordUserEdit('maps', { delta: { setActiveSite: siteId }, summary: `Switched map to ${siteId}` });
                    },
                    onCrudAction: (delta, summary) => {
                        runtime.store.recordUserEdit('maps', { delta, summary: summary || 'Edited map' });
                    },
                }));
            } else {
                const empty = document.createElement('div');
                empty.className = 'gf-empty';
                empty.textContent = 'No mapped site yet. Click "+ Create Sample Dungeon" or let the Narrator call CreateAreaMap.';
                container.appendChild(empty);
            }
            return container;
        }

        if (moduleId === 'sceneView') {
            const scenePrev = runtime.visuals.previewScenePrompt();
            const cache = runtime.visuals.getSceneCache();
            const world = runtime.store.getState('world') || {};
            const present = Object.values(world.cast || {}).filter(c => c.presence === 'present');
            container.innerHTML = `
                <div class="gf-card">
                    <div class="gf-card-title">Scene View <button type="button" class="gf-btn-xs gf-btn-primary gf-gen-scene"><i class="fa-solid fa-palette" aria-hidden="true"></i> Generate Scene</button></div>
                    ${cache.lastUrl ? `<img src="${esc(cache.lastUrl)}" class="gf-custom-hud-portrait" alt="Scene" />` : ''}
                    <div class="gf-muted-sm"><strong>Outfit-Aware Scene Prompt:</strong> ${esc(scenePrev.prompt)}</div>
                </div>
                <div class="gf-section-label">Present Cast Portraits (${present.length})</div>
                ${present.length ? present.map(c => {
                    const pPrev = runtime.visuals.previewPortraitPrompt(c.name);
                    return `
                        <div class="gf-card">
                            <div class="gf-card-title">${esc(c.name)} <button type="button" class="gf-btn-xs gf-gen-port" data-name="${esc(c.name)}"><i class="fa-solid fa-palette" aria-hidden="true"></i> Portrait</button></div>
                            <div class="gf-muted-sm">${esc(pPrev.prompt)}</div>
                        </div>
                    `;
                }).join('') : '<div class="gf-empty">No present cast members yet.</div>'}
            `;
            container.querySelector('.gf-gen-scene')?.addEventListener('click', () => {
                runtime.visuals.generateSceneImage();
            });
            container.querySelectorAll('.gf-gen-port').forEach(b => {
                b.addEventListener('click', () => runtime.visuals.generateNpcPortrait(b.dataset.name));
            });
            return container;
        }

        if (moduleId === 'customTrackers') {
            const all = resolveAllTrackers(state, cfg);
            const perm = all.filter(t => t.status !== 'archived' && t.scope === 'permanent');
            const temp = all.filter(t => t.status !== 'archived' && t.scope === 'temporary');
            const archived = all.filter(t => t.status === 'archived');

            const renderTrackerCard = (s, isArch = false) => {
                const body = renderTrackerBody(s, state?.values?.[s.id]);
                return `
                    <div class="gf-card">
                        <div class="gf-card-title">
                            <span>${s.locked ? '🔒 ' : ''}${esc(s.name)} ${s.origin === 'dynamic' ? '<span class="gf-badge">Dynamic</span>' : ''}${s.owner ? `<span class="gf-badge">${esc(s.owner)}</span>` : ''}</span>
                            <div class="gf-chips" style="margin:0;">
                                ${!isArch ? `<button type="button" class="gf-btn-xs gf-ct-prom" data-id="${esc(s.id)}" data-next="${s.scope === 'temporary' ? 'permanent' : 'temporary'}" title="Switch Permanent/Temporary">${s.scope === 'temporary' ? '↑ Perm' : '↓ Temp'}</button>` : ''}
                                <button type="button" class="gf-btn-xs gf-ct-lock" data-id="${esc(s.id)}" title="Lock">${s.locked ? '<i class="fa-solid fa-lock-open" aria-hidden="true"></i>' : '<i class="fa-solid fa-lock" aria-hidden="true"></i>'}</button>
                                ${!isArch ? `<button type="button" class="gf-btn-xs gf-ct-inj" data-id="${esc(s.id)}" title="Toggle Prompt Injection">${s.injectToPrompt ? '<i class="fa-solid fa-eye" aria-hidden="true"></i>' : '<i class="fa-solid fa-eye-slash" aria-hidden="true"></i>'}</button>` : ''}
                                ${isArch
                                    ? `<button type="button" class="gf-btn-xs gf-ct-rest" data-id="${esc(s.id)}">Restore</button>`
                                    : `<button type="button" class="gf-btn-xs gf-ct-arch" data-id="${esc(s.id)}" title="Archive"><i class="fa-solid fa-box-archive" aria-hidden="true"></i></button>`}
                            </div>
                        </div>
                        ${s.goal ? `<div class="gf-muted-sm" style="margin-bottom:4px;">Goal: ${esc(s.goal)}</div>` : ''}
                        ${body}
                    </div>
                `;
            };

            container.innerHTML = `
                <div class="gf-toolbar">
                    <button type="button" class="gf-btn-xs gf-btn-primary gf-open-ct-ed">+ New / Edit Trackers</button>
                    <span class="gf-badge">Dynamic: ${cfg.customTrackers?.dynamicEnabled ? `ON (${temp.filter(t => t.origin === 'dynamic').length}/${cfg.customTrackers?.maxTemporary ?? 4} Temp · ${perm.filter(t => t.origin === 'dynamic').length}/${cfg.customTrackers?.maxPermanent ?? 4} Perm)` : 'OFF'}</span>
                </div>
                ${perm.length ? `<div class="gf-section-label">Permanent (${perm.length})</div>${perm.map(t => renderTrackerCard(t, false)).join('')}` : ''}
                ${temp.length ? `<div class="gf-section-label">Temporary (${temp.length})</div>${temp.map(t => renderTrackerCard(t, false)).join('')}` : ''}
                ${(!perm.length && !temp.length) ? '<div class="gf-empty">No active trackers. Click "+ New / Edit Trackers" or enable Dynamic Trackers in Settings → Trackers.</div>' : ''}
                ${archived.length ? `<details style="margin-top:8px;"><summary class="gf-section-label" style="cursor:pointer;">Archived (${archived.length})</summary>${archived.map(t => renderTrackerCard(t, true)).join('')}</details>` : ''}
            `;
            container.querySelector('.gf-open-ct-ed')?.addEventListener('click', () => openCustomTrackerEditor(runtime));
            container.querySelectorAll('.gf-ct-prom').forEach(b => b.addEventListener('click', () => runtime.store.recordUserEdit('customTrackers', { delta: { promoteTracker: { id: b.dataset.id, scope: b.dataset.next } }, summary: 'Changed tracker scope' })));
            container.querySelectorAll('.gf-ct-lock').forEach(b => b.addEventListener('click', () => runtime.store.recordUserEdit('customTrackers', { delta: { toggleLock: b.dataset.id }, summary: 'Toggled tracker lock' })));
            container.querySelectorAll('.gf-ct-inj').forEach(b => b.addEventListener('click', () => runtime.store.recordUserEdit('customTrackers', { delta: { toggleInject: b.dataset.id }, summary: 'Toggled tracker prompt injection' })));
            container.querySelectorAll('.gf-ct-arch').forEach(b => b.addEventListener('click', () => runtime.store.recordUserEdit('customTrackers', { delta: { retireTrackers: [b.dataset.id] }, summary: 'Archived tracker' })));
            container.querySelectorAll('.gf-ct-rest').forEach(b => b.addEventListener('click', () => runtime.store.recordUserEdit('customTrackers', { delta: { restoreTracker: b.dataset.id }, summary: 'Restored tracker' })));
            return container;
        }

        if (moduleId === 'chatter') {
            const latest = state?.latest;
            container.innerHTML = latest
                ? `<div class="gf-card"><div class="gf-card-title">${esc(latest.speaker)}</div><div class="gf-quote">"${esc(latest.text)}"</div></div>`
                : '<div class="gf-empty">No inner chatter captured yet.</div>';
            return container;
        }

        if (moduleId === 'playerCard') {
            return renderPlayerCardTab(runtime, container);
        }

        if (moduleId === 'rpgSheet') {
            const pc = state?.pc || {};
            const schema = runtime.getActiveSchema();
            // Card profile: which blocks the card shows (legacy schemas: from schema.sections).
            const cardProfile = resolveCardProfile(schema, pc);
            const sec = blockFlags(cardProfile, 'show');
            const vitalsHtml = (u, p, f) => [
                f.hp ? `${u.hp ?? 25}/${u.maxHp ?? 25}` : '',
                f.willpower ? `${u.willpower ?? 20}/${u.maxWillpower ?? 20}` : '',
            ].filter(Boolean).join(' · ');
            const vitalsLabel = (p, f) => [f.hp ? p.vitals.hp.label : '', f.willpower ? p.vitals.willpower.label : ''].filter(Boolean).join(' · ');
            const poolsHtml = (u, p) => unitPools(u, p).map(r => `
                <div class="gf-meter-row">
                    <div class="gf-meter-label"><span>${esc(r.label)}</span><span>${r.cur}/${r.max}</span></div>
                    <div class="gf-meter-track"><div class="gf-meter-fill" style="width:${Math.round((r.cur / r.max) * 100)}%"></div></div>
                </div>`).join('');
            const equipBonuses = computeEquipmentBonuses(runtime.store.getState('economy'));
            const derived = computeDerivedSheetStats(pc, schema, equipBonuses, pc.classBonuses || {});
            const party = Object.entries(state?.party || {});
            const benched = Object.entries(state?.benchedParty || {});
            const quests = state?.quests || [];
            const progOn = isProgressionActive(getSheetProgressionRules(runtime));
            const pcUnspent = progOn ? unitUnspentPoints(runtime, pc) : 0;
            const adv = resolveAdvancementRules(state, { schema });
            const showSkillsTab = skillGrowthActive(adv, progOn);
            if (rpgSubTab === 'skills' && !showSkillsTab) rpgSubTab = 'sheet';
            const pcLvlBadge = levelBadgeText(pc, adv);

            container.innerHTML = `
                <div class="gf-subtabs gf-segmented" role="tablist">
                    <button type="button" role="tab" aria-selected="${rpgSubTab === 'sheet'}" class="gf-seg-btn ${rpgSubTab === 'sheet' ? 'active' : ''}" data-rst="sheet">Sheet</button>
                    ${showSkillsTab ? `<button type="button" role="tab" aria-selected="${rpgSubTab === 'skills'}" class="gf-seg-btn ${rpgSubTab === 'skills' ? 'active' : ''}" data-rst="skills">Skills</button>` : ''}
                    <button type="button" role="tab" aria-selected="${rpgSubTab === 'abilities'}" class="gf-seg-btn ${rpgSubTab === 'abilities' ? 'active' : ''}" data-rst="abilities">Abilities</button>
                    <button type="button" role="tab" aria-selected="${rpgSubTab === 'party'}" class="gf-seg-btn ${rpgSubTab === 'party' ? 'active' : ''}" data-rst="party">Party (${party.length})</button>
                    <button type="button" role="tab" aria-selected="${rpgSubTab === 'quests'}" class="gf-seg-btn ${rpgSubTab === 'quests' ? 'active' : ''}" data-rst="quests">Quests (${quests.length})</button>
                </div>
                <div class="gf-toolbar gf-tool-strip">
                    <button type="button" class="gf-btn-xs gf-open-sheet-ed" title="Edit Sheet" aria-label="Edit Sheet"><i class="fa-solid fa-pen" aria-hidden="true"></i><span class="gf-tool-label"> Edit</span></button>
                    <button type="button" class="gf-btn-xs gf-open-char-creator" title="Character Creator" aria-label="Character Creator"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i><span class="gf-tool-label"> Creator</span></button>
                    <button type="button" class="gf-btn-xs gf-open-char-lib-rpg" title="Character Library" aria-label="Character Library"><i class="fa-solid fa-book" aria-hidden="true"></i><span class="gf-tool-label"> Library</span></button>
                    <button type="button" class="gf-btn-xs gf-open-skill-codex" title="Skill Codex" aria-label="Skill Codex"><i class="fa-solid fa-bolt" aria-hidden="true"></i><span class="gf-tool-label"> Skills</span></button>
                    <button type="button" class="gf-btn-xs gf-open-ruleset-ed gf-tool-system" title="Customize System (${esc(schema.name)})" aria-label="Customize System"><i class="fa-solid fa-gear" aria-hidden="true"></i><span class="gf-tool-label gf-tool-system-name"> ${esc(schema.name)}</span></button>
                </div>
                <div class="gf-rpg-subbody"></div>
            `;
            container.querySelectorAll('[data-rst]').forEach(b => b.addEventListener('click', () => { rpgSubTab = b.dataset.rst; render(); }));
            container.querySelector('.gf-open-sheet-ed').addEventListener('click', () => openSheetEditor({ runtime }));
            container.querySelector('.gf-open-char-creator').addEventListener('click', () => openCharacterCreatorModal(runtime));
            container.querySelector('.gf-open-char-lib-rpg').addEventListener('click', () => openCharacterLibraryModal(runtime, { onOpenInCreator: (rec) => openCharacterCreatorModal(runtime, { initialSource: 'library', initialRecord: rec }) }));
            container.querySelector('.gf-open-skill-codex').addEventListener('click', () => openClassCodexModal(runtime, { initialTab: 'skills' }));
            container.querySelector('.gf-open-ruleset-ed').addEventListener('click', () => {
                openRulesetBuilder({
                    runtime,
                    onApply: (newSchema) => {
                        updateScopedConfig('rpgCombat', runtime.getCharKey(), t => {
                            t.rpg = { ...(t.rpg || {}), rulesetId: newSchema.id, customSchemas: { ...(t.rpg?.customSchemas || {}), [newSchema.id]: newSchema } };
                        });
                        runtime.store.recordUserEdit('rpgSheet', { delta: { applySchema: newSchema }, summary: `Applied ${newSchema.name}` });
                        runtime.refreshAllUi();
                    },
                });
            });

            const sub = container.querySelector('.gf-rpg-subbody');
            if (rpgSubTab === 'sheet') {
                sub.innerHTML = `
                    <div class="gf-card">
                        <div class="gf-card-title">
                            <span>${esc(pc.name || 'Hero')}${(sec.levelXp && pcLvlBadge) || sec.identity || sec.classInfo ? ` <span class="gf-badge">${sec.levelXp && pcLvlBadge ? `${esc(pcLvlBadge)} ` : ''}${sec.identity && pc.species ? `${esc(pc.species)} ` : ''}${sec.classInfo ? esc(pc.className || 'No class') : ''}</span>` : ''}</span>
                            <button type="button" class="gf-btn-xs gf-save-pc-lib" title="Save PC to Global Character Library"><i class="fa-solid fa-book" aria-hidden="true"></i> Save PC</button>
                        </div>
                        ${sec.identity && pc.bio ? `<div class="gf-muted-sm" style="margin-bottom:4px;">${esc(String(pc.bio).slice(0, 140))}</div>` : ''}
                        ${sec.hp || sec.willpower ? `<div class="gf-kv"><span>${esc(vitalsLabel(cardProfile, sec))}</span><strong>${vitalsHtml(pc, cardProfile, sec)}</strong></div>` : ''}
                        ${sec.combatLines ? `<div class="gf-kv"><span>${esc(schema.defenseLabel || 'AC')} (Base/Total)</span><strong>${derived.baseAc} / ${derived.totalAc}</strong></div>` : ''}
                        ${sec.resources ? poolsHtml(pc, cardProfile) : ''}
                        ${sec.hitDice && pc.hitDice ? `<div class="gf-kv"><span>Hit Dice</span><span>${esc(pc.hitDice.die)} (${pc.hitDice.cur}/${pc.hitDice.max})</span></div>` : ''}
                        ${sec.levelXp ? xpLineHtml(pc, adv) : ''}
                        ${sec.levelXp ? levelUpButtonHtml(pc, adv, 'pc') : ''}
                        ${progOn ? `<button type="button" class="gf-btn-xs ${pcUnspent ? 'gf-btn-primary' : ''} gf-alloc-open" data-k="pc"><i class="fa-solid fa-star" aria-hidden="true"></i> Allocate Points${pcUnspent ? ` <span class="gf-badge gf-alloc-badge">${pcUnspent} unspent</span>` : ''}</button>` : ''}
                    </div>
                    ${!cardProfile.legacy && sec.sections ? `<div class="gf-card">${sectionKvHtml(resolveSectionLayout(cfg, pc), pc.sections) || '<div class="gf-muted-sm">No card sections filled yet.</div>'}</div>` : ''}
                    <div class="gf-stat-grid" ${sec.attributes ? '' : 'style="display:none;"'}>
                        ${(schema.attributes || []).map(a => {
                            const mod = derived.modifiers[a.id] ?? 0;
                            return `<div class="gf-stat-box"><div class="gf-muted-sm">${esc(a.id)}</div><strong>${derived.scores[a.id]}</strong>${schema.modifierMode !== 'none' ? `<span class="gf-badge">${mod >= 0 ? '+' : ''}${mod}</span>` : ''}</div>`;
                        }).join('')}
                    </div>
                    ${sec.saves && Object.keys(derived.saves).length ? `<div class="gf-section-label">Saves</div><div class="gf-chips">${Object.entries(derived.saves).map(([k, v]) => `<span class="gf-chip">${esc(k)} ${v >= 0 ? '+' : ''}${v}</span>`).join('')}</div>` : ''}
                    ${sec.skills && derived.skills.length ? `<div class="gf-section-label">Skills</div><div class="gf-chips">${derived.skills.map(s => {
                        const raw = (pc.skills || []).find(x => (typeof x === 'string' ? x : x.name) === s.name);
                        const r = normalizeRichEntry(raw && typeof raw === 'object' ? { ...raw, statId: s.statId } : (raw || s), 'Skill');
                        const g = skillChipDecor(pc, adv, s.name);
                        const tip = tipAttr({ title: `${r.name || s.name} (${s.total >= 0 ? '+' : ''}${s.total})`, badge: 'Skill', description: r.description || `Proficiency in ${s.name}.`, effect: r.effect || `Total modifier ${s.total >= 0 ? '+' : ''}${s.total} on ${s.name} checks.`, meta: [r.meta, g.meta].filter(Boolean).join(' • ') });
                        return `<span class="gf-chip gf-has-tip${g.cls}"${g.style} ${tip}>${esc(s.name)} ${s.total >= 0 ? '+' : ''}${s.total}${g.dot}</span>`;
                    }).join('')}</div>` : ''}
                    ${sec.traits && pc.traits?.length ? `<div class="gf-section-label">Traits</div><div class="gf-chips">${pc.traits.map(t => {
                        const r = normalizeRichEntry(t, 'Trait');
                        const tip = tipAttr({ title: r.name, badge: r.category || 'Trait', description: r.description, effect: r.effect, meta: r.meta });
                        return `<span class="gf-chip gf-has-tip" ${tip}>${esc(r.name)}</span>`;
                    }).join('')}</div>` : ''}
                    ${sec.statuses && pc.statuses?.length ? `<div class="gf-section-label">Statuses</div><div class="gf-chips">${pc.statuses.map(s => {
                        const r = normalizeRichEntry(s, 'Status');
                        const tip = tipAttr({ title: r.name, badge: 'Status', description: r.description || 'Active condition.', effect: r.effect, meta: r.meta });
                        return `<span class="gf-chip gf-has-tip" ${tip}>${esc(r.name)}</span>`;
                    }).join('')}</div>` : ''}
                `;
                sub.querySelector('.gf-save-pc-lib')?.addEventListener('click', () => {
                    const csState = runtime.store.getState('classSystem')?.state;
                    openSaveToLibraryDialog(runtime, extractCharacterFromSheetUnit(pc, { includeBuildSnapshot: true, rulesetId: schema.id, classState: csState }), { hasBuildSnapshot: true });
                });
                sub.querySelector('.gf-alloc-open')?.addEventListener('click', () => openPointAllocationModal(runtime, { unitKey: 'pc' }));
                sub.querySelector('.gf-levelup-btn')?.addEventListener('click', () => {
                    runtime.store.recordUserEdit('rpgSheet', { delta: { levelUp: {} }, summary: 'Applied Class Level-Up' });
                    // Class mastery's level-up tick only exists in systems with character levels.
                    if (cfg.modules?.classSystem && hasCharacterLevels(adv)) {
                        runtime.store.recordUserEdit('classSystem', { delta: { levelUpTick: true }, summary: 'Level-up class mastery' });
                        runtime.syncClassToRpgSheet();
                    }
                });
            } else if (rpgSubTab === 'skills') {
                renderSkillsSubtab(sub, {
                    runtime,
                    state,
                    adv,
                    progRules: getSheetProgressionRules(runtime),
                    unitKey: rpgSkillsUnit,
                    setUnitKey: (k) => { rpgSkillsUnit = k; render(); },
                    openAllocation: (k) => openPointAllocationModal(runtime, { unitKey: k }),
                });
            } else if (rpgSubTab === 'abilities') {
                const abs = pc.abilities || [];
                const slots = Object.entries(pc.spellSlots || {});
                sub.innerHTML = `
                    <div class="gf-section-label">Abilities (${abs.length})</div>
                    ${!sec.abilities && !cardProfile.legacy ? '<div class="gf-empty">Abilities are hidden by this card profile.</div>' : abs.length ? abs.map(a => {
                        const r = normalizeRichEntry(a, 'Active');
                        const tip = tipAttr({ title: r.name, badge: r.category, description: r.description, effect: r.effect, meta: r.meta });
                        return `<div class="gf-card gf-has-tip" ${tip}><div class="gf-card-title">${esc(r.name)} <span class="gf-badge">${esc(r.category)}</span></div>${r.description ? `<div class="gf-muted-sm">${esc(r.description)}</div>` : ''}${r.effect ? `<div class="gf-muted-sm" style="color:var(--gf-good);">${esc(r.effect)}</div>` : ''}</div>`;
                    }).join('') : '<div class="gf-empty">No abilities yet.</div>'}
                    ${sec.spells ? `
                        <div class="gf-section-label">Spells & Slots</div>
                        ${pc.cantrips?.length ? `<div class="gf-card"><div class="gf-muted-sm" style="margin-bottom:4px;"><strong>Cantrips</strong></div><div class="gf-chips">${pc.cantrips.map(c => {
                            const r = normalizeRichEntry(c, 'Cantrip');
                            const tip = tipAttr({ title: r.name, badge: 'Cantrip', description: r.description || 'At-will cantrip.', effect: r.effect, meta: r.meta });
                            return `<span class="gf-chip gf-has-tip" ${tip}>${esc(r.name)}</span>`;
                        }).join('')}</div></div>` : ''}
                        ${slots.map(([lvl, p]) => `<div class="gf-card"><div class="gf-kv"><strong>Level ${lvl} (${p.cur}/${p.max})</strong></div><div class="gf-chips" style="margin-top:4px;">${(p.spells || []).map(sp => {
                            const r = normalizeRichEntry(sp, `L${lvl} Spell`);
                            const tip = tipAttr({ title: r.name, badge: `L${lvl} Spell`, description: r.description || `Level ${lvl} spell.`, effect: r.effect, meta: r.meta });
                            return `<span class="gf-chip gf-has-tip" ${tip}>${esc(r.name)}</span>`;
                        }).join('')}</div></div>`).join('')}
                    ` : ''}
                `;
            } else if (rpgSubTab === 'party') {
                sub.innerHTML = `
                    <div class="gf-toolbar"><button type="button" class="gf-btn-xs gf-btn-primary gf-party-add-lib"><i class="fa-solid fa-book" aria-hidden="true"></i> Add from Character Library</button></div>
                    <div class="gf-section-label">Active Party (${party.length})</div>
                    ${party.length ? party.map(([k, m]) => `
                        <div class="gf-card">
                            <div class="gf-card-title">
                                <span>${esc(m.name)} (${m.species ? `${esc(m.species)} ` : ''}${esc(m.className)})</span>
                                <div class="gf-chips" style="margin:0;">
                                    <button type="button" class="gf-btn-xs gf-party-save-lib" data-k="${k}"><i class="fa-solid fa-book" aria-hidden="true"></i> Save</button>
                                    ${progOn ? `<button type="button" class="gf-btn-xs gf-alloc-open" data-k="${k}"><i class="fa-solid fa-star" aria-hidden="true"></i> Points${unitUnspentPoints(runtime, m) ? ` (${unitUnspentPoints(runtime, m)})` : ''}</button>` : ''}
                                    <button type="button" class="gf-btn-xs gf-bench-btn" data-k="${k}">Bench</button>
                                </div>
                            </div>
                            ${(() => {
                                const mp = resolveCardProfile(schema, m);
                                const mf = blockFlags(mp, 'show');
                                if (mp.legacy) return `<div class="gf-kv"><span>HP / WP</span><span>${m.hp}/${m.maxHp} · ${m.willpower}/${m.maxWillpower}</span></div>`;
                                return `${mf.hp || mf.willpower ? `<div class="gf-kv"><span>${esc(vitalsLabel(mp, mf).replace(' · ', ' / '))}</span><span>${vitalsHtml(m, mp, mf)}</span></div>` : ''}${mf.resources ? poolsHtml(m, mp) : ''}`;
                            })()}
                            ${adv.classic ? '' : `${levelBadgeText(m, adv) ? `<div class="gf-kv"><span>Level</span><span>${esc(levelBadgeText(m, adv))}</span></div>` : ''}${m.xp !== undefined ? xpLineHtml(m, adv) : ''}${levelUpButtonHtml(m, adv, k)}`}
                        </div>
                    `).join('') : '<div class="gf-empty">Solo adventuring.</div>'}
                    ${benched.length ? `<div class="gf-section-label">Benched (${benched.length})</div>` + benched.map(([k, m]) => `
                        <div class="gf-kv"><span>${esc(m.name)}</span><button type="button" class="gf-btn-xs gf-unbench-btn" data-k="${k}">Unbench</button></div>
                    `).join('') : ''}
                `;
                sub.querySelector('.gf-party-add-lib')?.addEventListener('click', () => openCharacterLibraryModal(runtime, { onOpenInCreator: (rec) => openCharacterCreatorModal(runtime, { initialSource: 'library', initialRecord: rec }) }));
                sub.querySelectorAll('.gf-party-save-lib').forEach(b => b.addEventListener('click', () => {
                    const m = state?.party?.[b.dataset.k];
                    if (m) openSaveToLibraryDialog(runtime, extractCharacterFromSheetUnit(m, { includeBuildSnapshot: true, rulesetId: schema.id }), { hasBuildSnapshot: true });
                }));
                sub.querySelectorAll('.gf-alloc-open').forEach(b => b.addEventListener('click', () => openPointAllocationModal(runtime, { unitKey: b.dataset.k })));
                sub.querySelectorAll('.gf-party-levelup-btn').forEach(b => b.addEventListener('click', () => {
                    runtime.store.recordUserEdit('rpgSheet', { delta: { levelUp: { unit: b.dataset.k } }, summary: `Applied level-up for ${state?.party?.[b.dataset.k]?.name || b.dataset.k}` });
                }));
                sub.querySelectorAll('.gf-bench-btn').forEach(b => b.addEventListener('click', () => runtime.store.recordUserEdit('rpgSheet', { delta: { benchKey: b.dataset.k }, summary: 'Benched party member' })));
                sub.querySelectorAll('.gf-unbench-btn').forEach(b => b.addEventListener('click', () => runtime.store.recordUserEdit('rpgSheet', { delta: { unbenchKey: b.dataset.k }, summary: 'Unbenched party member' })));
            } else if (!sec.quests) {
                sub.innerHTML = '<div class="gf-empty">Quests are hidden by this card profile (still tracked).</div>';
            } else {
                sub.innerHTML = quests.length ? quests.map(q => `
                    <div class="gf-card">
                        <div class="gf-card-title">${esc(q.title)} <span class="gf-badge">${esc(q.status)}</span></div>
                        ${q.deadline ? `<div class="gf-muted-sm">Due: ${esc(q.deadline)}</div>` : ''}
                    </div>
                `).join('') : '<div class="gf-empty">No active quests.</div>';
            }
            return container;
        }

        if (moduleId === 'classSystem') {
            const st = state?.state;
            if (!st) return container;
            const loadout = computeActiveClassLoadout(st, state?.codex || {});
            const unlockedSkills = [...(loadout.activeSkills || []), ...(loadout.capstoneSkills || [])];
            container.innerHTML = `
                <div class="gf-card">
                    <div class="gf-card-title">${esc(st.activeClassName)} <span class="gf-badge">${esc(st.tier.toUpperCase())}</span></div>
                    <div class="gf-meter-label"><span>Mastery</span><span>${st.mastery}/100</span></div>
                    <div class="gf-meter-track"><div class="gf-meter-fill" style="width:${st.mastery}%"></div></div>
                    <div class="gf-chips" style="margin-top:8px;">
                        <button type="button" class="gf-btn-xs gf-btn-primary gf-open-codex"><i class="fa-solid fa-scroll" aria-hidden="true"></i> Open Class Codex</button>
                        <button type="button" class="gf-btn-xs gf-open-skill-tab"><i class="fa-solid fa-bolt" aria-hidden="true"></i> Skill Codex</button>
                        <button type="button" class="gf-btn-xs gf-toggle-cwidget">${cfg.classSystem?.floatingWidget ? 'Hide' : 'Show'} Floating Widget</button>
                    </div>
                </div>
                ${unlockedSkills.length ? `
                    <div class="gf-section-label">Unlocked Class Skills (${unlockedSkills.length})</div>
                    <div class="gf-chips">${unlockedSkills.map(sk => {
                        const r = normalizeRichEntry(sk, 'Class Skill');
                        const tip = tipAttr({ title: r.name, badge: r.category, description: r.description, effect: r.effect, meta: r.meta });
                        return `<span class="gf-chip gf-has-tip" ${tip}>${esc(r.name)}</span>`;
                    }).join('')}</div>
                ` : ''}
                ${st.ambition ? `<div class="gf-card"><div class="gf-card-title">Ambition: ${esc(st.ambition.targetName)} <span class="gf-badge">${esc(st.ambition.status)}</span></div></div>` : ''}
            `;
            container.querySelector('.gf-open-codex').addEventListener('click', () => openClassCodexModal(runtime, { initialTab: 'classes' }));
            container.querySelector('.gf-open-skill-tab')?.addEventListener('click', () => openClassCodexModal(runtime, { initialTab: 'skills' }));
            container.querySelector('.gf-toggle-cwidget').addEventListener('click', () => {
                updateScopedConfig('rpgCombat', runtime.getCharKey(), t => {
                    t.classSystem = { ...(t.classSystem || {}), floatingWidget: !t.classSystem?.floatingWidget };
                });
                runtime.refreshAllUi();
            });
            return container;
        }

        if (moduleId === 'economy') {
            const curr = Object.entries(state?.currency || {}).map(([k, v]) => `${v} ${k}`).join(' · ') || '0 gold';
            const bonuses = computeEquipmentBonuses(state);
            const items = state?.items || [];
            container.innerHTML = `
                <div class="gf-card">
                    <div class="gf-kv"><span>Currency</span><strong>${esc(curr)}</strong></div>
                    <div class="gf-kv"><span>Equip Bonuses</span><span>AC +${bonuses.ac} · Atk +${bonuses.atk} · Dmg +${bonuses.dmg}</span></div>
                </div>
                <div class="gf-form-inline">
                    <input class="gf-input gf-inv-name" placeholder="Item name" />
                    <select class="gf-select-xs gf-inv-cat">
                        <option value="weapon">Weapon</option>
                        <option value="armor">Armor</option>
                        <option value="consumable">Consumable</option>
                        <option value="gear">Gear</option>
                    </select>
                    <button type="button" class="gf-btn-xs gf-inv-add">+ Add</button>
                </div>
                ${items.length ? items.map(it => {
                    const bonusParts = Object.entries(it.bonuses || {}).map(([k, v]) => `${k.toUpperCase()} +${v}`);
                    const effText = typeof it.effect === 'string'
                        ? it.effect
                        : it.effect?.heal ? `Restores ${it.effect.heal} HP` : bonusParts.join(', ');
                    const tip = tipAttr({
                        title: it.name,
                        badge: `${it.rarity || 'Common'} ${it.category}`,
                        description: it.description || `${it.category} item (Value: ${it.value ?? 0}g).`,
                        effect: effText,
                        meta: `Qty: ${it.qty}${it.equipped ? ' • Equipped' : ''}`,
                    });
                    return `
                        <div class="gf-card gf-has-tip" ${tip}>
                            <div class="gf-card-title">${esc(it.name)} <span class="gf-badge">${esc(it.category)} x${it.qty}</span></div>
                            <div class="gf-chips">
                                ${(it.category === 'weapon' || it.category === 'armor') ? `<button type="button" class="gf-btn-xs gf-inv-equip" data-id="${it.id}" data-eq="${it.equipped ? '0' : '1'}">${it.equipped ? 'Unequip' : 'Equip'}</button>` : ''}
                                ${it.category === 'consumable' ? `<button type="button" class="gf-btn-xs gf-btn-primary gf-inv-use" data-id="${it.id}">Use</button>` : ''}
                            </div>
                        </div>
                    `;
                }).join('') : '<div class="gf-empty">Inventory empty.</div>'}
            `;
            container.querySelector('.gf-inv-add')?.addEventListener('click', () => {
                const name = container.querySelector('.gf-inv-name').value.trim();
                const category = container.querySelector('.gf-inv-cat').value;
                if (!name) return;
                const item = {
                    name, category, qty: 1, value: 15,
                    bonuses: category === 'weapon' ? { atk: 1, dmg: 2 } : category === 'armor' ? { ac: 2 } : {},
                    effect: category === 'consumable' ? { heal: 15 } : null,
                };
                runtime.store.recordUserEdit('economy', { delta: { addItems: [item] }, summary: `Added ${name}` });
            });
            container.querySelectorAll('.gf-inv-equip').forEach(b => b.addEventListener('click', () => {
                runtime.store.recordUserEdit('economy', { delta: { equip: { id: b.dataset.id, equipped: b.dataset.eq === '1' } }, summary: 'Updated equipment' });
            }));
            container.querySelectorAll('.gf-inv-use').forEach(b => b.addEventListener('click', () => {
                runtime.store.recordUserEdit('economy', { delta: { use: { id: b.dataset.id, targetName: 'Self' } }, summary: 'Used consumable' });
            }));
            return container;
        }

        if (moduleId === 'factions') {
            const facs = Object.values(state?.factions || {});
            const reports = runtime.store.getState('worldProgression')?.reports || [];
            container.innerHTML = `
                <div class="gf-form-inline">
                    <input class="gf-input gf-fac-name" placeholder="Add Faction..." />
                    <button type="button" class="gf-btn-xs gf-fac-add">+ Add</button>
                </div>
                ${facs.length ? facs.map(f => `
                    <div class="gf-card">
                        <div class="gf-card-title">${esc(f.name)} <span class="gf-badge">${esc(f.disposition)}</span></div>
                        <div class="gf-kv"><span>Reputation</span><span>${f.reputation}</span></div>
                        <div class="gf-kv"><span>Heat</span><span>${f.heat}/100</span></div>
                    </div>
                `).join('') : '<div class="gf-empty">No factions tracked yet.</div>'}
                <div class="gf-section-label">World Progression <button type="button" class="gf-btn-xs gf-wp-tick"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i> Advance Now</button></div>
                ${reports.length ? reports.slice(-3).reverse().map(r => `<div class="gf-card"><div class="gf-muted-sm">${esc(r.time)} (+${r.elapsedHours}h)</div><div>${esc(r.summary)}</div></div>`).join('') : '<div class="gf-empty">No world progression reports yet.</div>'}
            `;
            container.querySelector('.gf-fac-add')?.addEventListener('click', () => {
                const name = container.querySelector('.gf-fac-name').value.trim();
                if (!name) return;
                runtime.store.recordUserEdit('factions', { delta: { upsert: [{ name, reputation: 0, heat: 0 }] }, summary: `Added faction ${name}` });
            });
            container.querySelector('.gf-wp-tick')?.addEventListener('click', () => {
                runtime.worldProg.maybeRun({ force: true }).catch(() => {});
            });
            return container;
        }

        if (moduleId === 'lorebookAgent') {
            const active = runtime.lorebook.getActiveEntries();
            const stubs = runtime.lorebook.getActiveStubs?.() || [];
            const all = runtime.lorebook.getAllEntries();
            const pinned = new Set(runtime.lorebook.getPinnedIds());
            const stats = runtime.lorebook.getLastTurnStats?.() || null;
            const totalTok = (stats?.staticTokens || 0) + (stats?.dynamicTokens || 0);
            const maxTok = stats?.maxLoreTokens || cfg.lorebook?.maxLoreTokens || DEFAULT_LOREBOOK_CONFIG.maxLoreTokens;
            const tierBadge = (e) => {
                if (e.tier === 'anchor') return e.anchorKind === 'pinned' ? 'Anchor · Pinned' : (e.anchorKind === 'constant' ? 'Anchor · Const' : 'Anchor');
                if (e.source === 'tool') return 'Tool';
                if (e.source === 'decision') return 'Sticky · Dec';
                if (e.tier === 'working') return `Sticky${Number.isFinite(e.ttl) ? ` (${e.ttl}t)` : ''}`;
                return esc(e.activationSource || 'Active');
            };
            container.innerHTML = `
                <div class="gf-chips">
                    <button type="button" class="gf-btn-xs gf-lore-scan"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i> Scan Lorebooks (${all.length} indexed)</button>
                    <span class="gf-badge">${totalTok} / ${maxTok} tok</span>
                    ${stats?.dedupedNativeCount ? `<span class="gf-badge">ST-Deduped: ${stats.dedupedNativeCount}</span>` : ''}
                </div>
                <div class="gf-section-label">Active Entries (${active.length})</div>
                ${active.length ? active.map(e => `
                    <div class="gf-card">
                        <div class="gf-card-title">${esc(e.title)} <span class="gf-badge">${e.readOnly ? 'Card RO' : 'Overlay'} · ${tierBadge(e)}</span></div>
                        <div class="gf-muted-sm">${esc(e.content.slice(0, 140))}</div>
                        <button type="button" class="gf-btn-xs gf-lore-pin" data-id="${esc(e.id)}">${pinned.has(e.id) ? 'Unpin' : 'Pin'}</button>
                    </div>
                `).join('') : '<div class="gf-empty">No active lorebook entries.</div>'}
                ${stubs.length ? `
                    <div class="gf-section-label">Peripheral Index Stubs (${stubs.length})</div>
                    ${stubs.map(s => `
                        <div class="gf-card">
                            <div class="gf-card-title">${esc(s.title)} <span class="gf-badge">Stub</span></div>
                            <div class="gf-muted-sm">${esc(String(s.content || '').slice(0, 90))}</div>
                        </div>
                    `).join('')}
                ` : ''}
            `;
            container.querySelector('.gf-lore-scan')?.addEventListener('click', () => {
                runtime.lorebook.refreshIndex().then(() => runtime.refreshAllUi());
            });
            container.querySelectorAll('.gf-lore-pin').forEach(b => b.addEventListener('click', () => runtime.lorebook.togglePin(b.dataset.id)));
            return container;
        }

        if (moduleId === 'defeat') {
            container.innerHTML = '';
            container.append(renderDefeatPanel(runtime.store.getState('defeat'), runtime.defeat, render));
            return container;
        }

        if (moduleId === 'planning') {
            container.innerHTML = '';
            container.append(renderPlansPanel(state, runtime.plans, {
                config: cfg,
                saveSettings: (patch) => updateScopedConfig('trackers', runtime.getCharKey(), t => { t.planning = { ...(t.planning || {}), ...patch }; }),
            }));
            return container;
        }

        if (moduleId === 'combat') {
            if (!cfg.modules?.combat) {
                // Narrated Combat Tracker on its own: no board launchers or dice.
                container.innerHTML = '';
                if (isNarratedCombatOn(cfg)) {
                    container.append(renderNarratedCombatPanel({
                        state: runtime.store.getState('narratedCombat'),
                        rpg: cfg.modules?.rpgSheet ? runtime.store.getState('rpgSheet') : null,
                        config: cfg,
                        recordEdit: (delta, summary) => runtime.store.recordUserEdit('narratedCombat', { delta, summary }),
                    }));
                }
                return container;
            }
            container.innerHTML = `
                <div class="gf-card">
                    <div class="gf-card-title">Launch Combat Board</div>
                    <div class="gf-chips">
                        <button type="button" class="gf-btn-xs gf-btn-primary gf-launch-tac">Tactical Grid</button>
                        <button type="button" class="gf-btn-xs gf-launch-trad">Traditional JRPG</button>
                        ${cfg.combat?.lewdEnabled ? '<button type="button" class="gf-btn-xs gf-launch-lewd">Lewd Contest</button>' : ''}
                    </div>
                </div>
                <div class="gf-card">
                    <div class="gf-card-title">Quick Committed Dice Roll</div>
                    <div class="gf-form-inline">
                        <input class="gf-input gf-dice-formula" value="1d20+4" style="width:80px;" />
                        <input class="gf-input gf-dice-dc" type="number" value="14" style="width:60px;" title="Committed DC" />
                        <button type="button" class="gf-btn-xs gf-dice-go">Roll</button>
                    </div>
                    <div class="gf-dice-out gf-muted-sm"></div>
                </div>
            `;
            if (isNarratedCombatOn(cfg)) {
                container.prepend(renderNarratedCombatPanel({
                    state: runtime.store.getState('narratedCombat'),
                    rpg: cfg.modules?.rpgSheet ? runtime.store.getState('rpgSheet') : null,
                    config: cfg,
                    recordEdit: (delta, summary) => runtime.store.recordUserEdit('narratedCombat', { delta, summary }),
                }));
            }
            container.querySelector('.gf-launch-tac')?.addEventListener('click', () => runtime.startCombat({ mode: 'tactical', enemyNames: ['Raider', 'Archer'] }));
            container.querySelector('.gf-launch-trad')?.addEventListener('click', () => runtime.startCombat({ mode: 'traditional', enemyNames: ['Shadow Wolf'] }));
            container.querySelector('.gf-launch-lewd')?.addEventListener('click', () => runtime.startLewdCombat({ partnerNames: ['Partner'] }));
            container.querySelector('.gf-dice-go')?.addEventListener('click', () => {
                const formula = container.querySelector('.gf-dice-formula').value;
                const dc = Number(container.querySelector('.gf-dice-dc').value);
                const res = resolveCommittedRoll({ who: 'PC', forAction: 'Quick Check', formula, dc });
                container.querySelector('.gf-dice-out').textContent = res.ok ? res.formatted : res.error;
            });
            return container;
        }

        if (moduleId === 'scripting') {
            const active = runtime.getActiveScripts();
            const scriptStates = runtime.store.getState('scripts')?.states || {};
            if (!active.length) {
                container.innerHTML = '<div class="gf-empty">No active card scripts. Open Settings → Scripts & MVU to create or import one.</div>';
                return container;
            }
            const needsInit = active.some(s => needsScriptInit(scriptStates[s.id]));
            if (needsInit) {
                runtime.ensureActiveScriptsInitialized?.().catch(() => {});
            }
            for (const script of active) {
                const stObj = scriptStates[script.id] || {};
                if (stObj.lastError) {
                    const errCard = document.createElement('div');
                    errCard.className = 'gf-card gf-script-error';
                    errCard.innerHTML = `
                        <div class="gf-card-title">
                            <span>${esc(script.icon || '⚙')} ${esc(script.name)}</span>
                            <button type="button" class="gf-btn-xs gf-retry-script-init">Retry Init</button>
                        </div>
                        <div class="gf-muted-sm">Script error: ${esc(stObj.lastError)}</div>
                    `;
                    errCard.querySelector('.gf-retry-script-init')?.addEventListener('click', () => {
                        runtime.ensureActiveScriptsInitialized?.({ forceIds: [script.id] }).catch(() => {});
                    });
                    container.appendChild(errCard);
                }
                if (!script.hudLayout && Object.values(stObj.memoBlocks || {}).some(Boolean)) {
                    container.appendChild(renderMemoCards({
                        script,
                        memoBlocks: stObj.memoBlocks,
                        portraitUrl: stObj.portraitUrl || script.portraitUrl || '',
                    }));
                    continue;
                }
                const card = renderCustomCardHud({
                    script,
                    stateData: stObj.data || {},
                    portraitUrl: stObj.portraitUrl || script.portraitUrl || '',
                    onCommand: (cmd) => {
                        const ta = document.getElementById('send_textarea');
                        if (ta) {
                            ta.value = cmd;
                            ta.dispatchEvent(new Event('input', { bubbles: true }));
                            ta.focus();
                        } else {
                            runtime.runScriptDirectCommand?.(script.id, cmd);
                        }
                    },
                    onDirectCommand: (cmd) => runtime.runScriptDirectCommand?.(script.id, cmd),
                });
                container.appendChild(card);
            }
            return container;
        }

        if (moduleId === 'dungeonMaps') {
            const maps = runtime.store.getState('maps') || {};
            const site = maps.activeSiteId ? maps.sites?.[maps.activeSiteId] : null;
            const controls = document.createElement('div');
            controls.className = 'gf-chips';
            controls.innerHTML = `
                <button type="button" class="gf-btn-xs gf-btn-primary gf-map-sample">+ Create Sample Dungeon</button>
                ${site ? '<button type="button" class="gf-btn-xs gf-map-evolve"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i> Run Evolution Tick</button>' : ''}
            `;
            controls.querySelector('.gf-map-sample').addEventListener('click', () => {
                runtime.store.recordUserEdit('maps', { delta: { upsertSite: createSampleDungeonSite() }, summary: 'Created sample dungeon' });
            });
            controls.querySelector('.gf-map-evolve')?.addEventListener('click', () => {
                runtime.mapArchitect.evolveActiveSite({ force: true }).catch(() => {});
            });
            container.appendChild(controls);

            if (site) {
                container.appendChild(renderSpatialMap({
                    site,
                    onMoveParty: (areaId) => {
                        runtime.store.recordUserEdit('maps', {
                            delta: { transactions: [{ type: 'MOVE_PARTY', areaId }] },
                            summary: `Moved party to ${areaId}`,
                        });
                    },
                    onRevealAsset: (assetId) => {
                        runtime.store.recordUserEdit('maps', {
                            delta: { transactions: [{ type: 'SET_ASSET', assetId, playerKnowledge: 'KNOWN' }] },
                            summary: `Revealed asset ${assetId}`,
                        });
                    },
                }));
            } else {
                const empty = document.createElement('div');
                empty.className = 'gf-empty';
                empty.textContent = 'No mapped site yet. Click "+ Create Sample Dungeon" or let the Narrator call CreateAreaMap.';
                container.appendChild(empty);
            }
            return container;
        }

        if (moduleId === 'sceneView') {
            const scenePrev = runtime.visuals.previewScenePrompt();
            const cache = runtime.visuals.getSceneCache();
            const world = runtime.store.getState('world') || {};
            const present = Object.values(world.cast || {}).filter(c => c.presence === 'present');
            container.innerHTML = `
                <div class="gf-card">
                    <div class="gf-card-title">Scene View <button type="button" class="gf-btn-xs gf-btn-primary gf-gen-scene"><i class="fa-solid fa-palette" aria-hidden="true"></i> Generate Scene</button></div>
                    ${cache.lastUrl ? `<img src="${esc(cache.lastUrl)}" class="gf-custom-hud-portrait" alt="Scene" />` : ''}
                    <div class="gf-muted-sm"><strong>Outfit-Aware Scene Prompt:</strong> ${esc(scenePrev.prompt)}</div>
                </div>
                <div class="gf-section-label">Present Cast Portraits (${present.length})</div>
                ${present.length ? present.map(c => {
                    const pPrev = runtime.visuals.previewPortraitPrompt(c.name);
                    return `
                        <div class="gf-card">
                            <div class="gf-card-title">${esc(c.name)} <button type="button" class="gf-btn-xs gf-gen-port" data-name="${esc(c.name)}"><i class="fa-solid fa-palette" aria-hidden="true"></i> Portrait</button></div>
                            <div class="gf-muted-sm">${esc(pPrev.prompt)}</div>
                        </div>
                    `;
                }).join('') : '<div class="gf-empty">No present cast members yet.</div>'}
            `;
            container.querySelector('.gf-gen-scene')?.addEventListener('click', () => {
                runtime.visuals.generateSceneImage();
            });
            container.querySelectorAll('.gf-gen-port').forEach(b => {
                b.addEventListener('click', () => runtime.visuals.generateNpcPortrait(b.dataset.name));
            });
            return container;
        }

        return container;
    }

    function openPopout(moduleId) {
        if (popouts.has(moduleId)) {
            popouts.get(moduleId).style.zIndex = '9600';
            return;
        }
        const pop = document.createElement('div');
        pop.id = `gf-popout-${moduleId}`;
        pop.className = 'gf-popout';
        const geom = loadUiGeometry(`popout_${moduleId}`, { left: 120 + popouts.size * 30, top: 100 + popouts.size * 24, width: 320, height: 380 });
        pop.style.left = `${geom.left}px`;
        pop.style.top = `${geom.top}px`;
        pop.style.width = `${geom.width}px`;
        pop.style.height = `${geom.height}px`;

        pop.innerHTML = `
            <div class="gf-hud-header">
                <span class="gf-hud-title">${esc(runtime.modules[moduleId]?.label || moduleId)}</span>
                <button type="button" class="gf-icon-btn gf-pop-close" title="Close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </div>
            <div class="gf-pop-content"></div>
        `;
        pop.querySelector('.gf-pop-close').addEventListener('click', () => {
            pop.remove();
            popouts.delete(moduleId);
        });
        makeDraggable(pop, pop.querySelector('.gf-hud-header'), `popout_${moduleId}`);
        document.body.appendChild(pop);
        popouts.set(moduleId, pop);
        renderPopouts();
    }

    function renderPopouts() {
        for (const [mid, pop] of popouts.entries()) {
            const body = pop.querySelector('.gf-pop-content');
            if (body) {
                body.innerHTML = '';
                body.appendChild(renderModuleContent(mid));
            }
        }
    }

    function renderStatusLine() {
        const el = hudEl?.querySelector('.gf-clerk-status');
        if (!el) return;
        const st = clerkStatus;
        el.className = `gf-clerk-status gf-status-${st.state || 'idle'}`;
        el.innerHTML = `
            <span class="gf-clerk-text" title="${st.state === 'error' ? esc(st.message) : ''}"><span class="gf-clerk-dot" aria-hidden="true"></span>${st.state === 'running' ? 'Clerk running…' : st.state === 'holding_send' ? 'Holding send…' : st.state === 'error' ? `<i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> ${esc(st.message)}` : 'Clerk idle'}</span>
            ${st.state === 'running' || st.state === 'holding_send' ? '<button type="button" class="gf-btn-xs gf-clerk-stop">Stop</button>' : '<button type="button" class="gf-icon-btn gf-clerk-reread" title="Re-read latest reply" aria-label="Re-read latest reply"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i></button>'}
        `;
        el.querySelector('.gf-clerk-stop')?.addEventListener('click', () => runtime.clerk.stopAll('Stopped by user'));
        el.querySelector('.gf-clerk-reread')?.addEventListener('click', () => {
            const chat = getContext()?.chat || [];
            for (let i = chat.length - 1; i >= 0; i--) {
                if (chat[i] && !chat[i].is_user) {
                    runtime.clerk.enqueueClerkTurn({ msgIndex: i, reason: 'manual' });
                    break;
                }
            }
        });
    }

    /**
     * Shows/hides the HUD. When settings keep it hidden (GameFramework turned off, or "Show Floating
     * HUD" unchecked), say so instead of silently doing nothing.
     */
    function toggleHudVisible() {
        const cfg = runtime.getConfig();
        const blockedBy = !cfg.enabled
            ? 'GameFramework is turned off (the Active switch in Settings).'
            : cfg.ui?.showHud === false
                ? '"Show Floating HUD" is off in Settings → Appearance & Themes.'
                : '';
        if (blockedBy) {
            hudVisible = true;
            render();
            const toastr = window.toastr;
            if (toastr?.info) {
                toastr.info(`${blockedBy} Click here to open Settings.`, 'GameFramework HUD is hidden', {
                    onclick: () => onOpenSettings?.(),
                    timeOut: 6000,
                });
            }
            return;
        }
        hudVisible = !hudVisible;
        render();
    }

    function mount() {
        if (!launcherEl) {
            launcherEl = document.createElement('div');
            launcherEl.id = 'gf-launcher-btn';
            launcherEl.className = 'gf-launcher';
            launcherEl.innerHTML = `
                <button type="button" class="gf-launcher-main" title="Toggle GameFramework HUD" aria-label="Toggle GameFramework HUD"><i class="fa-solid fa-dice-d20" aria-hidden="true"></i></button>
                <button type="button" class="gf-launcher-comp" title="Adventure Companion (OOC)"><i class="fa-solid fa-comments" aria-hidden="true"></i></button>
                <button type="button" class="gf-launcher-gear" title="Open GameFramework Settings"><i class="fa-solid fa-gear" aria-hidden="true"></i></button>
            `;
            launcherEl.querySelector('.gf-launcher-main').addEventListener('click', () => toggleHudVisible());
            launcherEl.querySelector('.gf-launcher-comp').addEventListener('click', () => onToggleCompanion?.());
            launcherEl.querySelector('.gf-launcher-gear').addEventListener('click', () => onOpenSettings?.());
            document.body.appendChild(launcherEl);
            mountHostEntryPoints();
            onMobileLayoutChange(() => render());
        }

        if (!hudEl) {
            hudEl = document.createElement('div');
            hudEl.id = 'gf-hud';
            hudEl.className = 'gf-hud';
            const geom = loadUiGeometry('hud_main', { left: null, top: 72, width: 340, height: 520 });
            if (geom.left !== null) hudEl.style.left = `${geom.left}px`;
            else hudEl.style.right = '18px';
            hudEl.style.top = `${geom.top ?? 72}px`;
            hudEl.style.width = `${geom.width ?? 340}px`;
            hudEl.style.height = `${geom.height ?? 520}px`;

            hudEl.dataset.snap = sheetSnap;
            hudEl.innerHTML = `
                <div class="gf-sheet-handle" title="Drag to resize · tap to cycle size" aria-hidden="true"></div>
                <div class="gf-hud-header">
                    <div class="gf-hud-title-wrap">
                        <span class="gf-hud-title">GameFramework</span>
                        <span class="gf-bp-pill"></span>
                    </div>
                    <div class="gf-hud-actions">
                        <button type="button" class="gf-icon-btn gf-hud-dock gf-desktop-only" title="Cycle Float / Dock Left / Dock Right"><i class="fa-solid fa-table-columns" aria-hidden="true"></i></button>
                        <button type="button" class="gf-icon-btn gf-hud-popout gf-desktop-only" title="Detach current tab">⧉</button>
                        <button type="button" class="gf-icon-btn gf-hud-comp gf-mobile-only" title="Adventure Companion (OOC)"><i class="fa-solid fa-comments" aria-hidden="true"></i></button>
                        <button type="button" class="gf-icon-btn gf-hud-settings" title="Settings"><i class="fa-solid fa-gear" aria-hidden="true"></i></button>
                        <button type="button" class="gf-icon-btn gf-hud-close" title="Hide HUD"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                    </div>
                </div>
                <div class="gf-clerk-status"></div>
                <div class="gf-hud-tabs"></div>
                <div class="gf-hud-content"></div>
            `;

            makeDraggable(hudEl, hudEl.querySelector('.gf-hud-header'), 'hud_main');
            attachSheetGestures(hudEl, [hudEl.querySelector('.gf-sheet-handle'), hudEl.querySelector('.gf-hud-header')], {
                getSnap: () => sheetSnap,
                setSnap: (snap) => {
                    sheetSnap = snap;
                    hudEl.dataset.snap = snap;
                    saveUiGeometry('hud_sheet', { snap });
                },
                onDismiss: () => {
                    hudVisible = false;
                    render();
                },
            });
            hudEl.querySelector('.gf-hud-comp').addEventListener('click', () => onToggleCompanion?.());
            // A tab tap while peeking means "show me this" — expand the sheet.
            hudEl.querySelector('.gf-hud-tabs').addEventListener('click', (e) => {
                if (isMobileLayout() && sheetSnap === 'peek' && e.target.closest('.gf-tab-btn')) {
                    sheetSnap = 'half';
                    hudEl.dataset.snap = 'half';
                    saveUiGeometry('hud_sheet', { snap: 'half' });
                }
            });

            hudEl.querySelector('.gf-hud-dock').addEventListener('click', () => {
                const modes = ['float', 'dock-right', 'dock-left'];
                const cur = hudEl.dataset.mode || 'float';
                const next = modes[(modes.indexOf(cur) + 1) % modes.length];
                hudEl.dataset.mode = next;
                hudEl.classList.remove('gf-dock-left', 'gf-dock-right');
                if (next === 'dock-left') hudEl.classList.add('gf-dock-left');
                if (next === 'dock-right') hudEl.classList.add('gf-dock-right');
                syncLauncherPosition();
            });
            hudEl.addEventListener('mouseup', () => syncLauncherPosition());
            hudEl.querySelector('.gf-hud-popout').addEventListener('click', () => openPopout(activeTab));
            hudEl.querySelector('.gf-hud-settings').addEventListener('click', () => onOpenSettings?.());
            hudEl.querySelector('.gf-hud-close').addEventListener('click', () => {
                hudVisible = false;
                render();
            });

            document.body.appendChild(hudEl);
        }

        render();
    }

    /**
     * Entry points inside SillyTavern's own chrome: a GF icon beside the wand in the send form
     * (shown on mobile, where the floating launcher is hidden) and items in the wand menu.
     */
    function mountHostEntryPoints() {
        const toggleHud = () => toggleHudVisible();
        const activateOnKey = (el, fn) => el.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); }
        });

        const leftForm = document.getElementById('leftSendForm');
        if (leftForm && !document.getElementById('gf-sendform-btn')) {
            const btn = document.createElement('div');
            btn.id = 'gf-sendform-btn';
            btn.className = 'fa-solid fa-dice-d20 interactable';
            btn.title = 'GameFramework HUD';
            btn.tabIndex = 0;
            btn.setAttribute('role', 'button');
            btn.addEventListener('click', toggleHud);
            activateOnKey(btn, toggleHud);
            leftForm.appendChild(btn);
        }

        const menu = document.getElementById('extensionsMenu');
        if (menu && !document.getElementById('gf_wand_container')) {
            const wrap = document.createElement('div');
            wrap.id = 'gf_wand_container';
            wrap.className = 'extension_container';
            const items = [
                ['fa-dice-d20', 'GameFramework HUD', toggleHud],
                ['fa-comments', 'Adventure Companion', () => onToggleCompanion?.()],
                ['fa-gear', 'GameFramework Settings', () => onOpenSettings?.()],
            ];
            for (const [icon, label, fn] of items) {
                const item = document.createElement('div');
                item.className = 'list-group-item flex-container flexGap5 interactable';
                item.tabIndex = 0;
                item.setAttribute('role', 'listitem');
                item.innerHTML = `<div class="fa-fw fa-solid ${icon} extensionsMenuExtensionButton"></div><span>${esc(label)}</span>`;
                item.addEventListener('click', fn);
                activateOnKey(item, fn);
                wrap.appendChild(item);
            }
            menu.appendChild(wrap);
        }
    }

    function syncLauncherPosition() {
        if (!launcherEl) return;
        if (hudVisible && hudEl && hudEl.style.display !== 'none' && hudEl.dataset.mode === 'dock-right') {
            const w = hudEl.offsetWidth || parseInt(hudEl.style.width, 10) || 340;
            launcherEl.style.right = `${w + 14}px`;
        } else {
            launcherEl.style.right = '';
        }
    }

    function render() {
        if (!hudEl) return;
        const cfg = runtime.getConfig();
        const show = hudVisible && cfg.enabled && cfg.ui?.showHud !== false;
        hudEl.style.display = show ? 'flex' : 'none';
        document.getElementById('gf-sendform-btn')?.classList.toggle('gf-active', show);
        syncLauncherPosition();
        if (!show) return;

        const bp = BLUEPRINTS[cfg.blueprintId] || BLUEPRINTS.lite_rp;
        const bpEl = hudEl.querySelector('.gf-bp-pill');
        if (bpEl) { bpEl.textContent = bp.name; bpEl.title = bp.name; }

        const tabOrder = [
            ...['world', 'scripting', 'rpgSheet', 'classSystem', 'economy', 'combat', 'defeat', 'dungeonMaps', 'bonds', 'factions', 'lorebookAgent', 'notebook', 'planning', 'npcs', 'customTrackers', 'chatter']
                .filter(id => cfg.modules?.[id] || (id === 'combat' && isNarratedCombatOn(cfg))),
            'sceneView',
        ];
        // Narrative player card while the RPG Sheet is off (right after World).
        if (isAutoPlayerCardOn(cfg)) tabOrder.splice(tabOrder[0] === 'world' ? 1 : 0, 0, 'playerCard');
        if (!tabOrder.includes(activeTab)) activeTab = tabOrder[0] || 'world';

        const tabsEl = hudEl.querySelector('.gf-hud-tabs');
        tabsEl.innerHTML = '';
        const labels = {
            world: 'World', playerCard: 'Card', scripting: 'Scripts', rpgSheet: 'RPG', classSystem: 'Class', economy: 'Inv', combat: 'Combat', defeat: 'Defeat',
            dungeonMaps: 'Maps', bonds: 'Bonds', factions: 'Factions', lorebookAgent: 'Lore',
            notebook: 'Notebook', planning: 'Plans', npcs: 'NPCs', customTrackers: 'Custom', chatter: 'Chatter', sceneView: 'Scene',
        };
        for (const id of tabOrder) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `gf-tab-btn ${id === activeTab ? 'active' : ''}`;
            btn.textContent = labels[id] || id;
            if (id === 'combat' && isNarratedCombatOn(cfg) && runtime.store.getState('narratedCombat')?.active) {
                btn.classList.add('gf-tab-live');
                btn.title = 'A fight is in progress';
            }
            if (id === 'defeat' && runtime.store.getState('defeat')?.active) {
                btn.classList.add('gf-tab-live');
                btn.title = 'A defeat is in force';
            }
            btn.addEventListener('click', () => {
                activeTab = id;
                render();
            });
            tabsEl.appendChild(btn);
        }

        attachScrollFade(tabsEl, { observe: true });
        revealInStrip(tabsEl, tabsEl.querySelector('.gf-tab-btn.active'));

        const contentEl = hudEl.querySelector('.gf-hud-content');
        const sameTab = lastRenderedTab === activeTab;
        const before = sameTab ? snapshotValues(contentEl) : null;
        contentEl.innerHTML = '';
        const body = renderModuleContent(activeTab);
        // Fade in only on a tab switch; state refreshes of the same tab flash just what changed.
        if (!sameTab) body.classList.add('gf-tab-enter');
        const banner = cfg.modules?.defeat && activeTab !== 'defeat'
            ? renderDefeatBanner(runtime.store.getState('defeat'), runtime.defeat, () => { activeTab = 'defeat'; render(); })
            : null;
        if (banner) contentEl.appendChild(banner);
        contentEl.appendChild(body);
        if (before) flashChangedValues(contentEl, before);
        lastRenderedTab = activeTab;
        renderStatusLine();
        syncBusyIndicator();
        renderPopouts();
        syncLauncherPosition();
    }

    function openNpcDossier(name) {
        hudVisible = true;
        activeTab = 'npcs';
        render();
        const npcs = runtime.store.getState('npcs')?.records || {};
        const key = whoIs(npcs, name, { nickname: true });
        if (!key) return;
        const rec = npcs[key];
        const modal = document.createElement('div');
        modal.className = 'gf-modal-backdrop';
        modal.innerHTML = `
            <div class="gf-modal gf-modal-sm">
                <div class="gf-modal-header">
                    <strong>${esc(rec.name)} — NPC Dossier</strong>
                    <button type="button" class="gf-icon-btn gf-close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                </div>
                <div class="gf-modal-body">
                    ${npcCardLayout(runtime.getConfig(), rec).filter(f => f.id !== 'name').map(f => {
                        if (f.storage === 'section') {
                            const sv = rec.sections?.[f.id];
                            return isEmptySectionValue(sv) ? '' : `<div class="gf-kv"><span>${esc(f.label)}</span><span>${esc(formatSectionValue(f.type, sv).replace(/; /g, ', '))}</span></div>`;
                        }
                        const v = rec[f.id];
                        const txt = Array.isArray(v) ? v.join(', ') : String(v || '—');
                        return `<div class="gf-kv"><span>${esc(f.label)}</span><span>${esc(txt)}</span></div>`;
                    }).join('')}
                </div>
            </div>
        `;
        modal.querySelector('.gf-close').addEventListener('click', () => modal.remove());
        modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
        document.body.appendChild(modal);
    }

    return { mount, render, openNpcDossier };
}
