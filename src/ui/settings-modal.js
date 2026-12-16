/**
 * Unified 8-Tab Settings Modal:
 * Top bar: Master Power, Active Blueprint, Live Token Counter, Per-Tab Scope (This Character / Global), Analyze Card & Bootstrap.
 * Tabs: Blueprints & Modules, Workers & Connections, Trackers & World, NPC Registry, Writing & Rules, CYOA, Prompt & Token X-Ray, Appearance & Themes.
 */

import { confirmProgressionSystemSwitch } from './point-allocation-modal.js';
import {
    BLUEPRINTS,
    MODULE_CATALOG,
    applyBlueprintToConfig,
} from '../core/config/blueprints.js';
import { TIME_FORMATS } from '../core/time/clock.js';
import { CYOA_SLOT_TYPES } from '../core/prompt/cyoa.js';
import { STORY_CONFIG_PRESETS, STORY_CONFIG_FIELDS, WRITING_STYLES, scanChatSlop, addCustomBannedPhrase, removeCustomBannedPhrase } from '../modules/writing-craft.js';
import { RULESET_PACKS } from '../core/rulesets/rulesets.js';
import { detectScriptCollisions, importScriptJson, exportScriptJson, setScriptEnabled } from '../core/scripting/script-schema.js';
import { openScriptStudio } from './script-studio.js';
import { openRulesetBuilder } from './ruleset-builder.js';
import { openClassCodexModal } from './class-codex.js';
import { openPromptLogModal, openWorldStateEditor, openBondsEditor, openNotebookEditor, openNpcBankEditor, openCustomTrackerEditor } from './tracker-editors.js';
import { openCharacterCreatorModal, openCartridgeModal } from './character-creator-modal.js';
import { openCharacterLibraryModal } from './character-library-modal.js';
import { listSelectableCharacterCards } from '../host/class-grounding.js';
import { listConnectionProfiles, getContext } from '../host/st.js';
import {
    updateScopedConfig,
    getTabScope,
    getTabTarget,
    setTabScope,
    clearAllUiGeometry,
} from '../host/storage.js';
import { THEMES } from './themes.js';
import { attachScrollFade, revealInStrip } from './scroll-fade.js';
import { openTabResetDialog } from './tab-reset-dialog.js';
import { cardSectionsSettingsHtml, bindCardSectionsSettings, mutateCardSectionsConfig } from './card-sections-settings.js';
import { alertDialog } from './dialogs.js';

