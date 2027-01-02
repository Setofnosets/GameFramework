/**
 * Unified 13-Tab Settings Modal:
 * Top bar: Master Power, Active Blueprint, Live Token Counter, Per-Tab Scope (This Character / Global), Analyze Card & Bootstrap.
 * Groups: Setup | AI & Automation | World & Narrative | RPG & Modules | System.
 */

import { confirmProgressionSystemSwitch } from './point-allocation-modal.js';
import {
    BLUEPRINTS,
    MODULE_CATALOG,
    applyBlueprintToConfig,
} from '../core/config/blueprints.js';
import {
    DEFAULT_LOREBOOK_CONFIG,
    mergeLorebookConfig,
    applyLorebookStrategyPreset,
} from '../core/lorebook/schema.js';
import { TIME_FORMATS } from '../core/time/clock.js';
import { CYOA_SLOT_TYPES, STARTER_CYOA_CONTEXT_SLOTS } from '../core/prompt/cyoa.js';
import { STORY_CONFIG_PRESETS, STORY_CONFIG_FIELDS, WRITING_STYLES, scanChatSlop, addCustomBannedPhrase, removeCustomBannedPhrase } from '../modules/writing-craft.js';
import { RULESET_PACKS } from '../core/rulesets/rulesets.js';
import { combatVitalsWarning } from '../core/entities/card-profiles.js';
import { detectScriptCollisions, importScriptJson, exportScriptJson, setScriptEnabled } from '../core/scripting/script-schema.js';
import { openScriptStudio } from './script-studio.js';
import { openRulesetBuilder } from './ruleset-builder.js';
import { openClassCodexModal } from './class-codex.js';
import { openPromptLogModal, openWorldStateEditor, openBondsEditor, openNotebookEditor, openNpcBankEditor, openCustomTrackerEditor } from './tracker-editors.js';
import { openCharacterCreatorModal, openCartridgeModal } from './character-creator-modal.js';
import { openCharacterLibraryModal } from './character-library-modal.js';
import { listSelectableCharacterCards } from '../host/class-grounding.js';
import { listConnectionProfiles, discoverDecisionModels, getContext } from '../host/st.js';
import {
    BUILT_IN_DECISIONS,
    BRANCH_TONE_PRESETS,
    BRANCH_CONSEQUENCE_FOCUSES,
    applyBranchTonePreset,
    applyRealStakes,
    mergeDecisionsConfig,
    normalizeCustomDecisionWatcher,
    isCyoaSlotPinned,
} from '../core/decisions/decisions.js';
import { resolveDefeatConfig } from '../modules/defeat.js';
import { resolveAllTrackers } from '../modules/custom-trackers.js';
import {
    updateScopedConfig,
    hasOlderCardSettings,
    getTabTarget,
    setTabScope,
    clearAllUiGeometry,
} from '../host/storage.js';
import { THEMES } from './themes.js';
import { attachScrollFade, revealInStrip } from './scroll-fade.js';
import { openTabResetDialog } from './tab-reset-dialog.js';
import { cardSectionsSettingsHtml, bindCardSectionsSettings, mutateCardSectionsConfig } from './card-sections-settings.js';
import { alertDialog, choiceDialog, confirmDialog } from './dialogs.js';

const TABS = [
    { id: 'blueprints', label: 'Blueprints & Modules', short: 'Blueprints', group: 'Setup' },
    { id: 'workers', label: 'Workers & Connections', short: 'Workers', group: 'AI & Automation' },
    { id: 'decisions', label: 'Decisions', short: 'Decisions', group: 'AI & Automation' },
    { id: 'trackers', label: 'Trackers & World', short: 'Trackers', group: 'World & Narrative' },
    { id: 'npcs', label: 'NPC Registry', short: 'NPCs', group: 'World & Narrative' },
    { id: 'lorebook', label: 'Lorebook', short: 'Lorebook', group: 'World & Narrative' },
    { id: 'writing', label: 'Writing & Rules', short: 'Writing', group: 'World & Narrative' },
    { id: 'cyoa', label: 'CYOA', short: 'CYOA', group: 'World & Narrative' },
    { id: 'rpgCombat', label: 'RPG, Classes & Combat', short: 'RPG & Combat', group: 'RPG & Modules' },
    { id: 'scripts', label: 'Scripts & MVU', short: 'Scripts', group: 'RPG & Modules' },
    { id: 'mapsVisuals', label: 'Maps & Visuals', short: 'Maps', group: 'RPG & Modules' },
    { id: 'xray', label: 'Prompt & Token X-Ray', short: 'X-Ray', group: 'System' },
    { id: 'appearance', label: 'Appearance & Themes', short: 'Appearance', group: 'System' },
];

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function defeatSettingsHtml(cfg) {
    const d = resolveDefeatConfig(cfg);
    const trigger = (id, label) => `<label class="gf-toggle-row"><input type="checkbox" class="gf-defeat-trig" value="${id}" ${d.triggers[id] ? 'checked' : ''} /><span>${label}</span></label>`;
    return `
        <div class="gf-card">
            <label class="gf-toggle-row" title="Same switch as 'Defeat State' in Blueprints & Modules. What losing can cost is set per chat in the HUD's Defeat tab.">
                <input id="gf-defeat-on" type="checkbox" ${cfg.modules?.defeat ? 'checked' : ''} />
                <span>Defeat State: hold the story to a loss until your character earns a way out</span>
            </label>
            <div class="gf-muted-sm">Starts by itself on:</div>
            ${trigger('hp', 'Party out of the fight (0 HP or a lost board fight)')}
            ${trigger('surrender', 'Surrender on the combat board')}
            ${trigger('story', 'A clear defeat in the story')}
            <label class="gf-toggle-row" title="Dice and combat tools must state the cost of losing before anything is resolved, so it can't be softened afterwards.">
                <input id="gf-defeat-stakes" type="checkbox" ${d.requireStakes ? 'checked' : ''} />
                <span>Ask what a loss costs before dice rolls and fights</span>
            </label>
            <div class="gf-form-grid">
                <div class="gf-form-row" title="How sure the Decision model must be that a reply shows a defeat, or a way out of one.">
                    <label>Certainty needed (%)</label>
                    <input id="gf-defeat-threshold" type="number" class="gf-input" min="50" max="99" value="${Math.round(d.threshold * 100)}" />
                </div>
                <div class="gf-form-row" title="The defeat ends by itself after this many aftermath replies. 0 keeps it until it is earned or you end it.">
                    <label>Longest aftermath (replies, 0 = no limit)</label>
                    <input id="gf-defeat-max" type="number" class="gf-input" min="0" max="99" value="${d.maxAftermathReplies}" />
                </div>
            </div>
        </div>`;
}

export function createSettingsModalController(runtime) {
    let backdropEl = null;
    let activeTab = 'blueprints';

    function mutate(tabId, fn) {
        updateScopedConfig(tabId, runtime.getCharKey(), fn);
        runtime.refreshAllUi();
        if (backdropEl) renderTabBody();
    }

    /** Real Stakes reaches past the Decisions tab, so it says what it will change first. */
    async function applyRealStakesPreset() {
        const cfg = runtime.getConfig();
        const craftOn = Boolean(cfg.modules?.writingCraft && cfg.writingCraft?.enabled);
        const ok = await confirmDialog([
            'This sets the odds, Trigger Frequency (Full, so more tool calls) and Target Branch Count (4), requires a failure branch, and turns on Defeat State and No Plot Armor.',
            'The recommended text is added after your own Proposal Guidance and House Rules.',
            ...(cfg.decisions?.enabled ? [] : ['Decisions is off. The odds and text only work once you turn it on.']),
            ...(craftOn ? [] : ['Writing Craft is off. No Plot Armor only works once you turn it on.']),
        ].join('\n\n'), { title: 'Apply Real Stakes?', confirmLabel: 'Apply' });
        if (!ok) return;
        const charKey = runtime.getCharKey();
        updateScopedConfig('blueprints', charKey, t => { t.modules = { ...(t.modules || {}), defeat: true }; });
        updateScopedConfig('writing', charKey, t => {
            t.writingCraft = { ...(t.writingCraft || {}), addons: { ...(t.writingCraft?.addons || {}), noPlotArmor: true } };
        });
        mutate('decisions', t => {
            t.decisions = mergeDecisionsConfig(t.decisions);
            t.decisions.tasks.branchResolution = applyRealStakes(t.decisions.tasks.branchResolution);
        });
    }

    function applyBlueprintAcrossScopes(blueprintId) {
        const bp = BLUEPRINTS[blueprintId];
        if (!bp) return;
        const charKey = runtime.getCharKey();
        updateScopedConfig('blueprints', charKey, (t) => {
            const next = applyBlueprintToConfig(t, blueprintId);
            t.blueprintId = next.blueprintId;
            t.modules = next.modules;
        });
        updateScopedConfig('xray', charKey, (t) => {
            t.tokenBudget = bp.tokenBudget;
        });
        updateScopedConfig('rpgCombat', charKey, (t) => {
            t.diceStrictness = bp.diceStrictness;
        });
        updateScopedConfig('writing', charKey, (t) => {
            t.writingCraft = { ...(t.writingCraft || {}), enabled: Boolean(bp.modules?.writingCraft) };
        });
        runtime.refreshAllUi();
        if (backdropEl) renderTabBody();
    }

    function switchTab(tabId) {
        if (!TABS.some(t => t.id === tabId)) return;
        activeTab = tabId;
        if (!backdropEl) return;
        backdropEl.querySelectorAll('.gf-nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === activeTab));
        const activeBtn = backdropEl.querySelector(`.gf-nav-btn[data-tab="${activeTab}"]`);
        if (activeBtn) revealInStrip(backdropEl.querySelector('.gf-settings-nav'), activeBtn);
        renderTabBody();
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
                applyBlueprintAcrossScopes(preview.recommendedBlueprint);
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
        if (scopeEl) {
            const noCard = runtime.getCharKey() === 'default';
            scopeEl.value = getTabTarget(activeTab, runtime.getCharKey());
            scopeEl.disabled = noCard;
            scopeEl.title = noCard ? 'Open a character to give it its own settings' : "Where the open card gets this tab's settings from. Other cards are not affected.";
        }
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
                    applyBlueprintAcrossScopes(btn.dataset.bp);
                });
            });
            body.querySelectorAll('input[data-mod]').forEach(cb => {
                cb.addEventListener('change', () => {
                    const modId = cb.dataset.mod;
                    const checked = cb.checked;
                    if (modId === 'writingCraft') {
                        updateScopedConfig('writing', runtime.getCharKey(), (t) => {
                            t.writingCraft = { ...(t.writingCraft || {}), enabled: checked };
                        });
                    }
                    mutate('blueprints', (t) => {
                        t.modules = { ...(t.modules || {}), [modId]: checked };
                    });
                });
            });
            return;
        }

        // ── 2. Workers & Connections (Global Infrastructure + Decisions Connection) ──
        if (activeTab === 'workers') {
            const profiles = listConnectionProfiles();
            const makeOpts = (selectedId) => `<option value="">(Use Default Clerk / Active ST)</option>` + profiles.map(p =>
                `<option value="${esc(p.id)}" ${selectedId === p.id ? 'selected' : ''}>${esc(p.name)} (${esc(p.api || 'auto')})</option>`
            ).join('');
            const ov = cfg.workers?.overrides || {};
            const dCfg = mergeDecisionsConfig(cfg.decisions);
            const telemetry = runtime.decisions?.getLastTelemetry?.() || {};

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
                    <div class="gf-form-row"><label>Compilers &amp; Wizards</label><select class="gf-input gf-w-ov" data-k="wizards">${makeOpts(ov.wizards || '')}</select></div>
                    <div class="gf-form-row"><label>Card Importer (NPC parse, story fit, form fit)</label><select class="gf-input gf-w-ov" data-k="cardParser">${makeOpts(ov.cardParser || '')}</select></div>
                    <div class="gf-form-row"><label>Portrait Reader (needs a model that can read images)</label><select class="gf-input gf-w-ov" data-k="portraitReader">${makeOpts(ov.portraitReader || '')}</select></div>
                    <div class="gf-form-row"><label>Off-screen Life (what NPCs do while away)</label><select class="gf-input gf-w-ov" data-k="offscreenLife">${makeOpts(ov.offscreenLife || '')}</select></div>
                    <div class="gf-form-row"><label>Casting Director (who gets full NPC dossiers)</label><select class="gf-input gf-w-ov" data-k="castingDirector">${makeOpts(ov.castingDirector || '')}</select></div>
                    <div class="gf-form-row"><label>Story Planner (writes story plans)</label><select class="gf-input gf-w-ov" data-k="planner">${makeOpts(ov.planner || '')}</select></div>
                    <div class="gf-form-row"><label>Spatial Map Updater</label><select class="gf-input gf-w-ov" data-k="maps">${makeOpts(ov.maps || '')}</select></div>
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

                <hr style="border:none;border-top:1px solid var(--gf-border);margin:14px 0;" />
                <div class="gf-section-label">Decisions Connection (<code>POST /api/v1/decisions</code>)</div>
                ${telemetry.lastTransport ? `<div class="gf-muted-sm" style="margin-bottom:6px;">Last call: ${esc(telemetry.lastTransport)} (${telemetry.lastLatencyMs || 0}ms)${telemetry.lastError ? ` · Last error: ${esc(telemetry.lastError)}` : ''}</div>` : ''}
                <div class="gf-form-grid">
                    <div class="gf-form-row">
                        <label>Connection Transport Mode</label>
                        <select id="gf-dec-mode" class="gf-input">
                            <option value="hybrid" ${dCfg.mode === 'hybrid' ? 'selected' : ''}>Hybrid: Direct /v1/decisions + ST Profile Fallback</option>
                            <option value="direct" ${dCfg.mode === 'direct' ? 'selected' : ''}>Direct /v1/decisions Endpoint Only</option>
                            <option value="profile" ${dCfg.mode === 'profile' ? 'selected' : ''}>ST Connection Profile Emulation Only</option>
                        </select>
                    </div>
                    <div class="gf-form-row">
                        <label>Fallback ST Connection Profile</label>
                        <select id="gf-dec-fb-profile" class="gf-input">${makeOpts(dCfg.fallbackProfileId || '')}</select>
                    </div>
                    <div class="gf-form-row">
                        <label>Decisions Endpoint URL</label>
                        <input id="gf-dec-url" class="gf-input" placeholder="https://openrouter.ai/api/v1/decisions" value="${esc(dCfg.endpointUrl || '')}" />
                    </div>
                    <div class="gf-form-row">
                        <label>Bearer API Key (optional for local SGLang/vLLM)</label>
                        <input id="gf-dec-key" type="password" class="gf-input" placeholder="sk-or-..." value="${esc(dCfg.apiKey || '')}" />
                    </div>
                    <div class="gf-form-row">
                        <label>Decisions Model Slug</label>
                        <input id="gf-dec-model" class="gf-input" list="gf-dec-model-list" placeholder="liquid/d1.2" value="${esc(dCfg.model || 'liquid/d1.2')}" />
                        <datalist id="gf-dec-model-list">
                            <option value="liquid/d1.2"></option>
                            <option value="typesafe/jev-1.14"></option>
                            <option value="cloudflare/clef-flash"></option>
                            <option value="inception/mercury-decide"></option>
                            <option value="google/gemini-decision-2"></option>
                        </datalist>
                    </div>
                    <div class="gf-form-row">
                        <label>Request Timeout (ms)</label>
                        <input id="gf-dec-timeout" type="number" class="gf-input" min="1000" max="30000" value="${dCfg.timeoutMs || 8000}" />
                    </div>
                </div>
                <div class="gf-chips" style="margin-bottom:10px;">
                    <button type="button" id="gf-dec-test" class="gf-btn-xs gf-btn-primary"><i class="fa-solid fa-bolt" aria-hidden="true"></i> Test Decisions Connection</button>
                    <button type="button" id="gf-dec-discover" class="gf-btn-xs"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i> Discover Models</button>
                    <span id="gf-dec-test-out" class="gf-muted-sm"></span>
                </div>
                <div class="gf-card" style="padding:8px 10px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <span class="gf-muted-sm">Decisions Engine: <strong>${dCfg.enabled ? 'Enabled' : 'Disabled'}</strong> · Policies, branching, and custom watchers live on the dedicated <em>Decisions</em> tab (independently scopeable per character).</span>
                    <button type="button" id="gf-jump-decisions" class="gf-btn-xs">Configure Decisions Policies &amp; Watchers →</button>
                </div>
            `;

            const mutateDecConn = (fn) => mutate('workers', t => {
                t.decisions = mergeDecisionsConfig(t.decisions);
                fn(t.decisions);
            });

            body.querySelector('#gf-clerk-profile').addEventListener('change', (e) => mutate('workers', t => { t.workers.defaultClerkProfileId = e.target.value; }));
            body.querySelectorAll('.gf-w-ov').forEach(sel => sel.addEventListener('change', () => mutate('workers', t => {
                t.workers.overrides = { ...(t.workers.overrides || {}), [sel.dataset.k]: sel.value };
            })));
            body.querySelector('#gf-test-worker').addEventListener('click', async () => {
                const out = body.querySelector('#gf-test-worker-out');
                out.textContent = 'Testing...';
                const res = await runtime.clerk.testWorkerConnection(cfg.workers?.defaultClerkProfileId || '');
                out.textContent = res.ok ? `✓ ${res.message || `Connected (${res.ms || 0}ms)`}` : `✗ ${res.message || res.error || 'Failed'}`;
            });
            body.querySelector('#gf-open-plog').addEventListener('click', () => openPromptLogModal(runtime));
            body.querySelector('#gf-clerk-maxtok').addEventListener('change', (e) => mutate('workers', t => { t.workers.maxTokens = Number(e.target.value) || 4000; }));
            body.querySelector('#gf-clerk-timeout').addEventListener('change', (e) => mutate('workers', t => { t.workers.sendGuardTimeoutMs = Number(e.target.value) || 30000; }));
            body.querySelector('#gf-clerk-autorun').addEventListener('change', (e) => mutate('workers', t => { t.workers.autoRunClerk = e.target.checked; }));

            // Decisions Connection bindings
            body.querySelector('#gf-dec-mode')?.addEventListener('change', (e) => mutateDecConn(d => { d.mode = e.target.value; }));
            body.querySelector('#gf-dec-fb-profile')?.addEventListener('change', (e) => mutateDecConn(d => { d.fallbackProfileId = e.target.value; }));
            body.querySelector('#gf-dec-url')?.addEventListener('change', (e) => mutateDecConn(d => { d.endpointUrl = e.target.value.trim(); }));
            body.querySelector('#gf-dec-key')?.addEventListener('change', (e) => mutateDecConn(d => { d.apiKey = e.target.value.trim(); }));
            body.querySelector('#gf-dec-model')?.addEventListener('change', (e) => mutateDecConn(d => { d.model = e.target.value.trim() || 'liquid/d1.2'; }));
            body.querySelector('#gf-dec-timeout')?.addEventListener('change', (e) => mutateDecConn(d => { d.timeoutMs = Number(e.target.value) || 8000; }));

            body.querySelector('#gf-dec-test')?.addEventListener('click', async () => {
                const out = body.querySelector('#gf-dec-test-out');
                out.textContent = 'Testing...';
                const res = await runtime.decisions.testDecisionsConnection(runtime.getConfig().decisions);
                out.textContent = res.ok ? `✓ ${res.message}` : `✗ ${res.message || 'Failed'}`;
            });

            body.querySelector('#gf-dec-discover')?.addEventListener('click', async () => {
                const out = body.querySelector('#gf-dec-test-out');
                const cur = mergeDecisionsConfig(runtime.getConfig().decisions);
                out.textContent = 'Discovering decision models...';
                const res = await discoverDecisionModels({ endpointUrl: cur.endpointUrl, apiKey: cur.apiKey, timeoutMs: cur.timeoutMs });
                if (!res.ok || !res.models.length) {
                    out.textContent = `✗ ${res.error || 'No models returned'}`;
                    return;
                }
                const dl = body.querySelector('#gf-dec-model-list');
                if (dl) {
                    dl.innerHTML = res.models.map(m => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
                }
                out.textContent = `✓ Found ${res.models.length} decision model(s) in dropdown list`;
            });
            body.querySelector('#gf-jump-decisions')?.addEventListener('click', () => switchTab('decisions'));
            return;
        }

        // ── 3. Decisions (Policies, Branching & Watchers — Character-Scopeable) ──
        if (activeTab === 'decisions') {
            const dCfg = mergeDecisionsConfig(cfg.decisions);
            const dt = dCfg.tasks;
            const customList = (dCfg.customList || []).map((w, i) => normalizeCustomDecisionWatcher(w, i));
            const allTrackers = resolveAllTrackers(runtime.store?.getState?.('customTrackers') || {}, cfg);
            const telemetry = runtime.decisions?.getLastTelemetry?.() || {};

            const policyThreshold = (taskId, label, extraHtml = '') => {
                const def = BUILT_IN_DECISIONS[taskId];
                const t = dt[taskId] || {};
                const hasThresh = typeof t.threshold === 'number' || taskId === 'scriptTriggers';
                const threshVal = taskId === 'scriptTriggers' ? (t.defaultThreshold ?? 0.65) : (t.threshold ?? 0.6);
                const threshKey = taskId === 'scriptTriggers' ? 'defaultThreshold' : 'threshold';
                return `
                    <div class="gf-card" style="padding:8px 10px;margin-bottom:6px;">
                        <div class="gf-card-title" style="gap:8px;flex-wrap:wrap;">
                            <label class="gf-toggle-row" style="margin:0;flex:1;">
                                <input type="checkbox" class="gf-dec-task-en" data-task="${taskId}" ${t.enabled !== false ? 'checked' : ''} />
                                <strong>${esc(label || def?.label || taskId)}</strong>
                                <span class="gf-badge">${esc(def?.phase || '')}</span>
                            </label>
                            ${hasThresh ? `
                                <label class="gf-muted-sm" style="display:flex;align-items:center;gap:4px;">
                                    Threshold
                                    <input type="number" class="gf-input gf-dec-task-prop" data-task="${taskId}" data-prop="${threshKey}" min="0.05" max="0.99" step="0.05" value="${threshVal}" style="width:70px;" />
                                </label>
                            ` : ''}
                        </div>
                        <div class="gf-muted-sm" style="margin:2px 0 6px;">${esc(def?.description || '')}</div>
                        ${extraHtml}
                        ${typeof t.instructions === 'string' ? `
                            <details class="gf-details" style="margin-top:4px;">
                                <summary class="gf-muted-sm">Edit Decision Prompt Instructions</summary>
                                <textarea class="gf-input gf-dec-task-prop" data-task="${taskId}" data-prop="instructions" rows="2" style="margin-top:4px;width:100%;">${esc(t.instructions)}</textarea>
                            </details>
                        ` : ''}
                    </div>
                `;
            };

            const activePreset = dt.branchResolution.tonePreset || 'grounded';
            const branchExtra = `
                <div class="gf-form-row" style="margin-top:6px;">
                    <label>Tone &amp; Pacing Preset</label>
                    <div class="gf-chips" style="flex-wrap:wrap;gap:4px;">
                        ${Object.values(BRANCH_TONE_PRESETS).map(p => `<button type="button" class="gf-btn-xs gf-dec-branch-preset ${activePreset === p.id ? 'gf-btn-primary' : ''}" data-branch-preset="${p.id}" title="${esc(p.description)}">${esc(p.label)}</button>`).join('')}
                    </div>
                    <div class="gf-muted-sm" style="margin-top:3px;">${esc(BRANCH_TONE_PRESETS[activePreset]?.description || 'Custom manual tuning')}</div>
                </div>
                <div class="gf-form-grid" style="margin-top:6px;">
                    <div class="gf-form-row">
                        <label>Branch Resolution Style</label>
                        <select class="gf-input gf-dec-task-prop" data-task="branchResolution" data-prop="resolutionStyle">
                            <option value="weighted_roll" ${dt.branchResolution.resolutionStyle === 'weighted_roll' ? 'selected' : ''}>Calibrated Probability Roll (Weighted RNG)</option>
                            <option value="argmax" ${dt.branchResolution.resolutionStyle === 'argmax' ? 'selected' : ''}>Strict Most-Plausible (Argmax)</option>
                        </select>
                    </div>
                    <div class="gf-form-row">
                        <label>Tool Coexistence</label>
                        <select class="gf-input gf-dec-task-prop" data-task="branchResolution" data-prop="engineCoexistence">
                            <option value="hybrid" ${dt.branchResolution.engineCoexistence === 'hybrid' ? 'selected' : ''}>Hybrid (RollTheDice + ResolveNarrativeBranch)</option>
                            <option value="decisions_only" ${dt.branchResolution.engineCoexistence === 'decisions_only' ? 'selected' : ''}>Decisions Only (ResolveNarrativeBranch)</option>
                            <option value="dice_only" ${dt.branchResolution.engineCoexistence === 'dice_only' ? 'selected' : ''}>Dice Only (RollTheDice)</option>
                        </select>
                    </div>
                    <div class="gf-form-row">
                        <label>Trigger Frequency</label>
                        <select class="gf-input gf-dec-task-prop" data-task="branchResolution" data-prop="triggerFrequency">
                            <option value="inherit" ${(dt.branchResolution.triggerFrequency || 'inherit') === 'inherit' ? 'selected' : ''}>Inherit from Dice Strictness (Decisions-Only defaults to Dramatic)</option>
                            <option value="dramatic" ${dt.branchResolution.triggerFrequency === 'dramatic' ? 'selected' : ''}>Dramatic Moments Only (even if Dice is Off)</option>
                            <option value="full" ${dt.branchResolution.triggerFrequency === 'full' ? 'selected' : ''}>Full Resolution / All Uncertain Actions (even if Dice is Off)</option>
                        </select>
                    </div>
                    <div class="gf-form-row">
                        <label>Target Branch Count (2-5)</label>
                        <input type="number" class="gf-input gf-dec-task-prop" data-task="branchResolution" data-prop="targetBranchCount" min="2" max="5" step="1" value="${dt.branchResolution.targetBranchCount ?? 3}" />
                    </div>
                </div>
                <div class="gf-form-row" style="margin-top:6px;">
                    <label>Difficulty / Drama Bias (<span id="gf-dec-bias-val">${dt.branchResolution.bias ?? 0}</span>: -2 Heroic ← 0 Neutral → +2 Gritty/Dramatic)</label>
                    <input id="gf-dec-branch-bias" type="range" min="-2" max="2" step="0.25" value="${dt.branchResolution.bias ?? 0}" />
                </div>
                <div class="gf-form-row" style="margin-top:4px;">
                    <label>Randomness / Temperature (<span id="gf-dec-temp-val">${dt.branchResolution.temperature ?? 1.0}</span>: 0.4 Deterministic ← 1.0 Calibrated → 2.0 Chaotic)</label>
                    <input id="gf-dec-branch-temp" type="range" min="0.4" max="2.0" step="0.05" value="${dt.branchResolution.temperature ?? 1.0}" />
                    ${dt.branchResolution.resolutionStyle === 'argmax' ? `<div class="gf-muted-sm">Argmax ignores Temperature — switch to Weighted RNG to use upsets</div>` : ''}
                </div>
                <div class="gf-form-row" style="margin-top:4px;">
                    <label>Fail-Forward Boost (<span id="gf-dec-ff-val">${dt.branchResolution.failForwardBoost ?? 0}</span>: boosts Mixed / Complication over dead-end Failure)</label>
                    <input id="gf-dec-branch-ff" type="range" min="0" max="1" step="0.05" value="${dt.branchResolution.failForwardBoost ?? 0}" />
                </div>
                <div class="gf-form-grid" style="margin-top:6px;">
                    <label class="gf-toggle-row" style="margin:0;"><input type="checkbox" class="gf-dec-task-bool" data-task="branchResolution" data-prop="enforceTierSpread" ${dt.branchResolution.enforceTierSpread !== false ? 'checked' : ''} /><span>Enforce Tier Spread Guardrail</span></label>
                    <label class="gf-toggle-row" style="margin:0;" title="Reject proposals that leave out a real failure"><input type="checkbox" class="gf-dec-task-bool" data-task="branchResolution" data-prop="requireFailureBranch" ${dt.branchResolution.requireFailureBranch !== false ? 'checked' : ''} /><span>Require a Failure Branch</span></label>
                    <label class="gf-toggle-row" style="margin:0;"><input id="gf-dec-branch-momentum" type="checkbox" ${dt.branchResolution.pacingMomentum ? 'checked' : ''} /><span>Pacing Momentum (Streak Balancer)</span></label>
                </div>
                <div class="gf-form-row" style="margin-top:6px;">
                    <label>Consequence Focus (Narrator Proposals)</label>
                    <div class="gf-chips" style="flex-wrap:wrap;gap:8px;">
                        ${Object.values(BRANCH_CONSEQUENCE_FOCUSES).map(f => `
                            <label class="gf-toggle-row" style="margin:0;" title="${esc(f.promptHint)}">
                                <input type="checkbox" class="gf-dec-branch-focus" value="${f.id}" ${(dt.branchResolution.consequenceFocuses || []).includes(f.id) ? 'checked' : ''} />
                                <span>${esc(f.label)}</span>
                            </label>
                        `).join('')}
                    </div>
                </div>
                <div class="gf-form-row" style="margin-top:6px;">
                    <label>Proposal Guidance (Narrator)</label>
                    <textarea class="gf-input gf-dec-task-prop" data-task="branchResolution" data-prop="proposalGuidance" rows="2" placeholder="Optional guidance for how the Narrator frames outcome branches...">${esc(dt.branchResolution.proposalGuidance || '')}</textarea>
                </div>
                <div class="gf-form-row" style="margin-top:6px;">
                    <label>House Rules / Steering Notes (Decision Engine)</label>
                    <textarea class="gf-input gf-dec-task-prop" data-task="branchResolution" data-prop="steeringNotes" rows="2" placeholder="Optional house rules or weighting notes for the Decision model...">${esc(dt.branchResolution.steeringNotes || '')}</textarea>
                </div>
            `;

            const combatDetExtra = `
                <div class="gf-form-grid" style="margin-top:4px;">
                    <div class="gf-form-row">
                        <label>Post-Turn Board Action</label>
                        <select class="gf-input gf-dec-task-prop" data-task="combatDetection" data-prop="postTurnAction">
                            <option value="auto_launch" ${dt.combatDetection.postTurnAction === 'auto_launch' ? 'selected' : ''}>Auto-Launch Combat Board</option>
                            <option value="confirm_toast" ${dt.combatDetection.postTurnAction === 'confirm_toast' ? 'selected' : ''}>Show 1-Click Confirm Toast</option>
                            <option value="off" ${dt.combatDetection.postTurnAction === 'off' ? 'selected' : ''}>Off (Post-Turn Disabled)</option>
                        </select>
                    </div>
                    <div class="gf-form-row" style="display:flex;flex-direction:column;gap:4px;justify-content:center;">
                        <label class="gf-toggle-row" style="margin:0;"><input type="checkbox" class="gf-dec-task-bool" data-task="combatDetection" data-prop="preTurnNudge" ${dt.combatDetection.preTurnNudge !== false ? 'checked' : ''} /><span>Pre-Turn Prompt Nudge</span></label>
                        <label class="gf-toggle-row" style="margin:0;"><input type="checkbox" class="gf-dec-task-bool" data-task="combatDetection" data-prop="midTurnGate" ${dt.combatDetection.midTurnGate !== false ? 'checked' : ''} /><span>Mid-Turn Tool-Call Gate</span></label>
                    </div>
                </div>
            `;

            const loreExtra = `
                <div class="gf-form-row" style="margin-top:4px;">
                    <label>Max Lorebook Candidates Scored Per Turn</label>
                    <input type="number" class="gf-input gf-dec-task-prop" data-task="lorebookActivation" data-prop="maxCandidates" min="4" max="60" value="${dt.lorebookActivation.maxCandidates ?? 24}" />
                </div>
            `;

            const loreExpExtra = `
                <details class="gf-details" style="margin-top:4px;">
                    <summary class="gf-muted-sm">Edit Expansion Prompt Instructions</summary>
                    <div class="gf-form-row" style="margin-top:6px;">
                        <label>Entity Extraction Instructions</label>
                        <textarea class="gf-input gf-dec-task-prop" data-task="lorebookExpansion" data-prop="entityInstructions" rows="2" style="width:100%;">${esc(dt.lorebookExpansion?.entityInstructions || '')}</textarea>
                    </div>
                    <div class="gf-form-row">
                        <label>Concept Extraction Instructions</label>
                        <textarea class="gf-input gf-dec-task-prop" data-task="lorebookExpansion" data-prop="conceptInstructions" rows="2" style="width:100%;">${esc(dt.lorebookExpansion?.conceptInstructions || '')}</textarea>
                    </div>
                </details>
            `;

            const castExtra = `
                <div class="gf-form-row" style="margin-top:4px;">
                    <label>Max Auto-Cast NPC Candidates Scored Per Turn</label>
                    <input type="number" class="gf-input gf-dec-task-prop" data-task="npcCasting" data-prop="maxCandidates" min="4" max="40" value="${dt.npcCasting.maxCandidates ?? 20}" />
                </div>
            `;

            body.innerHTML = `
                <label class="gf-toggle-row" style="margin-bottom:8px;">
                    <input id="gf-dec-enable" type="checkbox" ${dCfg.enabled ? 'checked' : ''} />
                    <span><strong>Enable Decisions API Engine</strong> (fast single-pass typed judgments, probabilities &amp; gating)</span>
                </label>
                <div class="gf-card" style="padding:8px 10px;margin-bottom:10px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <div class="gf-muted-sm">
                        <strong>Connection:</strong> mode <code>${esc(dCfg.mode || 'hybrid')}</code> · model <code>${esc(dCfg.model || 'liquid/d1.2')}</code>${dCfg.endpointUrl ? ` · ${esc(dCfg.endpointUrl)}` : ''}${telemetry.lastTransport ? ` · last call: ${esc(telemetry.lastTransport)} (${telemetry.lastLatencyMs || 0}ms)` : ''}${telemetry.lastError ? ` · error: ${esc(telemetry.lastError)}` : ''}
                    </div>
                    <button type="button" id="gf-jump-workers" class="gf-btn-xs">Edit Connection in Workers →</button>
                </div>

                <div class="gf-section-label">Built-In Decisions Policy Table</div>
                <div id="gf-dec-policy-list">
                    ${policyThreshold('branchResolution', BUILT_IN_DECISIONS.branchResolution.label, branchExtra)}
                    ${policyThreshold('lorebookExpansion', BUILT_IN_DECISIONS.lorebookExpansion.label, loreExpExtra)}
                    ${policyThreshold('lorebookActivation', BUILT_IN_DECISIONS.lorebookActivation.label, loreExtra)}
                    ${policyThreshold('lorebookChronicleGate', BUILT_IN_DECISIONS.lorebookChronicleGate.label)}
                    ${policyThreshold('cyoaTuning', BUILT_IN_DECISIONS.cyoaTuning.label)}
                    ${policyThreshold('combatDetection', BUILT_IN_DECISIONS.combatDetection.label, combatDetExtra)}
                    ${policyThreshold('npcCasting', BUILT_IN_DECISIONS.npcCasting.label, castExtra)}
                    ${policyThreshold('clerkGatekeeper', BUILT_IN_DECISIONS.clerkGatekeeper.label)}
                    ${policyThreshold('combatAi', BUILT_IN_DECISIONS.combatAi.label)}
                    ${policyThreshold('scriptTriggers', BUILT_IN_DECISIONS.scriptTriggers.label)}
                </div>

                <div class="gf-section-label">Custom Decisions List (${customList.length})</div>
                <div class="gf-muted-sm" style="margin-bottom:6px;">Define custom predicates or classifiers evaluated each turn to inject prompt directives, update Custom Trackers, or expose signals to Card Scripts (<code>hostState.decisions</code>).</div>
                <div id="gf-dec-custom-list">
                    ${customList.map((w, idx) => `
                        <div class="gf-card" style="padding:8px 10px;margin-bottom:6px;" data-cidx="${idx}">
                            <div class="gf-form-inline" style="margin-bottom:6px;">
                                <input type="checkbox" class="gf-dec-cw-en" data-cidx="${idx}" ${w.enabled ? 'checked' : ''} title="Enable watcher" />
                                <input class="gf-input gf-dec-cw-prop" data-cidx="${idx}" data-prop="name" placeholder="Watcher Name" value="${esc(w.name)}" style="flex:1;min-width:120px;" />
                                <select class="gf-input gf-dec-cw-prop" data-cidx="${idx}" data-prop="phase" style="width:110px;">
                                    <option value="pre_turn" ${w.phase === 'pre_turn' ? 'selected' : ''}>Pre-Turn</option>
                                    <option value="post_turn" ${w.phase === 'post_turn' ? 'selected' : ''}>Post-Turn</option>
                                </select>
                                <select class="gf-input gf-dec-cw-prop" data-cidx="${idx}" data-prop="type" style="width:90px;">
                                    <option value="noul" ${w.type === 'noul' ? 'selected' : ''}>noul</option>
                                    <option value="choice" ${w.type === 'choice' ? 'selected' : ''}>choice</option>
                                    <option value="score" ${w.type === 'score' ? 'selected' : ''}>score</option>
                                </select>
                                <input type="number" class="gf-input gf-dec-cw-prop" data-cidx="${idx}" data-prop="threshold" min="0.05" max="0.99" step="0.05" value="${w.threshold}" title="Threshold" style="width:68px;" />
                                <button type="button" class="gf-btn-xs gf-dec-cw-del" data-cidx="${idx}" title="Delete watcher"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                            </div>
                            <div class="gf-form-row" style="margin-bottom:6px;">
                                <textarea class="gf-input gf-dec-cw-prop" data-cidx="${idx}" data-prop="instructions" rows="2" placeholder="Decision question (e.g. Did the PC break their sacred oath or reveal their secret identity?)">${esc(w.instructions)}</textarea>
                            </div>
                            <div class="gf-form-grid">
                                <div class="gf-form-row">
                                    <label>When Triggered Effect</label>
                                    <select class="gf-input gf-dec-cw-prop" data-cidx="${idx}" data-prop="effectType">
                                        <option value="prompt_directive" ${w.effectType === 'prompt_directive' ? 'selected' : ''}>Inject Prompt Directive</option>
                                        <option value="tracker_update" ${w.effectType === 'tracker_update' ? 'selected' : ''}>Update Custom Tracker</option>
                                        <option value="script_only" ${w.effectType === 'script_only' ? 'selected' : ''}>Script / EventPack Signal Only (id: ${esc(w.id)})</option>
                                    </select>
                                </div>
                                ${w.effectType === 'prompt_directive' ? `
                                    <div class="gf-form-row">
                                        <label>Prompt Directive Text</label>
                                        <input class="gf-input gf-dec-cw-prop" data-cidx="${idx}" data-prop="directiveText" placeholder="Instruction injected into Dynamic Zone..." value="${esc(w.directiveText || '')}" />
                                    </div>
                                ` : w.effectType === 'tracker_update' ? `
                                    <div class="gf-form-row">
                                        <label>Target Tracker / Field / Op / Value</label>
                                        <div class="gf-form-inline">
                                            <select class="gf-input gf-dec-cw-prop" data-cidx="${idx}" data-prop="trackerId">
                                                <option value="">(Select Tracker)</option>
                                                ${allTrackers.map(tr => `<option value="${esc(tr.id)}" ${w.trackerId === tr.id ? 'selected' : ''}>${esc(tr.name)} (${esc(tr.id)})</option>`).join('')}
                                            </select>
                                            <input class="gf-input gf-dec-cw-prop" data-cidx="${idx}" data-prop="trackerField" placeholder="fieldId" value="${esc(w.trackerField || '')}" style="width:90px;" />
                                            <select class="gf-input gf-dec-cw-prop" data-cidx="${idx}" data-prop="trackerOp" style="width:72px;">
                                                <option value="set" ${w.trackerOp === 'set' ? 'selected' : ''}>Set</option>
                                                <option value="add" ${w.trackerOp === 'add' ? 'selected' : ''}>Add</option>
                                            </select>
                                            <input class="gf-input gf-dec-cw-prop" data-cidx="${idx}" data-prop="trackerValue" placeholder="value" value="${esc(w.trackerValue || '')}" style="width:80px;" />
                                        </div>
                                    </div>
                                ` : `<div class="gf-form-row"><label>Script Key</label><input class="gf-input" readonly value="hostState.decisions.${esc(w.id)}" /></div>`}
                            </div>
                        </div>
                    `).join('')}
                </div>
                <button type="button" id="gf-dec-add-custom" class="gf-btn">+ Add Decision Watcher</button>
            `;

            const mutateDec = (fn) => mutate('decisions', t => {
                t.decisions = mergeDecisionsConfig(t.decisions);
                fn(t.decisions);
            });

            body.querySelector('#gf-dec-enable')?.addEventListener('change', (e) => mutateDec(d => { d.enabled = e.target.checked; }));
            body.querySelector('#gf-jump-workers')?.addEventListener('click', () => switchTab('workers'));

            // Built-in Policy Table bindings
            body.querySelectorAll('.gf-dec-task-en').forEach(cb => cb.addEventListener('change', () => {
                if (cb.dataset.task === 'lorebookExpansion') {
                    updateScopedConfig('lorebook', runtime.getCharKey(), t => {
                        t.lorebook = { ...mergeLorebookConfig(t.lorebook), decisionsExpansionEnabled: cb.checked };
                    });
                }
                mutateDec(d => {
                    d.tasks[cb.dataset.task].enabled = cb.checked;
                });
            }));
            body.querySelectorAll('.gf-dec-task-bool').forEach(cb => cb.addEventListener('change', () => mutateDec(d => {
                d.tasks[cb.dataset.task][cb.dataset.prop] = cb.checked;
            })));
            body.querySelectorAll('.gf-dec-task-prop').forEach(el => el.addEventListener('change', () => mutateDec(d => {
                const rawVal = el.type === 'number' ? Number(el.value) : el.value;
                d.tasks[el.dataset.task][el.dataset.prop] = rawVal;
            })));
            body.querySelectorAll('.gf-dec-branch-preset').forEach(btn => btn.addEventListener('click', () => {
                if (btn.dataset.branchPreset === 'real_stakes') { applyRealStakesPreset(); return; }
                mutateDec(d => { d.tasks.branchResolution = applyBranchTonePreset(d.tasks.branchResolution, btn.dataset.branchPreset); });
            }));
            body.querySelector('#gf-dec-branch-bias')?.addEventListener('input', (e) => {
                const v = Number(e.target.value) || 0;
                const lbl = body.querySelector('#gf-dec-bias-val');
                if (lbl) lbl.textContent = String(v);
            });
            body.querySelector('#gf-dec-branch-bias')?.addEventListener('change', (e) => mutateDec(d => {
                d.tasks.branchResolution.bias = Number(e.target.value) || 0;
                d.tasks.branchResolution.tonePreset = 'custom';
            }));
            body.querySelector('#gf-dec-branch-temp')?.addEventListener('input', (e) => {
                const n = Number(e.target.value);
                const v = Number.isFinite(n) ? n : 1.0;
                const lbl = body.querySelector('#gf-dec-temp-val');
                if (lbl) lbl.textContent = String(v);
            });
            body.querySelector('#gf-dec-branch-temp')?.addEventListener('change', (e) => mutateDec(d => {
                const n = Number(e.target.value);
                d.tasks.branchResolution.temperature = Number.isFinite(n) ? n : 1.0;
                d.tasks.branchResolution.tonePreset = 'custom';
            }));
            body.querySelector('#gf-dec-branch-ff')?.addEventListener('input', (e) => {
                const v = Number(e.target.value) || 0;
                const lbl = body.querySelector('#gf-dec-ff-val');
                if (lbl) lbl.textContent = String(v);
            });
            body.querySelector('#gf-dec-branch-ff')?.addEventListener('change', (e) => mutateDec(d => {
                d.tasks.branchResolution.failForwardBoost = Number(e.target.value) || 0;
                d.tasks.branchResolution.tonePreset = 'custom';
            }));
            body.querySelector('#gf-dec-branch-momentum')?.addEventListener('change', (e) => mutateDec(d => {
                d.tasks.branchResolution.pacingMomentum = e.target.checked;
                d.tasks.branchResolution.tonePreset = 'custom';
            }));
            body.querySelectorAll('.gf-dec-branch-focus').forEach(cb => cb.addEventListener('change', () => mutateDec(d => {
                d.tasks.branchResolution.consequenceFocuses = Array.from(body.querySelectorAll('.gf-dec-branch-focus:checked')).map(el => el.value);
            })));

            // Custom Decisions List bindings
            body.querySelector('#gf-dec-add-custom')?.addEventListener('click', () => mutateDec(d => {
                const idx = (d.customList || []).length + 1;
                d.customList = [...(d.customList || []), normalizeCustomDecisionWatcher({ name: `Custom Watcher ${idx}` }, idx - 1)];
            }));
            body.querySelectorAll('.gf-dec-cw-del').forEach(btn => btn.addEventListener('click', () => mutateDec(d => {
                d.customList.splice(Number(btn.dataset.cidx), 1);
            })));
            body.querySelectorAll('.gf-dec-cw-en').forEach(cb => cb.addEventListener('change', () => mutateDec(d => {
                const i = Number(cb.dataset.cidx);
                d.customList[i] = normalizeCustomDecisionWatcher({ ...d.customList[i], enabled: cb.checked }, i);
            })));
            body.querySelectorAll('.gf-dec-cw-prop').forEach(el => el.addEventListener('change', () => mutateDec(d => {
                const i = Number(el.dataset.cidx);
                const prop = el.dataset.prop;
                const val = el.type === 'number' ? Number(el.value) : el.value;
                const next = { ...d.customList[i], [prop]: val };
                if (prop === 'name') delete next.id;
                d.customList[i] = normalizeCustomDecisionWatcher(next, i);
            })));
            return;
        }

        // ── 4. Trackers & World ─────────────────────────────────────────────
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
                <div class="gf-section-label">World Progression</div>
                ${!cfg.modules?.worldProgression ? '<div class="gf-muted-sm" style="margin-bottom:4px;color:var(--gf-warn);">The Clock-Driven World Progression module is off in Blueprints, so progression ticks will not run.</div>' : ''}
                <label class="gf-toggle-row">
                    <input id="gf-wp-autorun" type="checkbox" ${cfg.worldProgression?.autoRun !== false ? 'checked' : ''} />
                    <span>Auto-run World Progression after turns</span>
                </label>
                <div class="gf-form-row">
                    <label>World Progression Interval (in-world hours)</label>
                    <input id="gf-wp-hrs" type="number" class="gf-input" min="1" max="168" value="${cfg.worldProgression?.intervalHours ?? 24}" />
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
                ${cfg.customTrackers?.dynamicEnabled && !cfg.modules?.customTrackers ? '<div class="gf-muted-sm" style="color:var(--gf-warn);">The Custom Schema Trackers module is off in Blueprints, so no trackers will spawn. Toggle this off and on again, or turn the module on in Blueprints.</div>' : ''}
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
            body.querySelector('#gf-wp-autorun')?.addEventListener('change', e => mutate('trackers', t => { t.worldProgression = { ...(t.worldProgression || {}), autoRun: e.target.checked }; }));
            body.querySelector('#gf-wp-hrs')?.addEventListener('change', e => mutate('trackers', t => { t.worldProgression = { ...(t.worldProgression || {}), intervalHours: Math.max(1, Number(e.target.value) || 24) }; }));
            body.querySelectorAll('input[data-pack]').forEach(cb => {
                cb.addEventListener('change', () => mutate('trackers', t => {
                    const set = new Set(t.bonds.packs || []);
                    if (cb.checked) set.add(cb.dataset.pack); else set.delete(cb.dataset.pack);
                    t.bonds.packs = [...set];
                }));
            });
            body.querySelector('#gf-ct-dyn')?.addEventListener('change', e => {
                const on = e.target.checked;
                // Dynamic spawning needs the Custom Schema Trackers module, so turning it on enables the module too.
                if (on && !runtime.getConfig().modules?.customTrackers) {
                    updateScopedConfig('blueprints', runtime.getCharKey(), t => { t.modules = { ...(t.modules || {}), customTrackers: true }; });
                }
                mutate('trackers', t => { t.customTrackers = { ...(t.customTrackers || {}), dynamicEnabled: on }; });
            });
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

        // ── 5. NPC Registry ─────────────────────────────────────────────────
        if (activeTab === 'npcs') {
            const npcs = Object.values(runtime.store.getState('npcs')?.records || {});
            const dCfg = mergeDecisionsConfig(cfg.decisions);
            const decCastActive = Boolean(dCfg.enabled && dCfg.tasks?.npcCasting?.enabled);
            body.innerHTML = `
                <div class="gf-form-row">
                    <label>Full NPC dossiers per turn (pinned &amp; on-screen NPCs always get one)</label>
                    <input id="gf-npc-limit" type="number" class="gf-input" min="1" max="10" value="${cfg.npcs?.injectionLimit ?? 3}" />
                </div>
                <div class="gf-form-row">
                    <label>One-line stubs for other known NPCs (0 = none)</label>
                    <input id="gf-npc-stubs" type="number" class="gf-input" min="0" max="40" value="${cfg.npcs?.maxStubs ?? 10}" />
                </div>
                <label class="gf-toggle-row"><input id="gf-npc-colors" type="checkbox" ${cfg.npcs?.dialogueColors !== false ? 'checked' : ''}> <span>Write each saved NPC's dialogue in their own color (change the colors in the NPC Bank Editor)</span></label>
                <div class="gf-section-label">Casting Director (AI picks who gets the free full slots)</div>
                ${decCastActive ? `
                    <div class="gf-card" style="padding:8px 10px;margin-bottom:6px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;border-color:var(--gf-accent);">
                        <span class="gf-muted-sm"><i class="fa-solid fa-bolt" aria-hidden="true"></i> <strong>Instant Decisions Casting</strong> is active and overriding the periodic LLM Casting Director timer below.</span>
                        <button type="button" id="gf-npc-jump-dec" class="gf-btn-xs">Configure in Decisions →</button>
                    </div>
                ` : ''}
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
            body.querySelector('#gf-npc-jump-dec')?.addEventListener('click', () => switchTab('decisions'));
            body.querySelector('#gf-npc-limit').addEventListener('change', e => mutate('npcs', t => { t.npcs.injectionLimit = Number(e.target.value) || 3; }));
            const castCfg = (t) => { t.npcs.casting = { enabled: false, everyTurns: 4, onSceneChange: true, ...(t.npcs.casting || {}) }; return t.npcs.casting; };
            body.querySelector('#gf-npc-stubs').addEventListener('change', e => mutate('npcs', t => { t.npcs.maxStubs = Math.max(0, Number(e.target.value) || 0); }));
            body.querySelector('#gf-npc-colors').addEventListener('change', e => mutate('npcs', t => { t.npcs.dialogueColors = e.target.checked; }));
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

        // ── 6. Lorebook ─────────────────────────────────────────────────────
        if (activeTab === 'lorebook') {
            const loreCfg = mergeLorebookConfig(cfg.lorebook);
            const dCfg = mergeDecisionsConfig(cfg.decisions);
            const loreModOn = Boolean(cfg.modules?.lorebookAgent);
            const strategy = loreCfg.strategy || 'hybrid_expansion';
            const isZeroApi = strategy === 'bm25_graph';
            const wantsDecisions = strategy === 'hybrid_expansion' || strategy === 'full_stack';
            const overBudget = (loreCfg.maxLoreTokens ?? DEFAULT_LOREBOOK_CONFIG.maxLoreTokens) > (cfg.tokenBudget || 1600);
            const availBooks = runtime.listLorebooks?.() || [];
            const existingCampaignBooks = runtime.lorebook?.getExistingCampaignBookNames?.() || [];
            const managedSet = new Set(loreCfg.managedBooks || []);
            const decChronicleActive = Boolean(dCfg.enabled && dCfg.tasks?.lorebookChronicleGate?.enabled);

            body.innerHTML = `
                ${!loreModOn ? `
                    <div class="gf-card" style="padding:8px 10px;margin-bottom:10px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;border-color:var(--gf-warn);">
                        <span class="gf-muted-sm"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> The <strong>Lorebook Agent &amp; External Indexer</strong> module is currently off in Blueprints.</span>
                        <button type="button" id="gf-lore-enable-mod" class="gf-btn-xs gf-btn-primary">Enable Lorebook Agent</button>
                    </div>
                ` : ''}
                <div class="gf-section-label">Retrieval Strategy &amp; Budget</div>
                <div class="gf-form-grid">
                    <div class="gf-form-row">
                        <label>Lorebook Strategy</label>
                        <select id="gf-lore-strategy" class="gf-input">
                            ${[
                                ['hybrid_expansion', 'Lean Semantic Hybrid — A+C+E (Recommended)'],
                                ['bm25_graph', 'Local BM25 + Working Memory — A+C (Zero-API)'],
                                ['full_stack', 'Full Stack + Narrator Tools'],
                                ['legacy', 'Legacy Keyword + Agent'],
                            ].map(([v, l]) => `<option value="${v}" ${strategy === v ? 'selected' : ''}>${l}</option>`).join('')}
                        </select>
                    </div>
                    <div class="gf-form-row">
                        <label>Native ST World Info Coexistence</label>
                        <select id="gf-lore-coex" class="gf-input">
                            ${[
                                ['supplement', 'Supplement & Dedupe Native WI (Recommended)'],
                                ['gf_managed', 'GF-Managed Primary'],
                                ['independent', 'Independent'],
                            ].map(([v, l]) => `<option value="${v}" ${(loreCfg.nativeCoexistence || 'supplement') === v ? 'selected' : ''}>${l}</option>`).join('')}
                        </select>
                    </div>
                </div>
                ${wantsDecisions && !dCfg.enabled ? `
                    <div class="gf-card" style="padding:8px 10px;margin-bottom:8px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                        <span class="gf-muted-sm">This strategy uses the Decisions Engine for query expansion / reranking, which is currently disabled (falling back to local BM25 + Working Memory).</span>
                        <button type="button" id="gf-lore-jump-dec" class="gf-btn-xs">Enable Decisions →</button>
                    </div>
                ` : ''}
                <div class="gf-form-grid">
                    <div class="gf-form-row">
                        <label>Scene Anchor Placement</label>
                        <select id="gf-lore-anchor" class="gf-input">
                            <option value="static_tail" ${(loreCfg.anchorPlacement || 'static_tail') === 'static_tail' ? 'selected' : ''}>Static Zone Tail (Prompt-Cache Friendly)</option>
                            <option value="static_head" ${loreCfg.anchorPlacement === 'static_head' ? 'selected' : ''}>Static Zone Head (Maximum Cache Prefix)</option>
                            <option value="dynamic" ${loreCfg.anchorPlacement === 'dynamic' ? 'selected' : ''}>Dynamic Zone (Per-Turn Budgeted)</option>
                        </select>
                    </div>
                    <div class="gf-form-row">
                        <label>Lorebook Max Activations</label>
                        <input id="gf-lore-max" type="number" class="gf-input" min="2" max="30" value="${loreCfg.maxActivations ?? 12}" />
                    </div>
                </div>
                <div class="gf-form-row">
                    <label>Max Lore Tokens</label>
                    <input id="gf-lore-tokens" type="number" class="gf-input" min="200" max="64000" step="100" value="${loreCfg.maxLoreTokens ?? DEFAULT_LOREBOOK_CONFIG.maxLoreTokens}" />
                </div>
                ${overBudget ? `
                    <div class="gf-card" style="padding:8px 10px;margin-bottom:8px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;border-color:var(--gf-warn);">
                        <span class="gf-muted-sm"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> Max Lore Tokens (<strong>${loreCfg.maxLoreTokens}</strong>) exceeds your Smart Context Budget Ceiling (<strong>${cfg.tokenBudget || 1600}</strong> tok). Static anchors can squeeze the Dynamic Zone.</span>
                        <button type="button" id="gf-lore-jump-xray" class="gf-btn-xs">Open X-Ray Budget →</button>
                    </div>
                ` : ''}
                <label class="gf-toggle-row"><input id="gf-lore-tools" type="checkbox" ${loreCfg.narratorToolsEnabled ? 'checked' : ''} /> <span>Narrator Lookup Tools (SearchLorebook / ReadLoreEntry)</span></label>

                <div class="gf-section-label">Chronicle &amp; Campaign Books</div>
                <div class="gf-form-grid">
                    <div class="gf-form-row">
                        <label>Campaign Lorebook Prefix</label>
                        <input id="gf-lore-prefix" type="text" class="gf-input" placeholder="Auto (character name)" value="${esc(loreCfg.campaignPrefix || '')}" />
                    </div>
                    <div class="gf-form-row">
                        <label>Chronicle Pass Interval (turns)</label>
                        <input id="gf-lore-every" type="number" class="gf-input" min="1" max="20" value="${loreCfg.runEveryTurns ?? 2}" />
                        ${decChronicleActive ? '<span class="gf-field-help">Decisions Chronicle Gate is active; this interval is only used as a fallback.</span>' : ''}
                    </div>
                </div>
                <label class="gf-toggle-row"><input id="gf-lore-disabled" type="checkbox" ${loreCfg.includeDisabledInManaged !== false ? 'checked' : ''} /> <span>Include Disabled Entries in Managed/Campaign Books</span></label>
                <div class="gf-form-row">
                    <label>Campaign Lorebook Cleanup on New Chat</label>
                    <select id="gf-lore-cleanup" class="gf-input">
                        <option value="off" ${(loreCfg.cleanupOnNewChat || 'off') === 'off' ? 'selected' : ''}>Keep Campaign Lorebooks (Default)</option>
                        <option value="on_chat_delete" ${loreCfg.cleanupOnNewChat === 'on_chat_delete' ? 'selected' : ''}>Delete when current chat file is deleted (New Chat → Also delete current chat)</option>
                        <option value="on_new_chat" ${loreCfg.cleanupOnNewChat === 'on_new_chat' ? 'selected' : ''}>Delete on every New Chat (and when current chat is deleted)</option>
                    </select>
                </div>
                <div class="gf-chips" style="margin-bottom:8px;align-items:center;">
                    <button type="button" id="gf-lore-del-campaign" class="gf-btn-xs gf-btn-danger" ${existingCampaignBooks.length ? '' : 'disabled'}>Delete Existing Campaign Lorebooks Now (${existingCampaignBooks.length})</button>
                    ${existingCampaignBooks.length ? `<span class="gf-muted-sm">${existingCampaignBooks.map(esc).join(', ')}</span>` : '<span class="gf-muted-sm">No GF_* campaign lorebooks found for this prefix.</span>'}
                </div>
                <div class="gf-form-row">
                    <label>Managed Lorebooks (${managedSet.size} selected)</label>
                    <div class="gf-chips" style="max-height:110px;overflow:auto;">
                        ${availBooks.length
                            ? availBooks.map(b => `<label class="gf-chip" style="cursor:pointer;"><input type="checkbox" class="gf-lore-managed-pick" value="${esc(b)}" ${managedSet.has(b) ? 'checked' : ''} /> ${esc(b)}</label>`).join('')
                            : '<span class="gf-muted-sm">No SillyTavern lorebooks detected.</span>'}
                    </div>
                </div>

                <details class="gf-card" style="margin-top:8px;">
                    <summary class="gf-card-title" style="cursor:pointer;">Advanced Lorebook Tuning</summary>
                    <div style="margin-top:8px;">
                        <label class="gf-toggle-row"><input id="gf-lore-exp" type="checkbox" ${loreCfg.decisionsExpansionEnabled !== false ? 'checked' : ''} ${isZeroApi ? 'disabled' : ''} /> <span>Decisions O(1) Query Expansion (Proposal E)${isZeroApi ? ' <em>(off in Zero-API mode)</em>' : ''}</span></label>
                        <div class="gf-form-grid" style="align-items:center;">
                            <label class="gf-toggle-row"><input id="gf-lore-rerank" type="checkbox" ${loreCfg.ambiguityRerankEnabled !== false ? 'checked' : ''} ${isZeroApi ? 'disabled' : ''} /> <span>Pass-2 Ambiguity Rerank (Proposal E)</span></label>
                            <div class="gf-form-row"><label>Ambiguity Rerank Cap</label><input id="gf-lore-rerank-cap" type="number" class="gf-input" min="2" max="12" value="${loreCfg.ambiguityRerankCap ?? 10}" /></div>
                        </div>
                        <div class="gf-form-grid" style="align-items:center;">
                            <label class="gf-toggle-row"><input id="gf-lore-tax" type="checkbox" ${loreCfg.taxonomyEnabled ? 'checked' : ''} /> <span>Hierarchical 2-Stage Taxonomy</span></label>
                            <div class="gf-form-row"><label>Max Open Folders</label><input id="gf-lore-folders" type="number" class="gf-input" min="1" max="10" value="${loreCfg.maxFoldersOpen ?? 3}" /></div>
                        </div>
                        <div class="gf-form-row">
                            <label>Folder Routing Threshold</label>
                            <input id="gf-lore-folder-thresh" type="number" class="gf-input" min="0.1" max="0.95" step="0.05" value="${loreCfg.folderThreshold ?? 0.5}" />
                        </div>
                        <label class="gf-toggle-row"><input id="gf-lore-channels" type="checkbox" ${loreCfg.useStateChannels !== false ? 'checked' : ''} /> <span>Use State Query Channels (location, cast, quests, factions)</span></label>
                        <div class="gf-form-grid" style="align-items:center;">
                            <label class="gf-toggle-row"><input id="gf-lore-graph" type="checkbox" ${loreCfg.useCrossRefGraph !== false ? 'checked' : ''} /> <span>Use Cross-Reference Graph (1-hop)</span></label>
                            <div class="gf-form-row"><label>Graph Damping (0-1)</label><input id="gf-lore-damping" type="number" class="gf-input" min="0" max="1" step="0.05" value="${loreCfg.graphDamping ?? 0.35}" /></div>
                        </div>
                        <label class="gf-toggle-row"><input id="gf-lore-wm" type="checkbox" ${loreCfg.workingMemoryEnabled !== false ? 'checked' : ''} /> <span>Enable Working Memory &amp; Hysteresis</span></label>
                        <div class="gf-form-grid" style="margin-top:6px;">
                            <div class="gf-form-row"><label>Sticky Turns</label><input id="gf-lore-sticky" type="number" class="gf-input" min="1" max="12" value="${loreCfg.stickyTurns ?? 3}" /></div>
                            <div class="gf-form-row"><label>Max Index Stubs</label><input id="gf-lore-stubs" type="number" class="gf-input" min="0" max="30" value="${loreCfg.maxStubs ?? 10}" /></div>
                            <div class="gf-form-row"><label>Activate Threshold</label><input id="gf-lore-act-thresh" type="number" class="gf-input" min="0.1" max="0.95" step="0.05" value="${loreCfg.activateThreshold ?? 0.60}" /></div>
                            <div class="gf-form-row"><label>Retain Threshold</label><input id="gf-lore-ret-thresh" type="number" class="gf-input" min="0.05" max="0.9" step="0.05" value="${loreCfg.retainThreshold ?? 0.35}" /></div>
                        </div>
                    </div>
                </details>
            `;

            const mutateLore = (fn) => mutate('lorebook', t => {
                t.lorebook = mergeLorebookConfig(t.lorebook);
                fn(t.lorebook);
            });

            body.querySelector('#gf-lore-enable-mod')?.addEventListener('click', () => {
                mutate('blueprints', t => { t.modules = { ...(t.modules || {}), lorebookAgent: true }; });
            });
            body.querySelector('#gf-lore-jump-dec')?.addEventListener('click', () => switchTab('decisions'));
            body.querySelector('#gf-lore-jump-xray')?.addEventListener('click', () => switchTab('xray'));
            body.querySelector('#gf-lore-strategy')?.addEventListener('change', e => {
                const nextStrat = e.target.value;
                const expOn = nextStrat === 'hybrid_expansion' || nextStrat === 'full_stack';
                updateScopedConfig('decisions', runtime.getCharKey(), t => {
                    t.decisions = mergeDecisionsConfig(t.decisions);
                    t.decisions.tasks.lorebookExpansion.enabled = expOn;
                });
                mutate('lorebook', t => {
                    t.lorebook = applyLorebookStrategyPreset(t.lorebook, nextStrat);
                });
            });
            body.querySelector('#gf-lore-coex')?.addEventListener('change', e => mutateLore(l => { l.nativeCoexistence = e.target.value; }));
            body.querySelector('#gf-lore-anchor')?.addEventListener('change', e => mutateLore(l => { l.anchorPlacement = e.target.value; }));
            body.querySelector('#gf-lore-max')?.addEventListener('change', e => mutateLore(l => { l.maxActivations = Math.max(2, Math.min(30, Number(e.target.value) || 12)); }));
            body.querySelector('#gf-lore-tokens')?.addEventListener('change', e => mutateLore(l => { l.maxLoreTokens = Math.max(200, Math.min(64000, Number(e.target.value) || DEFAULT_LOREBOOK_CONFIG.maxLoreTokens)); }));
            body.querySelector('#gf-lore-cleanup')?.addEventListener('change', e => mutateLore(l => { l.cleanupOnNewChat = e.target.value; }));
            body.querySelector('#gf-lore-del-campaign')?.addEventListener('click', async () => {
                const targets = runtime.lorebook?.getExistingCampaignBookNames?.() || [];
                if (!targets.length) return;
                const ok = await confirmDialog(
                    `Permanently delete ${targets.length} GameFramework campaign lorebook(s)?\n\n${targets.join('\n')}`,
                    { title: 'Delete Campaign Lorebooks', confirmLabel: 'Delete Lorebooks', danger: true }
                );
                if (!ok) return;
                await runtime.lorebook.deleteCampaignBooks({ bookNames: targets });
                runtime.refreshAllUi();
                renderTabBody();
            });
            body.querySelector('#gf-lore-tools')?.addEventListener('change', e => mutateLore(l => { l.narratorToolsEnabled = e.target.checked; }));
            body.querySelector('#gf-lore-prefix')?.addEventListener('change', e => mutateLore(l => { l.campaignPrefix = e.target.value.trim(); }));
            body.querySelector('#gf-lore-every')?.addEventListener('change', e => mutateLore(l => { l.runEveryTurns = Math.max(1, Math.min(20, Number(e.target.value) || 2)); }));
            body.querySelector('#gf-lore-disabled')?.addEventListener('change', e => mutateLore(l => { l.includeDisabledInManaged = e.target.checked; }));
            body.querySelectorAll('.gf-lore-managed-pick').forEach(cb => cb.addEventListener('change', () => mutateLore(l => {
                const next = new Set(l.managedBooks || []);
                if (cb.checked) next.add(cb.value); else next.delete(cb.value);
                l.managedBooks = [...next];
            })));
            body.querySelector('#gf-lore-exp')?.addEventListener('change', e => {
                const checked = e.target.checked;
                updateScopedConfig('decisions', runtime.getCharKey(), t => {
                    t.decisions = mergeDecisionsConfig(t.decisions);
                    t.decisions.tasks.lorebookExpansion.enabled = checked;
                });
                mutateLore(l => { l.decisionsExpansionEnabled = checked; });
            });
            body.querySelector('#gf-lore-rerank')?.addEventListener('change', e => mutateLore(l => { l.ambiguityRerankEnabled = e.target.checked; }));
            body.querySelector('#gf-lore-rerank-cap')?.addEventListener('change', e => mutateLore(l => { l.ambiguityRerankCap = Math.max(2, Math.min(12, Number(e.target.value) || 10)); }));
            body.querySelector('#gf-lore-tax')?.addEventListener('change', e => mutateLore(l => { l.taxonomyEnabled = e.target.checked; }));
            body.querySelector('#gf-lore-folders')?.addEventListener('change', e => mutateLore(l => { l.maxFoldersOpen = Math.max(1, Math.min(10, Number(e.target.value) || 3)); }));
            body.querySelector('#gf-lore-folder-thresh')?.addEventListener('change', e => mutateLore(l => { l.folderThreshold = Math.max(0.1, Math.min(0.95, Number(e.target.value) || 0.5)); }));
            body.querySelector('#gf-lore-channels')?.addEventListener('change', e => mutateLore(l => { l.useStateChannels = e.target.checked; }));
            body.querySelector('#gf-lore-graph')?.addEventListener('change', e => mutateLore(l => { l.useCrossRefGraph = e.target.checked; }));
            body.querySelector('#gf-lore-damping')?.addEventListener('change', e => mutateLore(l => { const n = Number(e.target.value); l.graphDamping = Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0.35)); }));
            body.querySelector('#gf-lore-wm')?.addEventListener('change', e => mutateLore(l => { l.workingMemoryEnabled = e.target.checked; }));
            body.querySelector('#gf-lore-sticky')?.addEventListener('change', e => mutateLore(l => { l.stickyTurns = Math.max(1, Math.min(12, Number(e.target.value) || 3)); }));
            body.querySelector('#gf-lore-stubs')?.addEventListener('change', e => mutateLore(l => { l.maxStubs = Math.max(0, Math.min(30, Number(e.target.value) || 0)); }));
            body.querySelector('#gf-lore-act-thresh')?.addEventListener('change', e => mutateLore(l => { l.activateThreshold = Math.max(0.1, Math.min(0.95, Number(e.target.value) || 0.6)); }));
            body.querySelector('#gf-lore-ret-thresh')?.addEventListener('change', e => mutateLore(l => { l.retainThreshold = Math.max(0.05, Math.min(0.9, Number(e.target.value) || 0.35)); }));
            return;
        }

        // ── 7. Writing & Rules ──────────────────────────────────────────────
        if (activeTab === 'writing') {
            const wc = cfg.writingCraft || {};
            const wcModOn = Boolean(cfg.modules?.writingCraft);
            const wcFlagOn = Boolean(wc.enabled);
            const wcActive = wcModOn && wcFlagOn;
            const wcOutOfSync = wcModOn !== wcFlagOn;
            const customBanned = Array.isArray(wc.customBannedPhrases) ? wc.customBannedPhrases : [];
            body.innerHTML = `
                ${wcOutOfSync ? `<div class="gf-muted-sm" style="margin-bottom:6px;color:var(--SmartThemeQuoteColor, #e0a040);">⚠ Writing Craft module state and tab toggle are out of sync. Toggle below to synchronize both.</div>` : ''}
                <label class="gf-toggle-row">
                    <input id="gf-wc-enable" type="checkbox" ${wcActive ? 'checked' : ''} />
                    <span>Enable Opt-In Writing Craft, Story Config &amp; Anti-Slop Rules</span>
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
                <div class="gf-section-label">Custom Banned Phrases (${customBanned.length})</div>
                <div class="gf-form-inline" style="margin-bottom:6px;">
                    <input id="gf-wc-ban-input" type="text" class="gf-input" placeholder="Add phrase or cliché to ban..." style="flex:1;" />
                    <button type="button" id="gf-wc-ban-add" class="gf-btn">Add</button>
                </div>
                <div class="gf-chips" id="gf-wc-ban-chips" style="margin-bottom:8px;">
                    ${customBanned.length
                        ? customBanned.map(p => `<span class="gf-chip">${esc(p)} <button type="button" class="gf-btn-xs gf-wc-ban-del" data-phrase="${esc(p)}" title="Remove banned phrase" style="padding:0 4px;margin-left:2px;">×</button></span>`).join('')
                        : '<span class="gf-muted-sm">No custom banned phrases yet.</span>'}
                </div>
                <button type="button" id="gf-scan-slop" class="gf-btn">Scan Current Chat for Repeated Slop</button>
                <div id="gf-slop-results" class="gf-muted-sm"></div>
            `;
            body.querySelector('#gf-wc-enable').addEventListener('change', e => {
                const on = e.target.checked;
                updateScopedConfig('blueprints', runtime.getCharKey(), t => {
                    t.modules = { ...(t.modules || {}), writingCraft: on };
                });
                mutate('writing', t => { t.writingCraft.enabled = on; });
            });
            const addBanFromInput = () => {
                const inp = body.querySelector('#gf-wc-ban-input');
                const val = inp?.value.trim();
                if (!val) return;
                mutate('writing', t => {
                    t.writingCraft.customBannedPhrases = addCustomBannedPhrase(t.writingCraft.customBannedPhrases || [], val);
                });
            };
            body.querySelector('#gf-wc-ban-add')?.addEventListener('click', addBanFromInput);
            body.querySelector('#gf-wc-ban-input')?.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); addBanFromInput(); }
            });
            body.querySelectorAll('.gf-wc-ban-del').forEach(btn => btn.addEventListener('click', () => {
                mutate('writing', t => {
                    t.writingCraft.customBannedPhrases = removeCustomBannedPhrase(t.writingCraft.customBannedPhrases || [], btn.dataset.phrase);
                });
            }));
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

        // ── 8. CYOA ─────────────────────────────────────────────────────────
        if (activeTab === 'cyoa') {
            const slots = cfg.cyoa?.slots || [];
            const dCfg = mergeDecisionsConfig(cfg.decisions);
            const cyoaDecOn = Boolean(dCfg.enabled && dCfg.tasks?.cyoaTuning?.enabled);
            const targetCount = cfg.cyoa?.targetCount ?? dCfg.tasks?.cyoaTuning?.targetCount ?? 4;
            body.innerHTML = `
                <div class="gf-form-grid">
                    <div class="gf-form-row">
                        <label>Keep inline &lt;choices&gt; in prompt history for last N turns</label>
                        <input id="gf-cyoa-keep" type="number" class="gf-input" min="0" max="20" value="${cfg.cyoa?.keepLastTurns ?? 4}" />
                    </div>
                    <div class="gf-form-row">
                        <label>Target Active Choices Per Turn (Pinned + Decision-Triggered)</label>
                        <input id="gf-cyoa-target" type="number" class="gf-input" min="1" max="10" value="${targetCount}" ${cyoaDecOn ? '' : 'disabled'} />
                    </div>
                </div>
                <div class="gf-card" style="padding:8px 10px;margin-bottom:8px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <span class="gf-muted-sm">
                        ${cyoaDecOn
                            ? 'Decisions CYOA Tuning is ON: <strong>Always Pinned</strong> slots always appear; remaining slots up to Target Active Choices are filled by the highest-scoring <strong>Decision-Triggered</strong> slots.'
                            : 'Decisions CYOA Tuning is OFF: only <strong>Always Pinned</strong> slots are sent directly (Target Active Choices applies when Decisions is enabled).'}
                    </span>
                    <button type="button" id="gf-cyoa-jump-dec" class="gf-btn-xs">Open Decisions →</button>
                </div>
                <div class="gf-section-label">Choice Slot Pool (${slots.length})</div>
                <div id="gf-cyoa-slots">
                    ${slots.map((s, i) => {
                        const pinned = isCyoaSlotPinned(s);
                        return `
                            <div class="gf-card" style="padding:6px 8px;margin-bottom:6px;">
                                <div class="gf-form-inline">
                                    <select class="gf-input" data-slot-type="${i}">
                                        ${CYOA_SLOT_TYPES.map(t => `<option value="${t.id}" ${s.type === t.id ? 'selected' : ''}>${t.label}</option>`).join('')}
                                    </select>
                                    <input class="gf-input" data-slot-label="${i}" value="${esc(s.label || '')}" style="flex:1;min-width:120px;" />
                                    <select class="gf-input" data-slot-mode="${i}" style="width:155px;" title="Whether this slot always appears or is activated by the Decision model">
                                        <option value="pinned" ${pinned ? 'selected' : ''}>Always Pinned</option>
                                        <option value="decision" ${!pinned ? 'selected' : ''}>Decision-Triggered</option>
                                    </select>
                                    <button type="button" class="gf-btn-xs" data-slot-del="${i}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                                </div>
                                ${s.type === 'PREFIX' ? `
                                    <div style="margin-top:4px;">
                                        <input class="gf-input" data-slot-prefix="${i}" placeholder="Custom prefix text (e.g. [Whisper] ...)" value="${esc(s.prefix || '')}" style="width:100%;" />
                                    </div>
                                ` : ''}
                                ${!pinned ? `
                                    <div style="margin-top:4px;">
                                        <input class="gf-input" data-slot-trigger="${i}" placeholder="Decision condition (e.g. Stealth, lying, combat danger, romance...)" value="${esc(s.trigger || '')}" style="width:100%;" />
                                    </div>
                                ` : ''}
                            </div>
                        `;
                    }).join('')}
                </div>
                <div class="gf-chips">
                    <button type="button" id="gf-cyoa-add" class="gf-btn">+ Add Choice Slot</button>
                    <button type="button" id="gf-cyoa-add-starter" class="gf-btn">+ Add Context-Triggered Starter Slots</button>
                </div>
            `;
            body.querySelector('#gf-cyoa-jump-dec')?.addEventListener('click', () => switchTab('decisions'));
            body.querySelector('#gf-cyoa-keep').addEventListener('change', e => mutate('cyoa', t => { t.cyoa.keepLastTurns = Number(e.target.value) || 4; }));
            body.querySelector('#gf-cyoa-target').addEventListener('change', e => mutate('cyoa', t => { t.cyoa.targetCount = Math.max(1, Math.min(10, Number(e.target.value) || 4)); }));
            body.querySelectorAll('[data-slot-type]').forEach(sel => sel.addEventListener('change', () => mutate('cyoa', t => { t.cyoa.slots[Number(sel.dataset.slotType)].type = sel.value; })));
            body.querySelectorAll('[data-slot-label]').forEach(inp => inp.addEventListener('change', () => mutate('cyoa', t => { t.cyoa.slots[Number(inp.dataset.slotLabel)].label = inp.value; })));
            body.querySelectorAll('[data-slot-prefix]').forEach(inp => inp.addEventListener('change', () => mutate('cyoa', t => { t.cyoa.slots[Number(inp.dataset.slotPrefix)].prefix = inp.value; })));
            body.querySelectorAll('[data-slot-mode]').forEach(sel => sel.addEventListener('change', () => mutate('cyoa', t => {
                const idx = Number(sel.dataset.slotMode);
                const slot = t.cyoa.slots[idx];
                slot.mode = sel.value;
                slot.pinned = sel.value !== 'decision';
            })));
            body.querySelectorAll('[data-slot-trigger]').forEach(inp => inp.addEventListener('change', () => mutate('cyoa', t => {
                t.cyoa.slots[Number(inp.dataset.slotTrigger)].trigger = inp.value;
            })));
            body.querySelectorAll('[data-slot-del]').forEach(btn => btn.addEventListener('click', () => mutate('cyoa', t => { t.cyoa.slots.splice(Number(btn.dataset.slotDel), 1); })));
            body.querySelector('#gf-cyoa-add').addEventListener('click', () => mutate('cyoa', t => { t.cyoa.slots.push({ type: 'NORMAL', label: 'New Option', mode: 'pinned' }); }));
            body.querySelector('#gf-cyoa-add-starter').addEventListener('click', () => mutate('cyoa', t => {
                const existing = new Set((t.cyoa.slots || []).map(x => String(x.label || '').toLowerCase()));
                for (const st of STARTER_CYOA_CONTEXT_SLOTS) {
                    if (!existing.has(st.label.toLowerCase())) {
                        t.cyoa.slots.push({ ...st });
                    }
                }
            }));
            return;
        }

        // ── 9. RPG, Classes & Combat ────────────────────────────────────────
        if (activeTab === 'rpgCombat') {
            const availBooks = runtime.listLorebooks?.() || [];
            const loreGroundOn = cfg.classSystem?.lorebooksEnabled !== false;
            const loreFilterSet = new Set(cfg.classSystem?.lorebookFilter || []);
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
                <div class="gf-form-grid">
                    <div class="gf-form-row">
                        <label>Primary Combat Style</label>
                        <select id="gf-combat-style" class="gf-input">
                            <option value="tactical" ${cfg.combat?.style === 'tactical' ? 'selected' : ''}>Tactical Grid (Burst/Cone/Line AOE, LOS, Terrain)</option>
                            <option value="traditional" ${cfg.combat?.style === 'traditional' ? 'selected' : ''}>Traditional Turn-Based (JRPG / SMT)</option>
                            <option value="narration" ${cfg.combat?.style === 'narration' ? 'selected' : ''}>Narration Combat (RNG Queue)</option>
                        </select>
                    </div>
                    <div class="gf-form-row">
                        <label>Tactical Grid Size (6-20)</label>
                        <input id="gf-combat-grid" type="number" class="gf-input" min="6" max="20" value="${cfg.combat?.gridSize ?? 10}" />
                    </div>
                    <div class="gf-form-row" title="Phased: all your characters act in any order, then all enemies. Initiative: everyone acts one at a time in rolled order.">
                        <label>Turn Order (Tactical &amp; Traditional)</label>
                        <select id="gf-combat-turn-style" class="gf-input">
                            <option value="phased" ${cfg.combat?.turnStyle !== 'initiative' ? 'selected' : ''}>Phased (player phase, then enemy phase)</option>
                            <option value="initiative" ${cfg.combat?.turnStyle === 'initiative' ? 'selected' : ''}>Initiative (one unit at a time)</option>
                        </select>
                    </div>
                    <div class="gf-form-row" title="Standard: allies at 0 HP make death saves (DC 10) and enemies can break and run. Gritty: +25% enemy HP, braver enemies, DC 12 death saves. Forgiving: -20% enemy HP, enemies break sooner, DC 8 death saves and no instant death.">
                        <label>Pacing</label>
                        <select id="gf-combat-pacing" class="gf-input">
                            ${['standard', 'gritty', 'forgiving'].map(p => `<option value="${p}" ${(cfg.combat?.pacing || 'standard') === p ? 'selected' : ''}>${p[0].toUpperCase()}${p.slice(1)}</option>`).join('')}
                        </select>
                    </div>
                    <label class="gf-toggle-row" title="Tactical board: place your allies in the left lane before the first round.">
                        <input id="gf-combat-deploy" type="checkbox" ${cfg.combat?.deployment !== false ? 'checked' : ''} />
                        <span>Deployment phase before Tactical fights</span>
                    </label>
                    <label class="gf-toggle-row" title="Uses one LLM call per fight to build enemies (stats, skills, resistances) from the scene. Without it, enemies are built from their names and the party level. Enemies a Narration fight already recorded are always reused.">
                        <input id="gf-combat-architect" type="checkbox" ${cfg.combat?.architect ? 'checked' : ''} />
                        <span>Encounter architect: generate enemies from the scene (LLM)</span>
                    </label>
                </div>
                <label class="gf-toggle-row" title="Works on its own: the Tactical / Traditional combat boards don't need to be on. The Clerk records each prose fight's enemies (HP, defense, key stats, skills, statuses), the Combat tab shows them, and the narrator gets the current numbers so the fight stays consistent. Pauses while a combat board is open. Same switch as 'Narrated Combat Tracker' in Blueprints & Modules.">
                    <input id="gf-nc-tracker" type="checkbox" ${cfg.modules?.narratedCombat ? 'checked' : ''} />
                    <span>Narrated Combat Tracker: track prose fights in the Combat tab (enemy HP, stats, skills)</span>
                </label>
                ${defeatSettingsHtml(cfg)}
                <label class="gf-toggle-row">
                    <input id="gf-lewd-enable" type="checkbox" ${cfg.combat?.lewdEnabled ? 'checked' : ''} />
                    <span>Enable Opt-In Secondary Lewd Combat Board</span>
                </label>
                <div class="gf-form-grid">
                    <div class="gf-form-row">
                        <label>Lewd Combat Trigger Mode</label>
                        <select id="gf-lewd-trig" class="gf-input">
                            <option value="competitions" ${cfg.combat?.lewdTriggerMode === 'competitions' ? 'selected' : ''}>Competitions Only (Default)</option>
                            <option value="always" ${cfg.combat?.lewdTriggerMode === 'always' ? 'selected' : ''}>Always</option>
                        </select>
                    </div>
                    <div class="gf-form-row">
                        <label>Lewd Combat Control Mode</label>
                        <select id="gf-lewd-ctrl" class="gf-input">
                            <option value="auto" ${(cfg.combat?.lewdControlMode || 'auto') === 'auto' ? 'selected' : ''}>Auto</option>
                            <option value="player-all" ${cfg.combat?.lewdControlMode === 'player-all' ? 'selected' : ''}>Player Controls All</option>
                            <option value="ai-others" ${cfg.combat?.lewdControlMode === 'ai-others' ? 'selected' : ''}>AI Controls Others</option>
                        </select>
                    </div>
                </div>
                ${(() => {
                    const warn = combatVitalsWarning(cfg, runtime.getActiveSchema?.());
                    return warn ? `<div class="gf-card" style="border-color:var(--gf-warn);"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> ${esc(warn)}</div>` : '';
                })()}
                <label class="gf-toggle-row" title="While the RPG Sheet module is off, the player (and companions) still get a narrative card: identity, card sections, statuses and meters. It is sent to the narrator only once it has content.">
                    <input id="gf-auto-pcard" type="checkbox" ${cfg.rpg?.autoPlayerCard !== false ? 'checked' : ''} />
                    <span>Automatic narrative player card when the RPG Sheet is off</span>
                </label>
                <label class="gf-toggle-row" title="When the Character Creator builds your character from a SillyTavern character card, also create an empty persona with the character's name and select it. You can still untick it per character in the creator.">
                    <input id="gf-auto-card-persona" type="checkbox" ${cfg.rpg?.autoPersonaFromCard ? 'checked' : ''} />
                    <span>Character Creator: create &amp; select an empty persona when using a character card</span>
                </label>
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
                    <label class="gf-toggle-row" title="Ground AI class, race, form, and skill compilers in active SillyTavern lorebooks."><input id="gf-cs-lorebooks" type="checkbox" ${loreGroundOn ? 'checked' : ''} /><span>Ground in Lorebooks</span></label>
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
                <div id="gf-cs-lore-sub" style="${loreGroundOn ? '' : 'display:none;'}margin:4px 0 8px 14px;border-left:2px solid rgba(255,255,255,0.12);padding-left:10px;">
                    <div class="gf-muted-sm" style="margin-bottom:4px;">Lorebooks to ground compilers in (none ticked = all active lorebooks):</div>
                    <div class="gf-chips" style="max-height:120px;overflow:auto;">
                        ${availBooks.length
                            ? availBooks.map(b => `<label class="gf-chip" style="cursor:pointer;"><input type="checkbox" class="gf-cs-lore-pick" value="${esc(b)}" ${loreFilterSet.has(b) ? 'checked' : ''} /> ${esc(b)}</label>`).join('')
                            : '<span class="gf-muted-sm">No SillyTavern lorebooks detected.</span>'}
                    </div>
                </div>
                <div class="gf-form-row">
                    <label>Class Mastery Speed Multiplier</label>
                    <select id="gf-cs-speed" class="gf-input">
                        ${[0.5, 1, 1.5, 2].map(v => `<option value="${v}" ${(cfg.classSystem?.masterySpeed ?? 1) === v ? 'selected' : ''}>${v}x${v === 1 ? ' (Combat-Multihog Default)' : ''}</option>`).join('')}
                    </select>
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
            body.querySelector('#gf-combat-turn-style')?.addEventListener('change', e => mutate('rpgCombat', t => { t.combat = { ...(t.combat || {}), turnStyle: e.target.value === 'initiative' ? 'initiative' : 'phased' }; }));
            body.querySelector('#gf-combat-pacing')?.addEventListener('change', e => mutate('rpgCombat', t => { t.combat = { ...(t.combat || {}), pacing: ['standard', 'gritty', 'forgiving'].includes(e.target.value) ? e.target.value : 'standard' }; }));
            body.querySelector('#gf-combat-deploy')?.addEventListener('change', e => mutate('rpgCombat', t => { t.combat = { ...(t.combat || {}), deployment: e.target.checked }; }));
            body.querySelector('#gf-combat-architect')?.addEventListener('change', e => mutate('rpgCombat', t => { t.combat = { ...(t.combat || {}), architect: e.target.checked }; }));
            body.querySelector('#gf-combat-grid')?.addEventListener('change', e => mutate('rpgCombat', t => { t.combat = { ...(t.combat || {}), gridSize: Math.max(6, Math.min(20, Number(e.target.value) || 10)) }; }));
            body.querySelector('#gf-nc-tracker')?.addEventListener('change', e => mutate('blueprints', t => { t.modules = { ...(t.modules || {}), narratedCombat: e.target.checked }; }));
            const setDefeat = (patch) => mutate('rpgCombat', t => { t.defeat = { ...(t.defeat || {}), ...patch }; });
            body.querySelector('#gf-defeat-on')?.addEventListener('change', e => mutate('blueprints', t => { t.modules = { ...(t.modules || {}), defeat: e.target.checked }; }));
            body.querySelectorAll('.gf-defeat-trig').forEach(cb => cb.addEventListener('change', () => {
                setDefeat({ triggers: Object.fromEntries([...body.querySelectorAll('.gf-defeat-trig')].map(x => [x.value, x.checked])) });
            }));
            body.querySelector('#gf-defeat-stakes')?.addEventListener('change', e => setDefeat({ requireStakes: e.target.checked }));
            body.querySelector('#gf-defeat-threshold')?.addEventListener('change', e => setDefeat({ threshold: Math.max(0.5, Math.min(0.99, (Number(e.target.value) || 75) / 100)) }));
            body.querySelector('#gf-defeat-max')?.addEventListener('change', e => setDefeat({ maxAftermathReplies: Math.max(0, Math.min(99, Math.round(Number(e.target.value) || 0))) }));
            body.querySelector('#gf-lewd-enable').addEventListener('change', e => mutate('rpgCombat', t => { t.combat = { ...(t.combat || {}), lewdEnabled: e.target.checked }; }));
            body.querySelector('#gf-lewd-trig').addEventListener('change', e => mutate('rpgCombat', t => { t.combat = { ...(t.combat || {}), lewdTriggerMode: e.target.value }; }));
            body.querySelector('#gf-lewd-ctrl')?.addEventListener('change', e => mutate('rpgCombat', t => { t.combat = { ...(t.combat || {}), lewdControlMode: e.target.value }; }));
            body.querySelector('#gf-auto-pcard')?.addEventListener('change', e => mutate('rpgCombat', t => { t.rpg = { ...(t.rpg || {}), autoPlayerCard: e.target.checked }; }));
            body.querySelector('#gf-auto-card-persona')?.addEventListener('change', e => mutate('rpgCombat', t => { t.rpg = { ...(t.rpg || {}), autoPersonaFromCard: e.target.checked }; }));
            body.querySelector('#gf-cs-lorebooks')?.addEventListener('change', e => mutate('rpgCombat', t => { t.classSystem = { ...(t.classSystem || {}), lorebooksEnabled: e.target.checked }; }));
            body.querySelectorAll('.gf-cs-lore-pick').forEach(cb => cb.addEventListener('change', () => {
                const picked = [...body.querySelectorAll('.gf-cs-lore-pick:checked')].map(x => x.value);
                mutate('rpgCombat', t => { t.classSystem = { ...(t.classSystem || {}), lorebookFilter: picked }; });
            }));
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

        // ── 10. Scripts & MVU ───────────────────────────────────────────────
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

        // ── 11. Maps & Visuals ──────────────────────────────────────────────
        if (activeTab === 'mapsVisuals') {
            const autoTrig = cfg.visuals?.autoTrigger || 'manual';
            body.innerHTML = `
                <div class="gf-form-row">
                    <label>Map Evolution Interval (in-world hours)</label>
                    <input id="gf-map-evo-hrs" type="number" class="gf-input" min="1" max="168" value="${cfg.maps?.evolutionIntervalHours ?? 12}" />
                </div>
                <div class="gf-form-grid">
                    <div class="gf-form-row">
                        <label>Auto-Image Generation Trigger</label>
                        <select id="gf-vis-trig" class="gf-input">
                            <option value="manual" ${autoTrig === 'manual' ? 'selected' : ''}>Manual Only (Recommended)</option>
                            <option value="on_change" ${autoTrig === 'on_change' ? 'selected' : ''}>On Outfit / Location Change</option>
                            <option value="every_n" ${autoTrig === 'every_n' ? 'selected' : ''}>Every N Turns</option>
                        </select>
                    </div>
                    ${autoTrig === 'every_n' ? `
                        <div class="gf-form-row">
                            <label>Auto-Generate Every N Turns</label>
                            <input id="gf-vis-everyn" type="number" class="gf-input" min="1" max="50" value="${cfg.visuals?.everyNTurns ?? 3}" />
                        </div>
                    ` : ''}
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
            body.querySelector('#gf-vis-everyn')?.addEventListener('change', e => mutate('mapsVisuals', t => { t.visuals = { ...(t.visuals || {}), everyNTurns: Math.max(1, Math.min(50, Number(e.target.value) || 3)) }; }));
            body.querySelector('#gf-vis-prefix').addEventListener('change', e => mutate('mapsVisuals', t => { t.visuals = { ...(t.visuals || {}), stylePrefix: e.target.value }; }));
            body.querySelector('#gf-vis-quiet').addEventListener('change', e => mutate('mapsVisuals', t => { t.visuals = { ...(t.visuals || {}), sdQuiet: e.target.checked }; }));
            return;
        }

        // ── 12. Prompt & Token X-Ray ────────────────────────────────────────
        if (activeTab === 'xray') {
            const xray = runtime.computeDryRunXray();
            const curBudget = Math.max(300, Number(cfg.tokenBudget) || 1600);
            const sliderMax = 16000;
            const presets = [1600, 4000, 8000, 16000, 32000];
            const pct = Math.min(100, Math.round((xray.totalTokens / Math.max(1, xray.budget)) * 100));
            const dynamicHtml = esc(xray.dynamicText || '(empty)');
            const spoiler = esc(xray.spoiler || '');
            body.innerHTML = `
                <div class="gf-form-row">
                    <label>Smart Context Budget Ceiling (tokens): <strong id="gf-budget-val">${curBudget}</strong> tok</label>
                    <div class="gf-form-inline" style="gap:8px;align-items:center;">
                        <input id="gf-budget-slider" type="range" min="300" max="${sliderMax}" step="100" value="${Math.min(sliderMax, curBudget)}" style="flex:1;" />
                        <input id="gf-budget-input" type="number" class="gf-input" min="300" max="128000" step="100" value="${curBudget}" style="width:104px;" aria-label="Custom Smart Context Budget Ceiling" />
                    </div>
                    <div class="gf-chips" style="margin-top:6px;">
                        ${presets.map(p => `<button type="button" class="gf-btn-xs gf-budget-preset ${curBudget === p ? 'gf-btn-primary' : ''}" data-budget="${p}">${p.toLocaleString()}</button>`).join('')}
                    </div>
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
                <details class="gf-details"><summary>Preview Dynamic Zone</summary>${spoiler ? '<div class="gf-muted-sm">The blurred part belongs to a story plan. Click it to reveal it.</div>' : ''}<pre class="gf-pre">${spoiler ? dynamicHtml.replace(spoiler, () => `<span class="gf-spoiler">${spoiler}</span>`) : dynamicHtml}</pre></details>
            `;
            body.querySelector('.gf-spoiler')?.addEventListener('click', e => e.currentTarget.classList.add('revealed'));
            const sliderEl = body.querySelector('#gf-budget-slider');
            const inputEl = body.querySelector('#gf-budget-input');
            const valEl = body.querySelector('#gf-budget-val');
            sliderEl?.addEventListener('input', (e) => {
                const v = Math.max(300, Number(e.target.value) || 1600);
                if (valEl) valEl.textContent = String(v);
                if (inputEl) inputEl.value = String(v);
            });
            sliderEl?.addEventListener('change', (e) => mutate('xray', t => {
                t.tokenBudget = Math.max(300, Number(e.target.value) || 1600);
            }));
            inputEl?.addEventListener('change', (e) => mutate('xray', t => {
                t.tokenBudget = Math.max(300, Math.min(128000, Math.round(Number(e.target.value) || 1600)));
            }));
            body.querySelectorAll('.gf-budget-preset').forEach(btn => btn.addEventListener('click', () => mutate('xray', t => {
                t.tokenBudget = Number(btn.dataset.budget);
            })));
            return;
        }

        // ── 13. Appearance & Themes ─────────────────────────────────────────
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
                        ${(() => {
                            let lastGroup = '';
                            return TABS.map(t => {
                                const header = t.group && t.group !== lastGroup
                                    ? `<div class="gf-nav-group">${esc(t.group)}</div>`
                                    : '';
                                lastGroup = t.group || lastGroup;
                                return `${header}<button type="button" class="gf-nav-btn ${t.id === activeTab ? 'active' : ''}" data-tab="${t.id}" title="${esc(t.label)}"><span class="gf-nav-long">${esc(t.label)}</span><span class="gf-nav-short">${esc(t.short || t.label)}</span></button>`;
                            }).join('');
                        })()}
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

        backdropEl.querySelector('#gf-tab-scope').addEventListener('change', async (e) => {
            const tabId = activeTab;
            const charKey = runtime.getCharKey();
            const scope = e.target.value;
            let pick = 'current';
            if (scope === 'character' && hasOlderCardSettings(tabId, charKey)) {
                const label = TABS.find(t => t.id === tabId)?.label || tabId;
                pick = await choiceDialog(`This card still has older settings of its own for "${label}". Start from the settings you see now, or go back to the older ones?`, {
                    title: 'Which settings should this card use?',
                    buttons: [
                        { label: 'Use older ones', value: 'older' },
                        { label: 'Start from current', value: 'current', primary: true, className: 'gf-btn-primary' },
                    ],
                });
                if (!pick) { refreshHeader(); return; }
            }
            setTabScope(tabId, scope, charKey, { useOlder: pick === 'older' });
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
            btn.addEventListener('click', () => switchTab(btn.dataset.tab));
        });

        document.body.appendChild(backdropEl);
        attachScrollFade(backdropEl.querySelector('.gf-settings-nav'), { observe: true });
        renderTabBody();
    }

    return { open, refreshHeader };
}