const TABS = [
    { id: 'blueprints', label: 'Blueprints & Modules', short: 'Blueprints' },
    { id: 'workers', label: 'Workers & Connections', short: 'Workers' },
    { id: 'trackers', label: 'Trackers & World', short: 'Trackers' },
    { id: 'npcs', label: 'NPC Registry', short: 'NPCs' },
    { id: 'writing', label: 'Writing & Rules', short: 'Writing' },
    { id: 'cyoa', label: 'CYOA', short: 'CYOA' },
    { id: 'rpgCombat', label: 'RPG, Classes & Combat', short: 'RPG & Combat' },
    { id: 'scripts', label: 'Scripts & MVU', short: 'Scripts' },
    { id: 'mapsVisuals', label: 'Maps & Visuals', short: 'Maps' },
    { id: 'xray', label: 'Prompt & Token X-Ray', short: 'X-Ray' },
    { id: 'appearance', label: 'Appearance & Themes', short: 'Appearance' },
];

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function createSettingsModalController(runtime) {
    let backdropEl = null;
    let activeTab = 'blueprints';

    function mutate(tabId, fn) {
        updateScopedConfig(tabId, runtime.getCharKey(), fn);
        runtime.refreshAllUi();
        if (backdropEl) renderTabBody();
    }

    function openReset(tabs, from = 'defaults') {
        openTabResetDialog({ runtime, tabs, from, onChanged: renderTabBody });
    }

    function openBootstrapConfirmModal(preview) {
        const modal = document.createElement('div');
        modal.className = 'gf-modal-backdrop';
        modal.innerHTML = `
            <div class="gf-modal gf-modal-sm">
                <div class="gf-modal-header">
                    <strong>Analyze Card & Bootstrap — ${esc(preview.cardName)}</strong>
                    <button type="button" class="gf-icon-btn gf-close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                </div>
                <div class="gf-modal-body">
                    <div class="gf-kv"><span>Recommended Blueprint</span><strong>${esc(BLUEPRINTS[preview.recommendedBlueprint]?.name || preview.recommendedBlueprint)}</strong></div>
                    <div class="gf-muted-sm">${esc(preview.reason || '')}</div>
                    <div class="gf-kv"><span>Attached Lorebook Entries</span><span>${preview.lorebookEntries || 0}</span></div>
                    <div class="gf-kv"><span>Initial Location</span><span>${esc(preview.world?.location || '—')}</span></div>
                    <div class="gf-kv"><span>Initial Time</span><span>${esc(preview.world?.time || '—')}</span></div>
                    <div class="gf-kv"><span>Detected NPCs</span><span>${(preview.npcs || []).map(n => esc(n.name)).join(', ') || 'None'}</span></div>
                </div>
                <div class="gf-modal-footer">
                    <button type="button" class="gf-btn gf-btn-primary gf-apply">Apply Blueprint & Seed State</button>
                    <button type="button" class="gf-btn gf-close">Cancel</button>
                </div>
            </div>
        `;
        modal.querySelectorAll('.gf-close').forEach(b => b.addEventListener('click', () => modal.remove()));
        modal.querySelector('.gf-apply').addEventListener('click', () => {
            if (preview.recommendedBlueprint && BLUEPRINTS[preview.recommendedBlueprint]) {
                mutate('blueprints', (target) => {
                    Object.assign(target, applyBlueprintToConfig(target, preview.recommendedBlueprint));
                });
            }
            if (preview.world) {
                runtime.store.recordUserEdit('world', { delta: preview.world, summary: 'Card Analyzer bootstrap' });
            }
            if (Array.isArray(preview.npcs) && preview.npcs.length) {
                runtime.store.recordUserEdit('npcs', { delta: { create: preview.npcs }, summary: 'Card Analyzer NPCs' });
            }
            modal.remove();
            renderTabBody();
        });
        document.body.appendChild(modal);
    }

    function refreshHeader() {
        if (!backdropEl) return;
        const cfg = runtime.getConfig();
        const xray = runtime.computeDryRunXray();
        const tokEl = backdropEl.querySelector('#gf-live-tokens');
        if (tokEl) tokEl.textContent = `${xray.totalTokens} / ${cfg.tokenBudget} tok`;
        const powerEl = backdropEl.querySelector('#gf-master-power');
        if (powerEl) powerEl.checked = Boolean(cfg.enabled);
        const scopeEl = backdropEl.querySelector('#gf-tab-scope');
        if (scopeEl) scopeEl.value = getTabScope(activeTab);
        const label = TABS.find(t => t.id === activeTab)?.label || '';
        const resetEl = backdropEl.querySelector('#gf-tab-reset');
        if (resetEl) resetEl.title = `Restore the "${label}" settings to their defaults`;
        const copyEl = backdropEl.querySelector('#gf-tab-copy-global');
        if (copyEl) copyEl.style.display = getTabTarget(activeTab, runtime.getCharKey()) === 'character' ? '' : 'none';
        const allEl = backdropEl.querySelector('#gf-reset-all-tabs');
        if (allEl) allEl.style.display = activeTab === 'blueprints' ? '' : 'none';
    }

    function renderTabBody() {
        if (!backdropEl) return;
        refreshHeader();
        const body = backdropEl.querySelector('.gf-settings-body');
        if (!body) return;
        const cfg = runtime.getConfig();
        body.innerHTML = '';

        // ── 1. Blueprints & Modules ─────────────────────────────────────────
        if (activeTab === 'blueprints') {
            body.innerHTML = `
                <div class="gf-section-label">Starter Blueprints</div>
                <div class="gf-bp-grid">
                    ${Object.values(BLUEPRINTS).map(bp => `
                        <button type="button" class="gf-bp-card ${cfg.blueprintId === bp.id ? 'active' : ''}" data-bp="${bp.id}">
                            <strong>${esc(bp.name)}</strong>
                            <p>${esc(bp.description)}</p>
                            <span class="gf-badge">Budget: ${bp.tokenBudget} tok · Dice: ${bp.diceStrictness}</span>
                        </button>
                    `).join('')}
                </div>
                <div class="gf-section-label">Composable Modules</div>
                <div class="gf-mod-grid">
                    ${Object.values(MODULE_CATALOG).map(m => `
                        <label class="gf-toggle-row ${m.comingSoon ? 'gf-coming-soon' : ''}">
                            <input type="checkbox" data-mod="${m.id}" ${cfg.modules?.[m.id] ? 'checked' : ''} ${m.comingSoon ? 'disabled' : ''} />
                            <span>${esc(m.label)} ${m.comingSoon ? `<em class="gf-badge">Phase ${m.phase}</em>` : ''}</span>
                        </label>
                    `).join('')}
                </div>
            `;
            body.querySelectorAll('.gf-bp-card').forEach(btn => {
                btn.addEventListener('click', () => {
                    const id = btn.dataset.bp;
                    mutate('blueprints', (t) => Object.assign(t, applyBlueprintToConfig(t, id)));
                });
            });
            body.querySelectorAll('input[data-mod]').forEach(cb => {
                cb.addEventListener('change', () => {
                    mutate('blueprints', (t) => {
                        t.modules = { ...(t.modules || {}), [cb.dataset.mod]: cb.checked };
                    });
                });
            });
            return;
        }

        // ── 2. Workers & Connections ────────────────────────────────────────
        if (activeTab === 'workers') {
            const profiles = listConnectionProfiles();
            const makeOpts = (selectedId) => `<option value="">(Use Default Clerk / Active ST)</option>` + profiles.map(p =>
                `<option value="${esc(p.id)}" ${selectedId === p.id ? 'selected' : ''}>${esc(p.name)} (${esc(p.api || 'auto')})</option>`
            ).join('');
            const ov = cfg.workers?.overrides || {};
            body.innerHTML = `
                <div class="gf-form-row">
                    <label>Default Fast Clerk Connection Profile</label>
                    <select id="gf-clerk-profile" class="gf-input">${makeOpts(cfg.workers?.defaultClerkProfileId || '')}</select>
                </div>
                <div class="gf-chips" style="margin-bottom:8px;">
                    <button type="button" id="gf-test-worker" class="gf-btn-xs gf-btn-primary"><i class="fa-solid fa-plug" aria-hidden="true"></i> Test Connection</button>
                    <button type="button" id="gf-open-plog" class="gf-btn-xs"><i class="fa-solid fa-clipboard" aria-hidden="true"></i> Background Prompt Log</button>
                    <span id="gf-test-worker-out" class="gf-muted-sm"></span>
                </div>
                <div class="gf-section-label">Per-Worker Profile Overrides</div>
                <div class="gf-form-grid">
                    <div class="gf-form-row"><label>Lorebook Agent</label><select class="gf-input gf-w-ov" data-k="lorebookAgent">${makeOpts(ov.lorebookAgent || '')}</select></div>
                    <div class="gf-form-row"><label>World Progression</label><select class="gf-input gf-w-ov" data-k="worldProgression">${makeOpts(ov.worldProgression || '')}</select></div>
                    <div class="gf-form-row"><label>Combat AI / Architect</label><select class="gf-input gf-w-ov" data-k="combatAi">${makeOpts(ov.combatAi || '')}</select></div>
                    <div class="gf-form-row"><label>Compilers & Wizards</label><select class="gf-input gf-w-ov" data-k="wizards">${makeOpts(ov.wizards || '')}</select></div>
                    <div class="gf-form-row"><label>Card Importer (NPC parse, story fit, form fit)</label><select class="gf-input gf-w-ov" data-k="cardParser">${makeOpts(ov.cardParser || '')}</select></div>
                    <div class="gf-form-row"><label>Off-screen Life (what NPCs do while away)</label><select class="gf-input gf-w-ov" data-k="offscreenLife">${makeOpts(ov.offscreenLife || '')}</select></div>
                    <div class="gf-form-row"><label>Casting Director (who gets full NPC dossiers)</label><select class="gf-input gf-w-ov" data-k="castingDirector">${makeOpts(ov.castingDirector || '')}</select></div>
                </div>
                <div class="gf-form-row">
                    <label>Clerk Max Response Tokens</label>
                    <input id="gf-clerk-maxtok" type="number" class="gf-input" min="256" max="8192" value="${cfg.workers?.maxTokens || 4000}" />
                </div>
                <div class="gf-form-row">
                    <label>Send Guard Wait Timeout (ms)</label>
                    <input id="gf-clerk-timeout" type="number" class="gf-input" min="2000" max="90000" value="${cfg.workers?.sendGuardTimeoutMs || 30000}" />
                </div>
                <label class="gf-toggle-row">
                    <input id="gf-clerk-autorun" type="checkbox" ${cfg.workers?.autoRunClerk !== false ? 'checked' : ''} />
                    <span>Automatically run batched Clerk after every assistant reply</span>
                </label>
            `;
            body.querySelector('#gf-clerk-profile').addEventListener('change', (e) => mutate('workers', t => { t.workers.defaultClerkProfileId = e.target.value; }));
            body.querySelectorAll('.gf-w-ov').forEach(sel => sel.addEventListener('change', () => mutate('workers', t => {
                t.workers.overrides = { ...(t.workers.overrides || {}), [sel.dataset.k]: sel.value };
            })));
            body.querySelector('#gf-test-worker').addEventListener('click', async () => {
                const out = body.querySelector('#gf-test-worker-out');
                out.textContent = 'Testing...';
                const res = await runtime.clerk.testWorkerConnection(cfg.workers?.defaultClerkProfileId || '');
                out.textContent = res.ok ? `✓ Connected (${res.latencyMs || 0}ms)` : `✗ ${res.error || 'Failed'}`;
            });
            body.querySelector('#gf-open-plog').addEventListener('click', () => openPromptLogModal(runtime));
            body.querySelector('#gf-clerk-maxtok').addEventListener('change', (e) => mutate('workers', t => { t.workers.maxTokens = Number(e.target.value) || 4000; }));
            body.querySelector('#gf-clerk-timeout').addEventListener('change', (e) => mutate('workers', t => { t.workers.sendGuardTimeoutMs = Number(e.target.value) || 30000; }));
            body.querySelector('#gf-clerk-autorun').addEventListener('change', (e) => mutate('workers', t => { t.workers.autoRunClerk = e.target.checked; }));
            return;
        }

        // ── 3. Trackers & World ─────────────────────────────────────────────
        if (activeTab === 'trackers') {
            body.innerHTML = `
                <div class="gf-form-row">
                    <label>Clock / Calendar Format</label>
                    <select id="gf-time-fmt" class="gf-input">
                        ${TIME_FORMATS.map(f => `<option value="${f.id}" ${cfg.world?.timeFormat === f.id ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}
                    </select>
                </div>
                <div class="gf-form-row">
                    <label>Auto-evict unmentioned cast to offscreen after N turns</label>
                    <input id="gf-stale-turns" type="number" class="gf-input" min="2" max="50" value="${cfg.world?.staleAfterTurns ?? 8}" />
                </div>
                <div class="gf-section-label">Bond Axis Packs</div>
                <div class="gf-mod-grid">
                    ${['romance', 'rivalry', 'social'].map(p => `
                        <label class="gf-toggle-row">
                            <input type="checkbox" data-pack="${p}" ${(cfg.bonds?.packs || []).includes(p) ? 'checked' : ''} />
                            <span>${p[0].toUpperCase() + p.slice(1)} Pack</span>
                        </label>
                    `).join('')}
                </div>
                <div class="gf-section-label">Custom & Dynamic Plot-Spawned Trackers</div>
                <label class="gf-toggle-row">
                    <input id="gf-ct-dyn" type="checkbox" ${cfg.customTrackers?.dynamicEnabled ? 'checked' : ''} />
                    <span>Enable Dynamic Plot-Spawned Trackers (Clerk auto-spawns & retires Temporary/Permanent trackers)</span>
                </label>
                <div class="gf-form-grid">
                    <div class="gf-form-row"><label>Max Dynamic Temporary Trackers (N)</label><input id="gf-ct-maxtemp" type="number" class="gf-input" min="1" max="12" value="${cfg.customTrackers?.maxTemporary ?? 4}" /></div>
                    <div class="gf-form-row"><label>Max Dynamic Permanent Trackers (N)</label><input id="gf-ct-maxperm" type="number" class="gf-input" min="1" max="12" value="${cfg.customTrackers?.maxPermanent ?? 4}" /></div>
                </div>
                <div class="gf-toolbar">
                    <button type="button" id="gf-open-ct-builder" class="gf-btn gf-btn-primary"><i class="fa-solid fa-pen" aria-hidden="true"></i> Open Visual Tracker Builder & Templates</button>
                </div>
                <div class="gf-form-inline">
                    <input id="gf-new-ct-name" type="text" class="gf-input" placeholder="Quick text tracker name (e.g. Sanity, Gold)" />
                    <button type="button" id="gf-add-ct" class="gf-btn">Add Text Tracker</button>
                </div>
                <div class="gf-list">
                    ${(cfg.customTrackers?.schemas || []).map((s, idx) => `
                        <div class="gf-kv"><span>${esc(s.name)} (${s.kind})</span><button type="button" class="gf-btn-xs" data-del-ct="${idx}">Remove</button></div>
                    `).join('')}
                </div>
            `;
            body.querySelector('#gf-time-fmt').addEventListener('change', e => mutate('trackers', t => { t.world.timeFormat = e.target.value; }));
            body.querySelector('#gf-stale-turns').addEventListener('change', e => mutate('trackers', t => { t.world.staleAfterTurns = Number(e.target.value) || 8; }));
            body.querySelectorAll('input[data-pack]').forEach(cb => {
                cb.addEventListener('change', () => mutate('trackers', t => {
                    const set = new Set(t.bonds.packs || []);
                    if (cb.checked) set.add(cb.dataset.pack); else set.delete(cb.dataset.pack);
                    t.bonds.packs = [...set];
                }));
            });
            body.querySelector('#gf-ct-dyn')?.addEventListener('change', e => mutate('trackers', t => { t.customTrackers.dynamicEnabled = e.target.checked; }));
            body.querySelector('#gf-ct-maxtemp')?.addEventListener('change', e => mutate('trackers', t => { t.customTrackers.maxTemporary = Math.max(1, Number(e.target.value) || 4); }));
            body.querySelector('#gf-ct-maxperm')?.addEventListener('change', e => mutate('trackers', t => { t.customTrackers.maxPermanent = Math.max(1, Number(e.target.value) || 4); }));
            body.querySelector('#gf-open-ct-builder')?.addEventListener('click', () => openCustomTrackerEditor(runtime));
            body.querySelector('#gf-add-ct').addEventListener('click', () => {
                const name = body.querySelector('#gf-new-ct-name').value.trim();
                if (!name) return;
                const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
                mutate('trackers', t => {
                    t.customTrackers.schemas = [...(t.customTrackers.schemas || []), { id, name, kind: 'text', cadence: 'every' }];
                });
            });
            body.querySelectorAll('[data-del-ct]').forEach(btn => {
                btn.addEventListener('click', () => mutate('trackers', t => {
                    t.customTrackers.schemas.splice(Number(btn.dataset.delCt), 1);
                }));
            });
            return;
        }

        // ── 4. NPC Registry ─────────────────────────────────────────────────
        if (activeTab === 'npcs') {
            const npcs = Object.values(runtime.store.getState('npcs')?.records || {});
            body.innerHTML = `
                <div class="gf-form-row">
                    <label>Full NPC dossiers per turn (pinned &amp; on-screen NPCs always get one)</label>
                    <input id="gf-npc-limit" type="number" class="gf-input" min="1" max="10" value="${cfg.npcs?.injectionLimit ?? 3}" />
                </div>
                <div class="gf-form-row">
                    <label>One-line stubs for other known NPCs (0 = none)</label>
                    <input id="gf-npc-stubs" type="number" class="gf-input" min="0" max="40" value="${cfg.npcs?.maxStubs ?? 10}" />
                </div>
                <div class="gf-section-label">Casting Director (AI picks who gets the free full slots)</div>
                <label class="gf-toggle-row"><input id="gf-cast-on" type="checkbox" ${cfg.npcs?.casting?.enabled ? 'checked' : ''}> <span>Enable the casting director (uses the "Casting Director" worker profile)</span></label>
                <div class="gf-form-grid gf-field-grid">
                    <div class="gf-form-row">
                        <label for="gf-cast-every">Recast every N turns</label>
                        <input id="gf-cast-every" type="number" class="gf-input" min="0" max="50" value="${cfg.npcs?.casting?.everyTurns ?? 4}" />
                        <span class="gf-field-help">0 = never on a timer</span>
                    </div>
                </div>
                <label class="gf-toggle-row"><input id="gf-cast-scene" type="checkbox" ${cfg.npcs?.casting?.onSceneChange !== false ? 'checked' : ''}> <span>Also recast when the location or on-screen cast changes</span></label>
                <div class="gf-section-label">Off-screen Life (NPCs with "Lives off-screen" on)</div>
                <label class="gf-toggle-row"><input id="gf-life-on" type="checkbox" ${cfg.npcs?.life?.enabled ? 'checked' : ''}> <span>Advance NPCs automatically while they're away (uses the "Off-screen Life" worker profile)</span></label>
                <div class="gf-form-grid gf-field-grid gf-field-grid-3">
                    <div class="gf-form-row">
                        <label for="gf-life-turns">Every N turns</label>
                        <input id="gf-life-turns" type="number" class="gf-input" min="0" max="200" value="${cfg.npcs?.life?.everyTurns ?? 10}" />
                        <span class="gf-field-help">0 = ignore</span>
                    </div>
                    <div class="gf-form-row">
                        <label for="gf-life-hours">Or every N in-world hours</label>
                        <input id="gf-life-hours" type="number" class="gf-input" min="0" max="720" value="${cfg.npcs?.life?.everyHours ?? 12}" />
                        <span class="gf-field-help">Whichever comes first · 0 = ignore</span>
                    </div>
                    <div class="gf-form-row">
                        <label for="gf-life-batch">NPCs per tick (max)</label>
                        <input id="gf-life-batch" type="number" class="gf-input" min="1" max="12" value="${cfg.npcs?.life?.batchSize ?? 4}" />
                    </div>
                </div>
                ${cardSectionsSettingsHtml(cfg)}
                <div class="gf-section-label">Quick Add NPC (${npcs.length} registered)</div>
                <div class="gf-form-inline">
                    <input id="gf-quick-npc-name" type="text" class="gf-input" placeholder="Full Name" />
                    <input id="gf-quick-npc-role" type="text" class="gf-input" placeholder="Role / Occupation" />
                    <button type="button" id="gf-quick-npc-add" class="gf-btn">Add NPC</button>
                </div>
            `;
            bindCardSectionsSettings(body, cfg, (fn) => mutate('npcs', t => mutateCardSectionsConfig(t, fn)));
            body.querySelector('#gf-npc-limit').addEventListener('change', e => mutate('npcs', t => { t.npcs.injectionLimit = Number(e.target.value) || 3; }));
            const castCfg = (t) => { t.npcs.casting = { enabled: false, everyTurns: 4, onSceneChange: true, ...(t.npcs.casting || {}) }; return t.npcs.casting; };
            body.querySelector('#gf-npc-stubs').addEventListener('change', e => mutate('npcs', t => { t.npcs.maxStubs = Math.max(0, Number(e.target.value) || 0); }));
            body.querySelector('#gf-cast-on').addEventListener('change', e => mutate('npcs', t => { castCfg(t).enabled = e.target.checked; }));
            body.querySelector('#gf-cast-every').addEventListener('change', e => mutate('npcs', t => { castCfg(t).everyTurns = Math.max(0, Number(e.target.value) || 0); }));
            const lifeCfg = (t) => { t.npcs.life = { enabled: false, everyTurns: 10, everyHours: 12, batchSize: 4, ...(t.npcs.life || {}) }; return t.npcs.life; };
            body.querySelector('#gf-life-on').addEventListener('change', e => mutate('npcs', t => { lifeCfg(t).enabled = e.target.checked; }));
            body.querySelector('#gf-life-turns').addEventListener('change', e => mutate('npcs', t => { lifeCfg(t).everyTurns = Math.max(0, Number(e.target.value) || 0); }));
            body.querySelector('#gf-life-hours').addEventListener('change', e => mutate('npcs', t => { lifeCfg(t).everyHours = Math.max(0, Number(e.target.value) || 0); }));
            body.querySelector('#gf-life-batch').addEventListener('change', e => mutate('npcs', t => { lifeCfg(t).batchSize = Math.min(12, Math.max(1, Number(e.target.value) || 4)); }));
            body.querySelector('#gf-cast-scene').addEventListener('change', e => mutate('npcs', t => { castCfg(t).onSceneChange = e.target.checked; }));
            body.querySelector('#gf-quick-npc-add').addEventListener('click', () => {
                const name = body.querySelector('#gf-quick-npc-name').value.trim();
                const role = body.querySelector('#gf-quick-npc-role').value.trim();
                if (!name) return;
                runtime.store.recordUserEdit('npcs', { delta: { create: [{ name, role }] }, summary: `Added NPC ${name}` });
                renderTabBody();
            });
            return;
        }

        // ── 5. Writing & Rules ──────────────────────────────────────────────
        if (activeTab === 'writing') {
            const wc = cfg.writingCraft || {};
            body.innerHTML = `
                <label class="gf-toggle-row">
                    <input id="gf-wc-enable" type="checkbox" ${wc.enabled ? 'checked' : ''} />
                    <span>Enable Opt-In Writing Craft, Story Config & Anti-Slop Rules</span>
                </label>
                <div class="gf-section-label">Story Config Presets</div>
                <div class="gf-chips">
                    ${Object.entries(STORY_CONFIG_PRESETS).map(([k, p]) => `<button type="button" class="gf-btn-xs" data-sc-preset="${k}">${esc(p.label)}</button>`).join('')}
                </div>
                <div class="gf-form-grid">
                    ${STORY_CONFIG_FIELDS.map(f => `<div class="gf-form-row"><label>${esc(f.label)}</label><input class="gf-input" data-sc="${esc(f.id)}" value="${esc(wc.storyConfig?.[f.id] || '')}" placeholder="${esc(f.placeholder || '')}" /></div>`).join('')}
                </div>
                <div class="gf-form-grid">
                    <div class="gf-form-row"><label>Dialogue / Narration Ratio</label><input id="gf-wc-dn" class="gf-input" value="${esc(wc.dnRatio || '')}" placeholder="e.g. 50/50 or dialogue-heavy" /></div>
                    <div class="gf-form-row"><label>Custom Style Notes</label><input id="gf-wc-custom" class="gf-input" value="${esc(wc.customStyle || '')}" placeholder="Additional prose guidance" /></div>
                </div>
                <div class="gf-form-row">
                    <label>Writing Style</label>
                    <select id="gf-wc-style" class="gf-input">
                        ${Object.entries(WRITING_STYLES).map(([k, s]) => `<option value="${k}" ${wc.styleId === k ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}
                    </select>
                </div>
                <div class="gf-form-row">
                    <label>Anti-Slop Ban List</label>
                    <select id="gf-wc-ban" class="gf-input">
                        <option value="off" ${wc.banListMode === 'off' ? 'selected' : ''}>Off</option>
                        <option value="short" ${wc.banListMode === 'short' ? 'selected' : ''}>Short Curated List</option>
                        <option value="full" ${wc.banListMode === 'full' ? 'selected' : ''}>Full Curated List</option>
                    </select>
                </div>
                <div class="gf-mod-grid">
                    <label class="gf-toggle-row"><input type="checkbox" data-addon="strictUserAgency" ${wc.addons?.strictUserAgency ? 'checked' : ''} /><span>Strict {{user}} Agency</span></label>
                    <label class="gf-toggle-row"><input type="checkbox" data-addon="noPlotArmor" ${wc.addons?.noPlotArmor ? 'checked' : ''} /><span>No Plot Armor</span></label>
                    <label class="gf-toggle-row"><input type="checkbox" data-addon="immersiveHtml" ${wc.addons?.immersiveHtml ? 'checked' : ''} /><span>Immersive HTML Docs</span></label>
                    <label class="gf-toggle-row"><input type="checkbox" data-addon="thinkingCap" ${wc.addons?.thinkingCap ? 'checked' : ''} /><span>Thinking Cap Nudge</span></label>
                </div>
                <button type="button" id="gf-scan-slop" class="gf-btn">Scan Current Chat for Repeated Slop</button>
                <div id="gf-slop-results" class="gf-muted-sm"></div>
            `;
            body.querySelector('#gf-wc-enable').addEventListener('change', e => mutate('writing', t => { t.writingCraft.enabled = e.target.checked; }));
            body.querySelectorAll('[data-sc-preset]').forEach(btn => {
                btn.addEventListener('click', () => mutate('writing', t => {
                    t.writingCraft.storyConfig = { ...t.writingCraft.storyConfig, ...STORY_CONFIG_PRESETS[btn.dataset.scPreset].values };
                }));
            });
            body.querySelectorAll('[data-sc]').forEach(inp => {
                inp.addEventListener('change', () => mutate('writing', t => { t.writingCraft.storyConfig[inp.dataset.sc] = inp.value; }));
            });
            body.querySelector('#gf-wc-style').addEventListener('change', e => mutate('writing', t => { t.writingCraft.styleId = e.target.value; }));
            body.querySelector('#gf-wc-dn')?.addEventListener('change', e => mutate('writing', t => { t.writingCraft.dnRatio = e.target.value; }));
            body.querySelector('#gf-wc-custom')?.addEventListener('change', e => mutate('writing', t => { t.writingCraft.customStyle = e.target.value; }));
            body.querySelector('#gf-wc-ban').addEventListener('change', e => mutate('writing', t => { t.writingCraft.banListMode = e.target.value; }));
            body.querySelectorAll('[data-addon]').forEach(cb => {
                cb.addEventListener('change', () => mutate('writing', t => { t.writingCraft.addons[cb.dataset.addon] = cb.checked; }));
            });
            body.querySelector('#gf-scan-slop').addEventListener('click', () => {
                const hits = scanChatSlop(getContext()?.chat || [], 8);
                const out = body.querySelector('#gf-slop-results');
                if (!hits.length) {
                    out.textContent = 'No repeated clichés found in current chat.';
                    return;
                }
                out.innerHTML = `<div class="gf-chips" style="margin-top:4px;">${hits.map(h => `<button type="button" class="gf-btn-xs gf-ban-hit" data-phrase="${esc(h.phrase)}">+ Ban "${esc(h.phrase)}" (${h.count}×)</button>`).join('')}</div>`;
                out.querySelectorAll('.gf-ban-hit').forEach(btn => btn.addEventListener('click', () => {
                    mutate('writing', t => {
                        t.writingCraft.customBannedPhrases = addCustomBannedPhrase(t.writingCraft.customBannedPhrases || [], btn.dataset.phrase);
                    });
                }));
            });
            return;
        }

        // ── 6. CYOA ─────────────────────────────────────────────────────────
        if (activeTab === 'cyoa') {
            const slots = cfg.cyoa?.slots || [];
            body.innerHTML = `
                <div class="gf-form-row">
                    <label>Keep inline &lt;choices&gt; in prompt history for last N turns</label>
                    <input id="gf-cyoa-keep" type="number" class="gf-input" min="0" max="20" value="${cfg.cyoa?.keepLastTurns ?? 4}" />
                </div>
                <div class="gf-section-label">Choice Slots (${slots.length})</div>
                <div id="gf-cyoa-slots">
                    ${slots.map((s, i) => `
                        <div class="gf-form-inline">
                            <select class="gf-input" data-slot-type="${i}">
                                ${CYOA_SLOT_TYPES.map(t => `<option value="${t.id}" ${s.type === t.id ? 'selected' : ''}>${t.label}</option>`).join('')}
                            </select>
                            <input class="gf-input" data-slot-label="${i}" value="${esc(s.label || '')}" />
                            <button type="button" class="gf-btn-xs" data-slot-del="${i}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                        </div>
                    `).join('')}
                </div>
                <button type="button" id="gf-cyoa-add" class="gf-btn">+ Add Choice Slot</button>
            `;
            body.querySelector('#gf-cyoa-keep').addEventListener('change', e => mutate('cyoa', t => { t.cyoa.keepLastTurns = Number(e.target.value) || 4; }));
            body.querySelectorAll('[data-slot-type]').forEach(sel => sel.addEventListener('change', () => mutate('cyoa', t => { t.cyoa.slots[Number(sel.dataset.slotType)].type = sel.value; })));
            body.querySelectorAll('[data-slot-label]').forEach(inp => inp.addEventListener('change', () => mutate('cyoa', t => { t.cyoa.slots[Number(inp.dataset.slotLabel)].label = inp.value; })));
            body.querySelectorAll('[data-slot-del]').forEach(btn => btn.addEventListener('click', () => mutate('cyoa', t => { t.cyoa.slots.splice(Number(btn.dataset.slotDel), 1); })));
            body.querySelector('#gf-cyoa-add').addEventListener('click', () => mutate('cyoa', t => { t.cyoa.slots.push({ type: 'NORMAL', label: 'New Option' }); }));
            return;
        }

        // ── 7. RPG, Classes & Combat ────────────────────────────────────────
        if (activeTab === 'rpgCombat') {
            body.innerHTML = `
                <div class="gf-form-row">
                    <label>Dice Strictness Dial</label>
                    <select id="gf-dice-strict" class="gf-input">
                        <option value="off" ${cfg.diceStrictness === 'off' ? 'selected' : ''}>Off (Pure Narrative RP)</option>
                        <option value="dramatic" ${cfg.diceStrictness === 'dramatic' ? 'selected' : ''}>Dramatic Checks Only</option>
                        <option value="full" ${cfg.diceStrictness === 'full' ? 'selected' : ''}>Full Tabletop (Hybrid Tool + Queue)</option>
                    </select>
                </div>
                <div class="gf-form-row">
                    <label>Active Ruleset Pack</label>
                    <select id="gf-ruleset-sel" class="gf-input">
                        ${Object.values({ ...RULESET_PACKS, ...(cfg.rpg?.customSchemas || {}) }).map(r => `<option value="${r.id}" ${cfg.rpg?.rulesetId === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}
                    </select>
                </div>
                <div class="gf-form-row">
                    <label>Primary Combat Style</label>
                    <select id="gf-combat-style" class="gf-input">
                        <option value="tactical" ${cfg.combat?.style === 'tactical' ? 'selected' : ''}>Tactical Grid (Burst/Cone/Line AOE, LOS, Terrain)</option>
                        <option value="traditional" ${cfg.combat?.style === 'traditional' ? 'selected' : ''}>Traditional Turn-Based (JRPG / SMT)</option>
                        <option value="narration" ${cfg.combat?.style === 'narration' ? 'selected' : ''}>Narration Combat (RNG Queue)</option>
                    </select>
                </div>
                <label class="gf-toggle-row">
                    <input id="gf-lewd-enable" type="checkbox" ${cfg.combat?.lewdEnabled ? 'checked' : ''} />
                    <span>Enable Opt-In Secondary Lewd Combat Board</span>
                </label>
                <div class="gf-form-row">
                    <label>Lewd Combat Trigger Mode</label>
                    <select id="gf-lewd-trig" class="gf-input">
                        <option value="competitions" ${cfg.combat?.lewdTriggerMode === 'competitions' ? 'selected' : ''}>Competitions Only (Default)</option>
                        <option value="always" ${cfg.combat?.lewdTriggerMode === 'always' ? 'selected' : ''}>Always</option>
                    </select>
                </div>
                <div class="gf-chips">
                    <button type="button" id="gf-open-rb" class="gf-btn gf-btn-primary"><i class="fa-solid fa-gear" aria-hidden="true"></i> Customize Stat Sheet & Ruleset</button>
                    <button type="button" id="gf-open-codex-s" class="gf-btn"><i class="fa-solid fa-scroll" aria-hidden="true"></i> Open Class Codex</button>
                    <button type="button" id="gf-open-skill-codex-s" class="gf-btn"><i class="fa-solid fa-bolt" aria-hidden="true"></i> Open Skill Codex</button>
                    <button type="button" id="gf-open-cc-s" class="gf-btn"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Character Creator</button>
                    <button type="button" id="gf-open-lib-s" class="gf-btn"><i class="fa-solid fa-book" aria-hidden="true"></i> Character Library</button>
                    <button type="button" id="gf-open-cart-s" class="gf-btn"><i class="fa-solid fa-box-archive" aria-hidden="true"></i> Game Cartridges</button>
                </div>
                <div class="gf-section-label">Dynamic Class System Options</div>
                <div class="gf-mod-grid">
                    <label class="gf-toggle-row"><input id="gf-cs-cap" type="checkbox" ${cfg.classSystem?.requireCapstone ? 'checked' : ''} /><span>Require Capstone Trial (99/100 gate)</span></label>
                    <label class="gf-toggle-row"><input id="gf-cs-lewd" type="checkbox" ${cfg.classSystem?.allowLewdClasses ? 'checked' : ''} /><span>Allow Lewd Classes</span></label>
                    <label class="gf-toggle-row"><input id="gf-cs-sandbox" type="checkbox" ${cfg.classSystem?.sandboxBypass ? 'checked' : ''} /><span>Sandbox Bypass (Override Gates)</span></label>
                    <label class="gf-toggle-row"><input id="gf-cs-widget" type="checkbox" ${cfg.classSystem?.floatingWidget ? 'checked' : ''} /><span>Show Floating Class Mini-Widget</span></label>
                    <label class="gf-toggle-row"><input id="gf-cs-inline" type="checkbox" ${cfg.classSystem?.parseInlineAnnotations ? 'checked' : ''} /><span>Also Parse Inline *(Class ...)* Annotations</span></label>
                    <label class="gf-toggle-row"><input id="gf-cs-comp" type="checkbox" ${cfg.classSystem?.trackCompanions ? 'checked' : ''} /><span>Track Party Companion &amp; NPC Classes (Opt-In)</span></label>
                    <label class="gf-toggle-row"><input id="gf-cs-races" type="checkbox" ${cfg.classSystem?.racesEnabled ? 'checked' : ''} /><span>Enable Race &amp; Species Registry (Opt-In)</span></label>
                </div>
                <div id="gf-cs-race-sub" class="gf-mod-grid" style="${cfg.classSystem?.racesEnabled ? '' : 'display:none;'}margin-left:14px;border-left:2px solid rgba(255,255,255,0.12);padding-left:10px;">
                    <label class="gf-toggle-row"><input id="gf-cs-race-evo" type="checkbox" ${cfg.classSystem?.raceEvolutionsEnabled ? 'checked' : ''} /><span>Enable Racial Evolutions &amp; Lineage Ambitions</span></label>
                    <label class="gf-toggle-row"><input id="gf-cs-race-forms" type="checkbox" ${cfg.classSystem?.transformationsEnabled ? 'checked' : ''} /><span>Enable Transformations &amp; Alternate Forms</span></label>
                </div>
                <div class="gf-section-label">Compiler Grounding</div>
                <div class="gf-mod-grid">
                    <label class="gf-toggle-row" title="Class, race, form and discovery compilers see this chat's PC sheet, party and NPC Bank entries that mention the target or own it."><input id="gf-cs-records" type="checkbox" ${cfg.classSystem?.campaignRecords !== false ? 'checked' : ''} /><span>Use Campaign Records (PC, party &amp; NPC Bank)</span></label>
                    <label class="gf-toggle-row" title="Also send selected SillyTavern character cards to every class-system compiler. With none ticked, only this chat's card is used."><input id="gf-cs-cards" type="checkbox" ${cfg.classSystem?.injectCharacterCards ? 'checked' : ''} /><span>Inject Character Cards</span></label>
                </div>
                <div id="gf-cs-cards-sub" style="${cfg.classSystem?.injectCharacterCards ? '' : 'display:none;'}margin:4px 0 8px 14px;border-left:2px solid rgba(255,255,255,0.12);padding-left:10px;">
                    <div class="gf-muted-sm" style="margin-bottom:4px;">Cards to inject (none ticked = this chat's card only):</div>
                    <div class="gf-chips" style="max-height:120px;overflow:auto;">
                        ${(() => {
                            const picked = new Set(cfg.classSystem?.characterCardFilter || []);
                            const cards = listSelectableCharacterCards();
                            return cards.length
                                ? cards.map(c => `<label class="gf-chip" style="cursor:pointer;"><input type="checkbox" class="gf-cs-card-pick" value="${esc(c.key)}" ${picked.has(c.key) ? 'checked' : ''} /> ${esc(c.name)}${c.active ? ' (this chat)' : ''}</label>`).join('')
                                : '<span class="gf-muted-sm">No character cards found.</span>';
                        })()}
                    </div>
                </div>
                <div class="gf-form-row">
                    <label>Class Mastery Speed Multiplier</label>
                    <select id="gf-cs-speed" class="gf-input">
                        ${[0.5, 1, 1.5, 2].map(v => `<option value="${v}" ${(cfg.classSystem?.masterySpeed ?? 1) === v ? 'selected' : ''}>${v}x${v === 1 ? ' (Combat-Multihog Default)' : ''}</option>`).join('')}
                    </select>
                </div>
                <div class="gf-form-grid">
                    <div class="gf-form-row"><label>Lorebook Max Activations</label><input id="gf-lore-max" type="number" class="gf-input" min="2" max="30" value="${cfg.lorebook?.maxActivations ?? 12}" /></div>
                    <div class="gf-form-row"><label>World Progression Interval (hrs)</label><input id="gf-wp-hrs" type="number" class="gf-input" min="1" max="168" value="${cfg.worldProgression?.intervalHours ?? 24}" /></div>
                </div>
            `;
            body.querySelector('#gf-dice-strict').addEventListener('change', e => mutate('rpgCombat', t => { t.diceStrictness = e.target.value; }));
            body.querySelector('#gf-ruleset-sel').addEventListener('change', async e => {
                if (!(await confirmProgressionSystemSwitch(runtime, e.target.value))) {
                    e.target.value = runtime.getActiveSchema?.()?.id || e.target.value;
                    return;
                }
                mutate('rpgCombat', t => { t.rpg = { ...(t.rpg || {}), rulesetId: e.target.value }; });
            });
            body.querySelector('#gf-combat-style').addEventListener('change', e => mutate('rpgCombat', t => { t.combat = { ...(t.combat || {}), style: e.target.value }; }));
            body.querySelector('#gf-lewd-enable').addEventListener('change', e => mutate('rpgCombat', t => { t.combat = { ...(t.combat || {}), lewdEnabled: e.target.checked }; }));
            body.querySelector('#gf-lewd-trig').addEventListener('change', e => mutate('rpgCombat', t => { t.combat = { ...(t.combat || {}), lewdTriggerMode: e.target.value }; }));
            body.querySelector('#gf-lore-max').addEventListener('change', e => mutate('rpgCombat', t => { t.lorebook = { ...(t.lorebook || {}), maxActivations: Number(e.target.value) || 12 }; }));
            body.querySelector('#gf-wp-hrs').addEventListener('change', e => mutate('rpgCombat', t => { t.worldProgression = { ...(t.worldProgression || {}), intervalHours: Number(e.target.value) || 24 }; }));
            body.querySelector('#gf-open-rb').addEventListener('click', () => {
                openRulesetBuilder({
                    runtime,
                    onApply: (newSchema) => {
                        mutate('rpgCombat', t => {
                            t.rpg = { ...(t.rpg || {}), rulesetId: newSchema.id, customSchemas: { ...(t.rpg?.customSchemas || {}), [newSchema.id]: newSchema } };
                        });
                        runtime.store.recordUserEdit('rpgSheet', { delta: { applySchema: newSchema }, summary: `Applied ${newSchema.name}` });
                    },
                });
            });
            body.querySelector('#gf-open-codex-s').addEventListener('click', () => openClassCodexModal(runtime, { initialTab: 'classes' }));
            body.querySelector('#gf-open-skill-codex-s').addEventListener('click', () => openClassCodexModal(runtime, { initialTab: 'skills' }));
            body.querySelector('#gf-open-cc-s').addEventListener('click', () => openCharacterCreatorModal(runtime));
            body.querySelector('#gf-open-lib-s')?.addEventListener('click', () => openCharacterLibraryModal(runtime, { onOpenInCreator: (rec) => openCharacterCreatorModal(runtime, { initialSource: 'library', initialRecord: rec }) }));
            body.querySelector('#gf-open-cart-s').addEventListener('click', () => openCartridgeModal(runtime));
            body.querySelector('#gf-cs-cap').addEventListener('change', e => mutate('rpgCombat', t => { t.classSystem = { ...(t.classSystem || {}), requireCapstone: e.target.checked }; }));
            body.querySelector('#gf-cs-lewd').addEventListener('change', e => mutate('rpgCombat', t => { t.classSystem = { ...(t.classSystem || {}), allowLewdClasses: e.target.checked }; }));
            body.querySelector('#gf-cs-sandbox').addEventListener('change', e => mutate('rpgCombat', t => { t.classSystem = { ...(t.classSystem || {}), sandboxBypass: e.target.checked }; }));
            body.querySelector('#gf-cs-widget').addEventListener('change', e => mutate('rpgCombat', t => { t.classSystem = { ...(t.classSystem || {}), floatingWidget: e.target.checked }; }));
            body.querySelector('#gf-cs-inline').addEventListener('change', e => mutate('rpgCombat', t => { t.classSystem = { ...(t.classSystem || {}), parseInlineAnnotations: e.target.checked }; }));
            body.querySelector('#gf-cs-comp')?.addEventListener('change', e => mutate('rpgCombat', t => { t.classSystem = { ...(t.classSystem || {}), trackCompanions: e.target.checked }; }));
            body.querySelector('#gf-cs-races')?.addEventListener('change', e => {
                mutate('rpgCombat', t => { t.classSystem = { ...(t.classSystem || {}), racesEnabled: e.target.checked }; });
                const sub = body.querySelector('#gf-cs-race-sub');
                if (sub) sub.style.display = e.target.checked ? '' : 'none';
            });
            body.querySelector('#gf-cs-race-evo')?.addEventListener('change', e => mutate('rpgCombat', t => { t.classSystem = { ...(t.classSystem || {}), raceEvolutionsEnabled: e.target.checked }; }));
            body.querySelector('#gf-cs-race-forms')?.addEventListener('change', e => mutate('rpgCombat', t => { t.classSystem = { ...(t.classSystem || {}), transformationsEnabled: e.target.checked }; }));
            body.querySelector('#gf-cs-records')?.addEventListener('change', e => mutate('rpgCombat', t => { t.classSystem = { ...(t.classSystem || {}), campaignRecords: e.target.checked }; }));
            body.querySelector('#gf-cs-cards')?.addEventListener('change', e => {
                mutate('rpgCombat', t => { t.classSystem = { ...(t.classSystem || {}), injectCharacterCards: e.target.checked }; });
                const sub = body.querySelector('#gf-cs-cards-sub');
                if (sub) sub.style.display = e.target.checked ? '' : 'none';
            });
            body.querySelectorAll('.gf-cs-card-pick').forEach(cb => cb.addEventListener('change', () => {
                const keys = [...body.querySelectorAll('.gf-cs-card-pick:checked')].map(x => x.value);
                mutate('rpgCombat', t => { t.classSystem = { ...(t.classSystem || {}), characterCardFilter: keys }; });
            }));
            body.querySelector('#gf-cs-speed')?.addEventListener('change', e => mutate('rpgCombat', t => { t.classSystem = { ...(t.classSystem || {}), masterySpeed: Number(e.target.value) || 1 }; }));
            return;
        }

        // ── 8. Scripts & MVU ────────────────────────────────────────────────
        if (activeTab === 'scripts') {
            const lib = cfg.scripts?.library || [];
            const collisions = detectScriptCollisions(lib);
            body.innerHTML = `
                <div class="gf-chips">
                    <button type="button" id="gf-new-script" class="gf-btn gf-btn-primary">+ Open Script Studio</button>
                    <button type="button" id="gf-import-script-file" class="gf-btn"><i class="fa-solid fa-upload" aria-hidden="true"></i> Import .script.json (GF / Multihog)</button>
                    <button type="button" id="gf-import-mvu" class="gf-btn"><i class="fa-solid fa-gamepad" aria-hidden="true"></i> Import Active Card (MVU)</button>
                    <button type="button" id="gf-open-cart-sc" class="gf-btn"><i class="fa-solid fa-box-archive" aria-hidden="true"></i> Export / Import Hub</button>
                </div>
                ${collisions.length ? `<div class="gf-card" style="border-color:var(--gf-warn);">${collisions.map(c => `<div><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> ${esc(c)}</div>`).join('')}</div>` : ''}
                <div class="gf-section-label">Script Library (${lib.length})</div>
                ${lib.length ? lib.map((s, idx) => `
                    <div class="gf-card ${s.enabled === false ? 'gf-script-disabled' : ''}">
                        <div class="gf-card-title">
                            <span>${esc(s.icon || '⚙')} ${esc(s.name)} <span class="gf-badge">${esc(s.language)}</span>${s.enabled === false ? ' <span class="gf-badge">Disabled</span>' : ''}</span>
                            <div class="gf-chips" style="margin:0;">
                                <label class="gf-toggle-row gf-script-enable" style="margin:0;" title="Turn this script on or off without deleting it">
                                    <input type="checkbox" class="gf-toggle-script" data-idx="${idx}" ${s.enabled !== false ? 'checked' : ''} /><span>Enabled</span>
                                </label>
                                <button type="button" class="gf-btn-xs gf-edit-script" data-idx="${idx}">Edit</button>
                                <button type="button" class="gf-btn-xs gf-del-script" data-idx="${idx}">Delete</button>
                            </div>
                        </div>
                        <div class="gf-muted-sm">Scope: ${esc(s.scope)} ${s.commandPrefix ? `· Cmd: ${esc(s.commandPrefix)}` : ''} ${s.toolEnabled ? `· Tool: ${esc(s.toolName)}` : ''}</div>
                    </div>
                `).join('') : '<div class="gf-empty">No scripts yet. Click "+ Open Script Studio" to create one from a template or AI Wizard.</div>'}
                <div class="gf-form-row">
                    <label>Pyodide WASM Base URL (Python Runner)</label>
                    <input id="gf-pyodide-url" class="gf-input" value="${esc(cfg.scripts?.pyodideBaseUrl || 'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/')}" />
                </div>
                <label class="gf-toggle-row">
                    <input id="gf-mvu-coexist" type="checkbox" ${cfg.scripts?.mvuCoexistence ? 'checked' : ''} />
                    <span>MVU Coexistence Mode (yield cleanly to external Tavern Helper MVU cards)</span>
                </label>
            `;
            const saveScriptToLib = (scriptObj, replaceIdx = -1) => {
                mutate('scripts', t => {
                    t.scripts = { ...(t.scripts || {}), library: [...(t.scripts?.library || [])] };
                    if (replaceIdx >= 0) t.scripts.library[replaceIdx] = scriptObj;
                    else t.scripts.library.push(scriptObj);
                });
            };
            body.querySelector('#gf-new-script').addEventListener('click', () => {
                openScriptStudio({ runtime, onSave: (s) => saveScriptToLib(s) });
            });
            body.querySelector('#gf-import-script-file')?.addEventListener('click', () => {
                const inp = document.createElement('input');
                inp.type = 'file';
                inp.accept = '.json,.script.json,application/json';
                inp.addEventListener('change', async () => {
                    const file = inp.files?.[0];
                    if (!file) return;
                    const res = importScriptJson(await file.text());
                    if (!res.ok) { alertDialog(res.error, { title: 'Import failed' }); return; }
                    mutate('scripts', t => {
                        t.scripts = { ...(t.scripts || {}), library: [...(t.scripts?.library || []).filter(x => x.id !== res.script.id), res.script] };
                    });
                });
                inp.click();
            });
            body.querySelector('#gf-open-cart-sc')?.addEventListener('click', () => openCartridgeModal(runtime));
            body.querySelector('#gf-import-mvu').addEventListener('click', () => {
                const res = runtime.importActiveMvuCard();
                if (res.ok && res.script) saveScriptToLib(res.script);
                else alertDialog(res.error || 'Could not import active card.', { title: 'Import failed' });
            });
            body.querySelectorAll('.gf-toggle-script').forEach(cb => cb.addEventListener('change', () => {
                const idx = Number(cb.dataset.idx);
                mutate('scripts', t => {
                    t.scripts = { ...(t.scripts || {}), library: setScriptEnabled(t.scripts?.library || [], idx, cb.checked) };
                });
            }));
            body.querySelectorAll('.gf-edit-script').forEach(b => b.addEventListener('click', () => {
                const idx = Number(b.dataset.idx);
                openScriptStudio({ runtime, initialScript: lib[idx], onSave: (s) => saveScriptToLib(s, idx) });
            }));
            body.querySelectorAll('.gf-del-script').forEach(b => b.addEventListener('click', () => {
                const idx = Number(b.dataset.idx);
                mutate('scripts', t => {
                    t.scripts = { ...(t.scripts || {}), library: [...(t.scripts?.library || [])] };
                    t.scripts.library.splice(idx, 1);
                });
            }));
            body.querySelector('#gf-pyodide-url').addEventListener('change', e => mutate('scripts', t => { t.scripts = { ...(t.scripts || {}), pyodideBaseUrl: e.target.value }; }));
            body.querySelector('#gf-mvu-coexist').addEventListener('change', e => mutate('scripts', t => { t.scripts = { ...(t.scripts || {}), mvuCoexistence: e.target.checked }; }));
            return;
        }

        // ── 9. Maps & Visuals ───────────────────────────────────────────────
        if (activeTab === 'mapsVisuals') {
            body.innerHTML = `
                <div class="gf-form-row">
                    <label>Map Evolution Interval (in-world hours)</label>
                    <input id="gf-map-evo-hrs" type="number" class="gf-input" min="1" max="168" value="${cfg.maps?.evolutionIntervalHours ?? 12}" />
                </div>
                <div class="gf-form-row">
                    <label>Auto-Image Generation Trigger</label>
                    <select id="gf-vis-trig" class="gf-input">
                        <option value="manual" ${cfg.visuals?.autoTrigger === 'manual' ? 'selected' : ''}>Manual Only (Recommended)</option>
                        <option value="on_change" ${cfg.visuals?.autoTrigger === 'on_change' ? 'selected' : ''}>On Outfit / Location Change</option>
                        <option value="every_n" ${cfg.visuals?.autoTrigger === 'every_n' ? 'selected' : ''}>Every N Turns</option>
                    </select>
                </div>
                <div class="gf-form-row">
                    <label>Visual Style Prefix</label>
                    <input id="gf-vis-prefix" class="gf-input" value="${esc(cfg.visuals?.stylePrefix || 'masterpiece, detailed illustration')}" />
                </div>
                <label class="gf-toggle-row">
                    <input id="gf-vis-quiet" type="checkbox" ${cfg.visuals?.sdQuiet !== false ? 'checked' : ''} />
                    <span>Run /sd in quiet mode (do not spam chat stream)</span>
                </label>
            `;
            body.querySelector('#gf-map-evo-hrs').addEventListener('change', e => mutate('mapsVisuals', t => { t.maps = { ...(t.maps || {}), evolutionIntervalHours: Number(e.target.value) || 12 }; }));
            body.querySelector('#gf-vis-trig').addEventListener('change', e => mutate('mapsVisuals', t => { t.visuals = { ...(t.visuals || {}), autoTrigger: e.target.value }; }));
            body.querySelector('#gf-vis-prefix').addEventListener('change', e => mutate('mapsVisuals', t => { t.visuals = { ...(t.visuals || {}), stylePrefix: e.target.value }; }));
            body.querySelector('#gf-vis-quiet').addEventListener('change', e => mutate('mapsVisuals', t => { t.visuals = { ...(t.visuals || {}), sdQuiet: e.target.checked }; }));
            return;
        }

        // ── 10. Prompt & Token X-Ray ────────────────────────────────────────
        if (activeTab === 'xray') {
            const xray = runtime.computeDryRunXray();
            const pct = Math.min(100, Math.round((xray.totalTokens / Math.max(1, xray.budget)) * 100));
            body.innerHTML = `
                <div class="gf-form-row">
                    <label>Smart Context Budget Ceiling (tokens): <strong>${cfg.tokenBudget}</strong></label>
                    <input id="gf-budget-slider" type="range" min="300" max="4000" step="100" value="${cfg.tokenBudget || 1600}" />
                </div>
                <div class="gf-card">
                    <div class="gf-kv"><span>Static Zone (Cached)</span><strong>${xray.staticTokens} tok</strong></div>
                    <div class="gf-kv"><span>Dynamic Zone (Per-Turn)</span><strong>${xray.dynamicTokens} tok</strong></div>
                    <div class="gf-kv"><span>Total / Budget</span><strong>${xray.totalTokens} / ${xray.budget} tok (${pct}%)</strong></div>
                    <div class="gf-meter-track"><div class="gf-meter-fill" style="width:${pct}%"></div></div>
                </div>
                <table class="gf-xray-table">
                    <thead><tr><th>Module</th><th>Zone</th><th>Tokens</th><th>Status</th></tr></thead>
                    <tbody>
                        ${xray.breakdown.map(b => `<tr><td>${esc(b.label)}</td><td>${b.zone}</td><td>${b.tokens}</td><td>${esc(b.status)}</td></tr>`).join('')}
                    </tbody>
                </table>
                <details class="gf-details"><summary>Preview Static Zone</summary><pre class="gf-pre">${esc(xray.staticText || '(empty)')}</pre></details>
                <details class="gf-details"><summary>Preview Dynamic Zone</summary><pre class="gf-pre">${esc(xray.dynamicText || '(empty)')}</pre></details>
            `;
            body.querySelector('#gf-budget-slider').addEventListener('input', e => mutate('xray', t => { t.tokenBudget = Number(e.target.value); }));
            return;
        }

        // ── 8. Appearance & Themes ──────────────────────────────────────────
        if (activeTab === 'appearance') {
            body.innerHTML = `
                <div class="gf-form-row">
                    <label for="gf-theme-sel">Theme</label>
                    <div class="gf-theme-grid" role="radiogroup" aria-label="Theme">
                        ${Object.entries(THEMES).map(([id, t]) => {
                            const on = (cfg.ui?.theme || 'obsidian') === id;
                            const v = t.vars;
                            return `<button type="button" class="gf-theme-card ${on ? 'active' : ''}" data-theme="${id}" role="radio" aria-checked="${on}"
                                style="--sw-bg:${v['--gf-bg']};--sw-surface:${v['--gf-surface']};--sw-border:${v['--gf-border']};--sw-text:${v['--gf-text']};--sw-muted:${v['--gf-muted']};--sw-accent:${v['--gf-accent']};--sw-good:${v['--gf-good']};--sw-warn:${v['--gf-warn']};--sw-danger:${v['--gf-danger']};">
                                <span class="gf-theme-preview" aria-hidden="true">
                                    <span class="gf-theme-bar"></span>
                                    <span class="gf-theme-line"></span>
                                    <span class="gf-theme-line gf-theme-line-short"></span>
                                    <span class="gf-theme-dots"><i></i><i></i><i></i></span>
                                </span>
                                <span class="gf-theme-name">${esc(t.name)}</span>
                            </button>`;
                        }).join('')}
                    </div>
                    <select id="gf-theme-sel" class="gf-input gf-visually-hidden" tabindex="-1" aria-hidden="true">
                        ${Object.entries(THEMES).map(([id, t]) => `<option value="${id}" ${cfg.ui?.theme === id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
                    </select>
                </div>
                <div class="gf-form-row">
                    <label>Accent Color</label>
                    <input id="gf-accent-col" type="color" value="${cfg.ui?.accentColor || '#7c8cff'}" />
                </div>
                <label class="gf-toggle-row"><input id="gf-show-hud" type="checkbox" ${cfg.ui?.showHud !== false ? 'checked' : ''} /><span>Show Floating HUD</span></label>
                <label class="gf-toggle-row"><input id="gf-show-pbar" type="checkbox" ${cfg.ui?.showPresentBar !== false ? 'checked' : ''} /><span>Show Present Characters Bar</span></label>
                <label class="gf-toggle-row"><input id="gf-show-rpill" type="checkbox" ${cfg.ui?.showReplyPill !== false ? 'checked' : ''} /><span>Show Per-Reply State Diff/Undo Pill</span></label>
                <button type="button" id="gf-reset-geom" class="gf-btn">Reset Saved Window Positions</button>
            `;
            body.querySelector('#gf-theme-sel').addEventListener('change', e => mutate('appearance', t => { t.ui.theme = e.target.value; }));
            // Swatch cards drive the (hidden) select, so the change goes through the same handler.
            body.querySelectorAll('.gf-theme-card').forEach(card => card.addEventListener('click', () => {
                const sel = body.querySelector('#gf-theme-sel');
                if (sel.value === card.dataset.theme) return;
                sel.value = card.dataset.theme;
                sel.dispatchEvent(new Event('change'));
            }));
            body.querySelector('#gf-accent-col').addEventListener('change', e => mutate('appearance', t => { t.ui.accentColor = e.target.value; }));
            body.querySelector('#gf-show-hud').addEventListener('change', e => mutate('appearance', t => { t.ui.showHud = e.target.checked; }));
            body.querySelector('#gf-show-pbar').addEventListener('change', e => mutate('appearance', t => { t.ui.showPresentBar = e.target.checked; }));
            body.querySelector('#gf-show-rpill').addEventListener('change', e => mutate('appearance', t => { t.ui.showReplyPill = e.target.checked; }));
            body.querySelector('#gf-reset-geom').addEventListener('click', () => { clearAllUiGeometry(); runtime.refreshAllUi(); });
        }
    }

    function open() {
        if (backdropEl) {
            backdropEl.style.display = 'flex';
            renderTabBody();
            return;
        }
        backdropEl = document.createElement('div');
        backdropEl.id = 'gf-settings-modal';
        backdropEl.className = 'gf-modal-backdrop';
        backdropEl.innerHTML = `
            <div class="gf-modal">
                <div class="gf-modal-header">
                    <div class="gf-header-left">
                        <strong>GameFramework</strong>
                        <label class="gf-power-label"><input id="gf-master-power" type="checkbox" /> Active</label>
                        <span id="gf-live-tokens" class="gf-badge">0 tok</span>
                    </div>
                    <div class="gf-header-right">
                        <select id="gf-tab-scope" class="gf-select-xs" title="Per-Tab Scope">
                            <option value="global">Scope: Global</option>
                            <option value="character">Scope: This Character</option>
                        </select>
                        <button type="button" id="gf-analyze-btn" class="gf-btn-xs"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Analyze Card</button>
                        <button type="button" class="gf-icon-btn gf-close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                    </div>
                </div>
                <div class="gf-settings-shell">
                    <div class="gf-settings-nav">
                        ${TABS.map(t => `<button type="button" class="gf-nav-btn ${t.id === activeTab ? 'active' : ''}" data-tab="${t.id}" title="${esc(t.label)}"><span class="gf-nav-long">${esc(t.label)}</span><span class="gf-nav-short">${esc(t.short || t.label)}</span></button>`).join('')}
                    </div>
                    <div class="gf-settings-body"></div>
                </div>
                <div class="gf-modal-footer">
                    <button type="button" id="gf-reset-all-tabs" class="gf-btn-xs" title="Restore the settings of every tab"><i class="fa-solid fa-rotate-left" aria-hidden="true"></i> Restore All Tabs…</button>
                    <button type="button" id="gf-tab-copy-global" class="gf-btn-xs" title="Make this character's settings in this tab match Global">⧉ Copy from Global…</button>
                    <button type="button" id="gf-tab-reset" class="gf-btn-xs"><i class="fa-solid fa-rotate-left" aria-hidden="true"></i> Restore Defaults…</button>
                </div>
            </div>
        `;

        backdropEl.querySelector('.gf-close').addEventListener('click', () => { backdropEl.style.display = 'none'; });
        backdropEl.addEventListener('click', (e) => { if (e.target === backdropEl) backdropEl.style.display = 'none'; });

        backdropEl.querySelector('#gf-master-power').addEventListener('change', (e) => {
            mutate('blueprints', t => { t.enabled = e.target.checked; });
        });

        backdropEl.querySelector('#gf-tab-scope').addEventListener('change', (e) => {
            setTabScope(activeTab, e.target.value, runtime.getCharKey());
            runtime.refreshAllUi();
            renderTabBody();
        });

        const currentTab = () => TABS.filter(t => t.id === activeTab);
        backdropEl.querySelector('#gf-tab-reset').addEventListener('click', () => openReset(currentTab()));
        backdropEl.querySelector('#gf-tab-copy-global').addEventListener('click', () => openReset(currentTab(), 'global'));
        backdropEl.querySelector('#gf-reset-all-tabs').addEventListener('click', () => openReset(TABS));

        backdropEl.querySelector('#gf-analyze-btn').addEventListener('click', async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Analyzing…';
            try {
                const preview = await runtime.clerk.analyzeCardAndBootstrap();
                openBootstrapConfirmModal(preview);
            } catch (err) {
                alertDialog(err.message, { title: 'Card Analyzer' });
            } finally {
                btn.disabled = false;
                btn.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Analyze Card';
            }
        });

        backdropEl.querySelectorAll('.gf-nav-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                activeTab = btn.dataset.tab;
                backdropEl.querySelectorAll('.gf-nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === activeTab));
                revealInStrip(backdropEl.querySelector('.gf-settings-nav'), btn);
                renderTabBody();
            });
        });

        document.body.appendChild(backdropEl);
        attachScrollFade(backdropEl.querySelector('.gf-settings-nav'), { observe: true });
        renderTabBody();
    }

    return { open, refreshHeader };
}
