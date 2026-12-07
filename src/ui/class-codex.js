/**
 * Unified Class & Skill Codex Modal (#gf-class-codex), Standalone Draggable Floating Class Mini-Widget (#gf-class-widget),
 * and Narrative Toast Notification Stack (.gf-toast-stack).
 * Tabs:
 * 1. Classes (Lorebook Injection Bar, Active/Inspected Preview + Inline Card Editor, Create Custom Class, AI Ambition Compiler, Roster & Past Classes)
 * 2. Skill Codex (Visual Search/Filter, Create/Edit Custom Skill, AI Skill Compiler, Scan Sheet/Classes, Lock/Delete)
 * 3. JSON / Lorebook (Bidirectional ST Lorebook Mirror & Hydration, Raw JSON Import/Export)
 */

import { CLASS_MASTERY_TIERS } from '../core/class-system/constants.js';
import {
    evaluateClassTransitionEligibility,
    computeActiveClassLoadout,
    buildFallbackClassCard,
    tierIndex,
    slugifyClass,
} from '../core/class-system/engine.js';
import { loadUiGeometry, saveUiGeometry, updateScopedConfig } from '../host/storage.js';
import { tipAttr, hideRichTooltip } from './tooltip.js';
import { renderSkillCodexTab, renderCodexSyncTab } from './skill-codex-tab.js';

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderTierCards(card, currentTierId = null, isPreview = false) {
    const activeIdx = currentTierId ? tierIndex(currentTierId) : -1;
    return `
        <div class="gf-tier-grid">
            ${CLASS_MASTERY_TIERS.map((t, idx) => {
                const unlock = card?.unlocks?.[t.id];
                const sk = unlock?.skill;
                const bonus = unlock?.bonus;
                const unlocked = !isPreview && idx <= activeIdx;
                const bonusText = bonus ? `+${bonus.value} ${bonus.type === 'save' ? `Save (${bonus.target})` : bonus.target}` : '';
                const effectLine = [sk?.effect, bonusText ? `Tier Bonus: ${bonusText}` : '', t.id === 'mastered' && unlock?.capstoneTrial ? `Trial: ${unlock.capstoneTrial}` : ''].filter(Boolean).join(' • ');
                const metaLine = [
                    `${t.label} (${t.min}${t.max > t.min ? `–${t.max}` : ''}/100)`,
                    sk?.category || '',
                    sk?.maxUses ? `Uses: ${sk.uses ?? sk.maxUses}/${sk.maxUses}` : '',
                    isPreview ? 'Preview' : (unlocked ? 'Unlocked' : 'Locked'),
                ].filter(Boolean).join(' • ');
                const tip = tipAttr({
                    title: sk?.name || `${t.label} Unlock`,
                    badge: sk?.category || t.label,
                    description: sk?.description || `Unlocks at ${t.label} (${t.min}/100) mastery.`,
                    effect: effectLine || 'Hover/tap compiled class card for mechanical details.',
                    meta: metaLine,
                });
                return `
                    <div class="gf-tier-card ${isPreview ? '' : (unlocked ? 'unlocked' : 'locked')}" ${tip}>
                        <div class="gf-muted-sm">${t.label} (${t.min}) ${!isPreview ? (unlocked ? '✓' : '🔒') : ''}</div>
                        <div style="font-weight:600;margin-top:2px;">${esc(sk?.name || '—')}</div>
                        ${bonusText ? `<div class="gf-muted-sm" style="color:var(--gf-good);">${esc(bonusText)}</div>` : ''}
                    </div>
                `;
            }).join('')}
        </div>
    `;
}

function renderInlineClassEditor(card) {
    const p = card.progression || {};
    return `
        <div class="gf-inspect-panel" id="gf-class-card-editor">
            <div class="gf-card-title">
                <strong>✎ Editing Class Card: ${esc(card.name)}</strong>
                <div class="gf-chips" style="margin:0;">
                    <button type="button" class="gf-btn-xs gf-btn-primary gf-ced-save">Save Card</button>
                    <button type="button" class="gf-btn-xs gf-ced-cancel">Cancel</button>
                </div>
            </div>
            <div class="gf-form-row" style="margin-top:6px;"><label>Brief / Concept</label><input id="ced-brief" class="gf-input" value="${esc(card.brief || '')}" /></div>
            <div class="gf-form-grid" style="margin-top:4px;">
                <div class="gf-form-row"><label>Combat Tier</label>
                    <select id="ced-tier" class="gf-input">${['low', 'medium', 'high'].map(v => `<option value="${v}" ${p.combatTier === v ? 'selected' : ''}>${v}</option>`).join('')}</select>
                </div>
                <div class="gf-form-row"><label>Hit Die</label>
                    <select id="ced-hd" class="gf-input">${['d6', 'd8', 'd10', 'd12'].map(v => `<option value="${v}" ${p.hitDie === v ? 'selected' : ''}>${v}</option>`).join('')}</select>
                </div>
                <div class="gf-form-row"><label>Preferred Row</label>
                    <select id="ced-row" class="gf-input">${['front', 'back'].map(v => `<option value="${v}" ${p.preferredRow === v ? 'selected' : ''}>${v}</option>`).join('')}</select>
                </div>
                <div class="gf-form-row"><label>Capstone Trial</label>
                    <input id="ced-trial" class="gf-input" value="${esc(card.unlocks?.mastered?.capstoneTrial || '')}" />
                </div>
            </div>
            <label class="gf-toggle-row" style="margin-top:4px;"><input type="checkbox" id="ced-lock" ${card.locked ? 'checked' : ''} /><span>🔒 Lock Class Card (protect manual edits from auto-recompile)</span></label>
            <div class="gf-section-label" style="margin-top:6px;">5 Mastery Tier Skills</div>
            ${CLASS_MASTERY_TIERS.map(t => {
                const sk = card.unlocks?.[t.id]?.skill || {};
                return `
                    <div class="gf-card" style="margin:4px 0;">
                        <div class="gf-muted-sm"><strong>${t.label} (${t.min})</strong></div>
                        <div class="gf-form-inline" style="margin-top:3px;">
                            <input class="gf-input ced-sk-name" data-tier="${t.id}" value="${esc(sk.name || '')}" placeholder="Skill name" style="width:160px;" />
                            <input class="gf-input ced-sk-desc" data-tier="${t.id}" value="${esc(sk.description || '')}" placeholder="Description" style="flex:1;" />
                            <input class="gf-input ced-sk-eff" data-tier="${t.id}" value="${esc(sk.effect || '')}" placeholder="Mechanical effect" style="flex:1;" />
                        </div>
                    </div>
                `;
            }).join('')}
        </div>
    `;
}

export function showNarrativeToasts(toasts = []) {
    if (!Array.isArray(toasts) || !toasts.length) return;
    let stack = document.getElementById('gf-toast-stack');
    if (!stack) {
        stack = document.createElement('div');
        stack.id = 'gf-toast-stack';
        stack.className = 'gf-toast-stack';
        document.body.appendChild(stack);
    }
    for (const t of toasts.slice(0, 3)) {
        const el = document.createElement('div');
        el.className = `gf-toast gf-toast-${t.level || 'info'}`;
        el.textContent = t.text || '';
        stack.appendChild(el);
        setTimeout(() => el.remove(), 5000);
    }
}

export function openClassCodexModal(runtime, { initialTab = 'classes' } = {}) {
    let existing = document.getElementById('gf-class-codex');
    if (existing) existing.remove();

    const backdrop = document.createElement('div');
    backdrop.id = 'gf-class-codex';
    backdrop.className = 'gf-modal-backdrop';

    let activeTab = initialTab; // 'classes' | 'skills' | 'sync'
    let pendingConfirm = null;
    let inspected = null; // { classId, name, kind, item }
    let editingClassId = null;
    let showNewClassForm = false;
    let showLoreBar = false;
    let statusMsg = '';
    const skillTabState = { skillQuery: '', skillFilter: 'all', editingSkill: null };

    const setStatus = (msg) => { statusMsg = String(msg || ''); };

    function inspectClass({ name, classId, kind = 'discoverable', item = null }) {
        const cid = classId || slugifyClass(name);
        const cs = runtime.store.getState('classSystem');
        if (!cs?.codex?.[cid]) {
            const card = buildFallbackClassCard(name, runtime.getActiveSchema());
            runtime.store.recordUserEdit('classSystem', { delta: { upsertCard: card }, summary: `Previewed ${name}` });
        }
        inspected = { classId: cid, name, kind, item };
        editingClassId = null;
        hideRichTooltip();
        render();
    }

    function render() {
        const cfg = runtime.getConfig();
        const cs = runtime.store.getState('classSystem');
        const st = cs?.state;
        const codex = cs?.codex || {};
        const skillReg = runtime.store.getState('skills') || { skills: {} };
        if (!st) return;

        const skillCount = Object.keys(skillReg.skills || {}).length;
        const classCount = Object.keys(codex).length;
        const sandboxBypass = Boolean(cfg.classSystem?.sandboxBypass);

        let bodyHtml = '';
        let postBind = null;

        if (activeTab === 'skills') {
            const tab = renderSkillCodexTab({ runtime, state: skillTabState, rerender: render, setStatus });
            bodyHtml = tab.html;
            postBind = tab.bind;
        } else if (activeTab === 'sync') {
            const tab = renderCodexSyncTab({ runtime, rerender: render, setStatus });
            bodyHtml = tab.html;
            postBind = tab.bind;
        } else {
            const activeCard = codex[st.activeClassId] || buildFallbackClassCard(st.activeClassName, runtime.getActiveSchema());
            const effectivePromotions = (st.roster?.promotions?.length)
                ? st.roster.promotions
                : (activeCard?.promotionSeeds || []).map(seed => {
                    const sid = slugifyClass(seed.name);
                    return {
                        id: `prom_${sid}`,
                        name: seed.name,
                        classId: sid,
                        kind: 'promotion',
                        condition: seed.condition || '',
                        brief: seed.brief || '',
                        status: 'available',
                        fromClassId: st.activeClassId,
                    };
                });
            const effectiveRoster = {
                promotions: effectivePromotions,
                hybrids: st.roster?.hybrids || [],
                discoverables: st.roster?.discoverables || [],
            };
            const loadout = computeActiveClassLoadout(st, codex);
            const inCombat = Boolean(runtime.getActiveCombat());
            const inspectedCard = inspected ? (codex[inspected.classId] || buildFallbackClassCard(inspected.name, runtime.getActiveSchema())) : null;
            const inspectedGate = inspected
                ? evaluateClassTransitionEligibility(st, { ...(inspected.item || { name: inspected.name }), kind: inspected.kind }, { inCombat, sandboxBypass })
                : null;
            const pastClasses = Object.values(st.history || {}).filter(h => h.classId !== st.activeClassId);
            const editingCard = editingClassId ? (codex[editingClassId] || (editingClassId === st.activeClassId ? activeCard : inspectedCard)) : null;

            const lorebooks = runtime.listLorebooks?.() || [];
            const loreEnabled = cfg.classSystem?.lorebooksEnabled !== false;
            const loreFilter = cfg.classSystem?.lorebookFilter || [];
            const loreBadge = !loreEnabled ? 'Off' : (loreFilter.length ? `${loreFilter.length} selected` : `All (${lorebooks.length})`);

            const renderRosterBucket = (title, items, kind) => {
                if (!items?.length) return '';
                return `
                    <div class="gf-section-label">${title} (${items.length})</div>
                    ${items.map((item, idx) => {
                        const gate = evaluateClassTransitionEligibility(st, { ...item, kind }, { inCombat, sandboxBypass });
                        const previewCard = codex[item.classId || slugifyClass(item.name)];
                        const tip = tipAttr({
                            title: item.name,
                            badge: `${kind} · ${item.status || 'available'}`,
                            description: previewCard?.brief || item.brief || `${item.name} class path.`,
                            effect: item.condition ? `Requirement: ${item.condition}` : 'Click Preview to inspect all 5 mastery tier unlocks.',
                        });
                        return `
                            <div class="gf-card">
                                <div class="gf-card-title">
                                    <span class="gf-has-tip" ${tip}>${esc(item.name)} <span class="gf-badge">${esc(item.status || 'available')}</span></span>
                                    <div class="gf-chips" style="margin:0;">
                                        <button type="button" class="gf-btn-xs gf-preview-btn" data-kind="${kind}" data-idx="${idx}">👁 Preview</button>
                                        <button type="button" class="gf-btn-xs gf-pin-amb" data-kind="${kind}" data-idx="${idx}">📌 Pin</button>
                                        <button type="button" class="gf-btn-xs ${gate.allowed ? 'gf-btn-primary' : ''} gf-trans-btn" data-kind="${kind}" data-idx="${idx}" ${gate.allowed ? '' : `disabled title="${esc(gate.reason)}"`}>${gate.allowed ? 'Transition' : '🔒 Locked'}</button>
                                    </div>
                                </div>
                                ${item.condition ? `<div class="gf-muted-sm">Condition: ${esc(item.condition)}</div>` : ''}
                                ${!gate.allowed ? `<div class="gf-muted-sm" style="color:var(--gf-warn);">${esc(gate.reason)}</div>` : ''}
                            </div>
                        `;
                    }).join('')}
                `;
            };

            bodyHtml = `
                <div class="gf-chips" style="margin-bottom:6px;">
                    <button type="button" class="gf-btn-xs gf-btn-primary gf-new-class-toggle">+ Custom Class</button>
                    <button type="button" class="gf-btn-xs gf-discover-btn">🔍 AI Discover Classes</button>
                    <button type="button" class="gf-btn-xs gf-compile-party">👥 Compile Party Classes</button>
                    <button type="button" class="gf-btn-xs gf-lore-toggle">📚 Lorebooks: ${esc(loreBadge)}</button>
                </div>

                ${showLoreBar ? `
                    <div class="gf-card" id="gf-codex-lore-bar">
                        <div class="gf-card-title">
                            <label class="gf-toggle-row"><input type="checkbox" id="gf-lore-en" ${loreEnabled ? 'checked' : ''} /><span>Ground AI Class/Skill Compiling in Lorebooks</span></label>
                            <button type="button" class="gf-btn-xs gf-lore-all">Use All</button>
                        </div>
                        <div class="gf-chips" style="margin-top:4px;max-height:90px;overflow:auto;">
                            ${lorebooks.length ? lorebooks.map(b => `
                                <label class="gf-chip" style="cursor:pointer;">
                                    <input type="checkbox" class="gf-lore-pick" value="${esc(b)}" ${loreFilter.includes(b) ? 'checked' : ''} /> ${esc(b)}
                                </label>
                            `).join('') : '<span class="gf-muted-sm">No SillyTavern lorebooks detected.</span>'}
                        </div>
                    </div>
                ` : ''}

                ${showNewClassForm ? `
                    <div class="gf-inspect-panel" id="gf-new-class-panel">
                        <div class="gf-card-title"><strong>✨ Create Custom Class</strong><button type="button" class="gf-btn-xs gf-new-class-cancel">Cancel</button></div>
                        <div class="gf-form-inline" style="margin-top:6px;">
                            <input id="gf-nc-name" class="gf-input" placeholder="Class name (e.g. Chronomancer)" style="width:180px;" />
                            <input id="gf-nc-brief" class="gf-input" placeholder="Concept / lore hint (optional)" style="flex:1;" />
                            <button type="button" class="gf-btn-xs gf-btn-primary gf-nc-compile">⚡ AI Compile & Add</button>
                            <button type="button" class="gf-btn-xs gf-nc-draft">Create Draft</button>
                        </div>
                    </div>
                ` : ''}

                ${editingCard ? renderInlineClassEditor(editingCard) : ''}

                ${inspected && inspectedCard ? `
                    <div class="gf-inspect-panel" id="gf-codex-inspect">
                        <div class="gf-card-title">
                            <span>👁 Inspecting: ${inspectedCard.locked ? '🔒 ' : ''}<strong>${esc(inspectedCard.name)}</strong> <span class="gf-badge">${esc(inspected.kind)}</span></span>
                            <div class="gf-chips" style="margin:0;">
                                <button type="button" class="gf-btn-xs gf-inspect-compile">↻ AI Compile</button>
                                <button type="button" class="gf-btn-xs gf-inspect-edit">✎ Edit Card</button>
                                ${inspected.kind !== 'reequip' ? '<button type="button" class="gf-btn-xs gf-inspect-pin">📌 Pin Ambition</button>' : ''}
                                <button type="button" class="gf-btn-xs ${inspectedGate?.allowed ? 'gf-btn-primary' : ''} gf-inspect-trans" ${inspectedGate?.allowed ? '' : `disabled title="${esc(inspectedGate?.reason || '')}"`}>${inspected.kind === 'reequip' ? 'Re-equip' : (inspectedGate?.allowed ? 'Transition' : '🔒 Locked')}</button>
                                <button type="button" class="gf-btn-xs gf-inspect-close">Close Preview</button>
                            </div>
                        </div>
                        <div class="gf-muted-sm" style="margin:4px 0;">${esc(inspectedCard.brief || '')}</div>
                        <div class="gf-chips" style="margin-bottom:6px;">
                            <span class="gf-chip">Hit Die: ${esc(inspectedCard.progression?.hitDie || 'd8')}</span>
                            <span class="gf-chip">Combat: ${esc(inspectedCard.progression?.combatTier || 'medium')}</span>
                            <span class="gf-chip">Row: ${esc(inspectedCard.progression?.preferredRow || 'front')}</span>
                            <span class="gf-chip">Stats: ${esc((inspectedCard.progression?.primaryStats || []).join(', ') || '—')}</span>
                            <span class="gf-chip">Saves: ${esc((inspectedCard.progression?.favoredSaves || []).join(', ') || '—')}</span>
                        </div>
                        ${renderTierCards(inspectedCard, null, true)}
                        ${inspectedCard.promotionSeeds?.length ? `
                            <div class="gf-muted-sm" style="margin-top:6px;">
                                <strong>Promotion Seeds:</strong> ${inspectedCard.promotionSeeds.map(p => `${esc(p.name)}${p.condition ? ` (${esc(p.condition)})` : ''}`).join(' · ')}
                            </div>
                        ` : ''}
                    </div>
                ` : ''}

                <div class="gf-card">
                    <div class="gf-card-title">
                        <span>${activeCard.locked ? '🔒 ' : ''}${esc(st.activeClassName)} <span class="gf-badge">${esc(st.tier.toUpperCase())}</span></span>
                        <div class="gf-chips" style="margin:0;">
                            <button type="button" class="gf-btn-xs gf-compile-active">↻ AI Compile</button>
                            <button type="button" class="gf-btn-xs gf-edit-active">✎ Edit Card</button>
                            <strong>${st.mastery}/100</strong>
                        </div>
                    </div>
                    <div class="gf-meter-track"><div class="gf-meter-fill" style="width:${st.mastery}%"></div></div>
                    ${st.capstonePending ? '<div style="margin-top:6px;"><button type="button" class="gf-btn-xs gf-btn-primary gf-complete-cap">★ Complete Capstone Trial (100/100)</button></div>' : ''}
                    ${st.forcedArc ? `<div class="gf-muted-sm" style="color:var(--gf-danger);">⚠ Forced Class Arc: ${esc(st.forcedArc.cause)}</div>` : ''}
                    ${renderTierCards(activeCard, st.tier, false)}
                </div>

                ${pendingConfirm ? `
                    <div class="gf-card" style="border-color:var(--gf-warn);">
                        <div>⚠ ${esc(pendingConfirm.warning)}</div>
                        <div class="gf-chips" style="margin-top:6px;">
                            <button type="button" class="gf-btn-xs gf-btn-primary gf-confirm-yes">Confirm Transition</button>
                            <button type="button" class="gf-btn-xs gf-confirm-no">Cancel</button>
                        </div>
                    </div>
                ` : ''}

                <div class="gf-section-label">Pinned Ambition</div>
                ${st.ambition ? `
                    <div class="gf-card">
                        <div class="gf-card-title">${esc(st.ambition.targetName)} <span class="gf-badge">${esc(st.ambition.status)}</span> <button type="button" class="gf-btn-xs gf-clear-amb">Clear</button></div>
                        ${(st.ambition.steps || []).map(step => `
                            <label class="gf-toggle-row"><input type="checkbox" class="gf-amb-step" data-id="${step.id}" ${step.done ? 'checked' : ''} /><span><span class="gf-badge">${esc(step.type || 'story')}</span> ${esc(step.label)}</span></label>
                        `).join('')}
                    </div>
                ` : `
                    <div class="gf-form-inline" style="margin-bottom:6px;">
                        <input id="gf-custom-amb-name" class="gf-input" placeholder="Pin custom class ambition (e.g. Dragon Knight)..." style="flex:1;" />
                        <button type="button" class="gf-btn-xs gf-btn-primary gf-pin-custom-amb">📌 Pin & AI Compile Steps</button>
                    </div>
                `}

                ${renderRosterBucket('Promotions', effectiveRoster.promotions, 'promotion')}
                ${renderRosterBucket('Hybrids', effectiveRoster.hybrids, 'hybrid')}
                ${renderRosterBucket('Discoverables', effectiveRoster.discoverables, 'discoverable')}

                ${pastClasses.length ? `
                    <div class="gf-section-label">Past Classes (${pastClasses.length})</div>
                    ${pastClasses.map(h => {
                        const gate = evaluateClassTransitionEligibility(st, { name: h.name, kind: 'reequip' }, { inCombat, sandboxBypass });
                        return `
                            <div class="gf-card">
                                <div class="gf-card-title">
                                    <span>${esc(h.name)} <span class="gf-badge">${h.mastery}/100${h.mastered ? ' ★' : ''}${h.suppressed ? ' (Suppressed)' : ''}</span></span>
                                    <div class="gf-chips" style="margin:0;">
                                        <button type="button" class="gf-btn-xs gf-past-preview" data-cid="${esc(h.classId)}" data-name="${esc(h.name)}">👁 Preview</button>
                                        <button type="button" class="gf-btn-xs ${gate.allowed ? 'gf-btn-primary' : ''} gf-past-reequip" data-name="${esc(h.name)}" ${gate.allowed ? '' : `disabled title="${esc(gate.reason)}"`}>Re-equip</button>
                                    </div>
                                </div>
                            </div>
                        `;
                    }).join('')}
                ` : ''}

                <div class="gf-section-label">Bounded Accuracy Class Bonuses (Caps: +2 Save / +3 Skill)</div>
                <div class="gf-chips">
                    ${Object.entries(loadout.saveBonuses).map(([k, v]) => `<span class="gf-chip">Save ${esc(k)} +${v}</span>`).join('')}
                    ${Object.entries(loadout.skillBonuses).map(([k, v]) => `<span class="gf-chip">Skill ${esc(k)} +${v}</span>`).join('')}
                    ${(!Object.keys(loadout.saveBonuses).length && !Object.keys(loadout.skillBonuses).length) ? '<span class="gf-muted-sm">None unlocked yet.</span>' : ''}
                </div>
            `;

            postBind = (root) => {
                root.querySelector('.gf-lore-toggle')?.addEventListener('click', () => { showLoreBar = !showLoreBar; render(); });
                root.querySelector('#gf-lore-en')?.addEventListener('change', (e) => {
                    updateScopedConfig('rpgCombat', runtime.getCharKey(), t => {
                        t.classSystem = { ...(t.classSystem || {}), lorebooksEnabled: e.target.checked };
                    });
                    render();
                });
                root.querySelector('.gf-lore-all')?.addEventListener('click', () => {
                    updateScopedConfig('rpgCombat', runtime.getCharKey(), t => {
                        t.classSystem = { ...(t.classSystem || {}), lorebookFilter: [], lorebooksEnabled: true };
                    });
                    render();
                });
                root.querySelectorAll('.gf-lore-pick').forEach(cb => cb.addEventListener('change', () => {
                    const selected = [...root.querySelectorAll('.gf-lore-pick:checked')].map(x => x.value);
                    updateScopedConfig('rpgCombat', runtime.getCharKey(), t => {
                        t.classSystem = { ...(t.classSystem || {}), lorebookFilter: selected, lorebooksEnabled: true };
                    });
                    render();
                }));

                root.querySelector('.gf-new-class-toggle')?.addEventListener('click', () => { showNewClassForm = !showNewClassForm; render(); });
                root.querySelector('.gf-new-class-cancel')?.addEventListener('click', () => { showNewClassForm = false; render(); });
                const finishNewClass = (card, note) => {
                    runtime.store.recordUserEdit('classSystem', { delta: { upsertCard: card, force: true }, summary: `Created class ${card.name}` });
                    runtime.store.recordUserEdit('classSystem', {
                        delta: { mergeDiscovery: { discoverables: [{ name: card.name, condition: `Custom class (${card.brief})`, brief: card.brief }] } },
                        summary: `Added ${card.name} to roster`,
                    });
                    showNewClassForm = false;
                    inspected = { classId: card.id, name: card.name, kind: 'discoverable', item: { name: card.name, status: 'ready' } };
                    setStatus(note);
                    render();
                };
                root.querySelector('.gf-nc-draft')?.addEventListener('click', () => {
                    const name = root.querySelector('#gf-nc-name')?.value.trim();
                    const brief = root.querySelector('#gf-nc-brief')?.value.trim() || '';
                    if (!name) return;
                    const card = buildFallbackClassCard(name, runtime.getActiveSchema());
                    if (brief) card.brief = brief;
                    card.source = 'manual';
                    finishNewClass(card, `Created custom class "${name}". Click ✎ Edit Card to customize tiers.`);
                    editingClassId = card.id;
                    render();
                });
                root.querySelector('.gf-nc-compile')?.addEventListener('click', async () => {
                    const name = root.querySelector('#gf-nc-name')?.value.trim();
                    const briefHint = root.querySelector('#gf-nc-brief')?.value.trim() || '';
                    if (!name) return;
                    setStatus(`AI-compiling custom class "${name}"...`);
                    render();
                    const res = await runtime.compileClassCard(name, { briefHint, force: true });
                    if (res?.card) finishNewClass(res.card, `Compiled "${res.card.name}"${res.fallback ? ' (offline fallback)' : ' (AI)'}.`);
                });

                root.querySelector('.gf-edit-active')?.addEventListener('click', () => { editingClassId = st.activeClassId; hideRichTooltip(); render(); });
                root.querySelector('.gf-inspect-edit')?.addEventListener('click', () => { if (inspected) { editingClassId = inspected.classId; hideRichTooltip(); render(); } });
                root.querySelector('.gf-ced-cancel')?.addEventListener('click', () => { editingClassId = null; render(); });
                root.querySelector('.gf-ced-save')?.addEventListener('click', () => {
                    if (!editingCard) return;
                    const updated = JSON.parse(JSON.stringify(editingCard));
                    updated.brief = root.querySelector('#ced-brief')?.value.trim() || updated.brief;
                    updated.progression = {
                        ...(updated.progression || {}),
                        combatTier: root.querySelector('#ced-tier')?.value || 'medium',
                        hitDie: root.querySelector('#ced-hd')?.value || 'd8',
                        preferredRow: root.querySelector('#ced-row')?.value || 'front',
                    };
                    updated.locked = Boolean(root.querySelector('#ced-lock')?.checked);
                    updated.source = 'manual';
                    updated.compiled = true;
                    if (updated.unlocks?.mastered) {
                        updated.unlocks.mastered.capstoneTrial = root.querySelector('#ced-trial')?.value.trim() || '';
                    }
                    for (const t of CLASS_MASTERY_TIERS) {
                        const nm = root.querySelector(`.ced-sk-name[data-tier="${t.id}"]`)?.value.trim();
                        const desc = root.querySelector(`.ced-sk-desc[data-tier="${t.id}"]`)?.value.trim();
                        const eff = root.querySelector(`.ced-sk-eff[data-tier="${t.id}"]`)?.value.trim();
                        updated.unlocks = updated.unlocks || {};
                        updated.unlocks[t.id] = updated.unlocks[t.id] || { skill: { id: `${updated.id}_${t.id}`, sourceClassId: updated.id } };
                        updated.unlocks[t.id].skill = {
                            ...(updated.unlocks[t.id].skill || {}),
                            name: nm || updated.unlocks[t.id].skill?.name || `${updated.name} ${t.label}`,
                            description: desc ?? '',
                            effect: eff ?? '',
                            sourceClassId: updated.id,
                        };
                    }
                    runtime.store.recordUserEdit('classSystem', { delta: { upsertCard: updated, force: true }, summary: `Edited class card ${updated.name}` });
                    runtime.syncClassToRpgSheet();
                    editingClassId = null;
                    setStatus(`Saved edits to "${updated.name}".`);
                    render();
                });

                root.querySelector('.gf-inspect-close')?.addEventListener('click', () => { inspected = null; editingClassId = null; hideRichTooltip(); render(); });
                root.querySelector('.gf-inspect-compile')?.addEventListener('click', async () => {
                    if (!inspected) return;
                    setStatus(`AI-compiling "${inspected.name}"...`);
                    render();
                    const res = await runtime.compileClassCard(inspected.name, { force: true });
                    if (res?.card) {
                        runtime.store.recordUserEdit('classSystem', { delta: { upsertCard: res.card, force: true }, summary: `Compiled ${inspected.name}` });
                        setStatus(`Compiled "${inspected.name}"${res.fallback ? ' (offline fallback)' : ' (AI)'}.`);
                        render();
                    }
                });
                const pinWithAiSteps = async (targetName, kind, condition = '') => {
                    setStatus(`Compiling Ambition steps for "${targetName}"...`);
                    render();
                    const stepRes = await runtime.compileAmbitionChecklist({ targetName, kind, condition });
                    const cardRes = await runtime.compileClassCard(targetName, { force: false });
                    if (cardRes?.card) {
                        runtime.store.recordUserEdit('classSystem', { delta: { upsertCard: cardRes.card }, summary: `Prepared ${targetName}` });
                    }
                    runtime.store.recordUserEdit('classSystem', {
                        delta: {
                            pinAmbition: {
                                targetName,
                                targetClassId: slugifyClass(targetName),
                                kind,
                                status: 'active',
                                steps: stepRes.steps,
                            },
                        },
                        summary: `Pinned Ambition: ${targetName}`,
                    });
                    setStatus(`Pinned Ambition "${targetName}" (${stepRes.steps.length} milestones).`);
                    render();
                };
                root.querySelector('.gf-inspect-pin')?.addEventListener('click', () => {
                    if (inspected) pinWithAiSteps(inspected.name, inspected.kind, inspected.item?.condition || '');
                });
                root.querySelector('.gf-pin-custom-amb')?.addEventListener('click', () => {
                    const targetName = root.querySelector('#gf-custom-amb-name')?.value.trim();
                    if (!targetName) return;
                    pinWithAiSteps(targetName, 'discoverable', '');
                });
                root.querySelector('.gf-inspect-trans')?.addEventListener('click', () => {
                    if (!inspected || !inspectedGate?.allowed) return;
                    if (inspectedGate.softWarning) {
                        pendingConfirm = { item: inspected.item || { name: inspected.name }, kind: inspected.kind, warning: inspectedGate.softWarning };
                        render();
                        return;
                    }
                    runtime.store.recordUserEdit('classSystem', { delta: { transition: { targetName: inspected.name, kind: inspected.kind } }, summary: `Class -> ${inspected.name}` });
                    inspected = null;
                    runtime.syncClassToRpgSheet();
                    render();
                });
                root.querySelectorAll('.gf-preview-btn').forEach(b => b.addEventListener('click', () => {
                    const bucket = b.dataset.kind === 'promotion' ? 'promotions' : b.dataset.kind === 'hybrid' ? 'hybrids' : 'discoverables';
                    const item = effectiveRoster[bucket][Number(b.dataset.idx)];
                    if (!item) return;
                    inspectClass({ name: item.name, classId: item.classId || slugifyClass(item.name), kind: b.dataset.kind, item });
                }));
                root.querySelectorAll('.gf-past-preview').forEach(b => b.addEventListener('click', () => {
                    inspectClass({ name: b.dataset.name, classId: b.dataset.cid, kind: 'reequip', item: { name: b.dataset.name } });
                }));
                root.querySelectorAll('.gf-past-reequip').forEach(b => b.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { transition: { targetName: b.dataset.name, kind: 'reequip' } }, summary: `Re-equipped ${b.dataset.name}` });
                    runtime.syncClassToRpgSheet();
                    render();
                }));
                root.querySelector('.gf-complete-cap')?.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { completeCapstone: true }, summary: 'Completed Capstone Trial' });
                    runtime.syncClassToRpgSheet();
                    render();
                });
                root.querySelector('.gf-discover-btn')?.addEventListener('click', async () => {
                    setStatus('Discovering lore-grounded classes...');
                    render();
                    const disc = await runtime.discoverClassesBroadly();
                    runtime.store.recordUserEdit('classSystem', { delta: { mergeDiscovery: disc }, summary: 'Broad class discovery' });
                    runtime.syncClassToRpgSheet();
                    setStatus(`Discovery complete (${disc.source || 'offline'}): found ${(disc.discoverables?.length || 0) + (disc.hybrids?.length || 0)} option(s).`);
                    render();
                });
                root.querySelector('.gf-compile-party')?.addEventListener('click', async () => {
                    setStatus('Compiling companion classes...');
                    render();
                    const res = await runtime.compilePartyCompanionClasses();
                    setStatus(`Compiled ${res.cards?.length || 0} companion class card(s).`);
                    render();
                });
                root.querySelector('.gf-compile-active')?.addEventListener('click', async () => {
                    setStatus(`AI-compiling "${st.activeClassName}"...`);
                    render();
                    const res = await runtime.compileClassCard(st.activeClassName, { force: true });
                    if (res?.card) {
                        runtime.store.recordUserEdit('classSystem', { delta: { upsertCard: res.card, force: true }, summary: `Compiled ${st.activeClassName}` });
                        runtime.syncClassToRpgSheet();
                        setStatus(`Compiled "${st.activeClassName}"${res.fallback ? ' (offline fallback)' : ' (AI)'}.`);
                        render();
                    }
                });
                root.querySelector('.gf-clear-amb')?.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { clearAmbition: true }, summary: 'Cleared Ambition' });
                    render();
                });
                root.querySelectorAll('.gf-amb-step').forEach(cb => cb.addEventListener('change', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { toggleAmbitionStep: cb.dataset.id }, summary: 'Updated Ambition step' });
                    render();
                }));
                root.querySelectorAll('.gf-pin-amb').forEach(b => b.addEventListener('click', () => {
                    const bucket = b.dataset.kind === 'promotion' ? 'promotions' : b.dataset.kind === 'hybrid' ? 'hybrids' : 'discoverables';
                    const item = effectiveRoster[bucket][Number(b.dataset.idx)];
                    if (item) pinWithAiSteps(item.name, b.dataset.kind, item.condition || '');
                }));
                root.querySelectorAll('.gf-trans-btn').forEach(b => b.addEventListener('click', () => {
                    const bucket = b.dataset.kind === 'promotion' ? 'promotions' : b.dataset.kind === 'hybrid' ? 'hybrids' : 'discoverables';
                    const item = effectiveRoster[bucket][Number(b.dataset.idx)];
                    if (!item) return;
                    const gate = evaluateClassTransitionEligibility(st, { ...item, kind: b.dataset.kind }, { inCombat, sandboxBypass });
                    if (!gate.allowed) return;
                    if (gate.softWarning) {
                        pendingConfirm = { item, kind: b.dataset.kind, warning: gate.softWarning };
                        render();
                        return;
                    }
                    runtime.store.recordUserEdit('classSystem', { delta: { transition: { targetName: item.name, kind: b.dataset.kind } }, summary: `Class -> ${item.name}` });
                    runtime.syncClassToRpgSheet();
                    render();
                }));
                root.querySelector('.gf-confirm-yes')?.addEventListener('click', () => {
                    const { item, kind } = pendingConfirm;
                    pendingConfirm = null;
                    runtime.store.recordUserEdit('classSystem', { delta: { transition: { targetName: item.name, kind } }, summary: `Class -> ${item.name}` });
                    runtime.syncClassToRpgSheet();
                    render();
                });
                root.querySelector('.gf-confirm-no')?.addEventListener('click', () => { pendingConfirm = null; render(); });
            };
        }

        backdrop.innerHTML = `
            <div class="gf-modal gf-combat-modal">
                <div class="gf-modal-header">
                    <strong>📜 Class & Skill Codex ${sandboxBypass ? '<span class="gf-badge" style="color:var(--gf-warn);">Sandbox Bypass ON</span>' : ''}</strong>
                    <div class="gf-header-right">
                        <div class="gf-subtabs" style="margin:0;">
                            <button type="button" class="gf-btn-xs ${activeTab === 'classes' ? 'gf-btn-primary' : ''} gf-codex-tab" data-tab="classes">📜 Classes (${classCount})</button>
                            <button type="button" class="gf-btn-xs ${activeTab === 'skills' ? 'gf-btn-primary' : ''} gf-codex-tab" data-tab="skills">⚡ Skill Codex (${skillCount})</button>
                            <button type="button" class="gf-btn-xs ${activeTab === 'sync' ? 'gf-btn-primary' : ''} gf-codex-tab" data-tab="sync">📦 JSON / Lorebook</button>
                        </div>
                        <button type="button" class="gf-icon-btn gf-codex-close">✕</button>
                    </div>
                </div>
                <div class="gf-modal-body">
                    ${statusMsg ? `<div class="gf-card" style="border-color:var(--gf-accent);padding:6px 10px;margin-bottom:8px;"><span>ℹ ${esc(statusMsg)}</span></div>` : ''}
                    ${bodyHtml}
                </div>
            </div>
        `;

        backdrop.querySelector('.gf-codex-close').addEventListener('click', () => { hideRichTooltip(); backdrop.remove(); });
        backdrop.querySelectorAll('.gf-codex-tab').forEach(b => b.addEventListener('click', () => {
            activeTab = b.dataset.tab;
            hideRichTooltip();
            render();
        }));
        postBind?.(backdrop);
    }

    document.body.appendChild(backdrop);
    render();
}

export function createFloatingClassWidget(runtime) {
    let el = null;
    let collapsed = Boolean(loadUiGeometry('class_widget_collapsed', false));

    function render() {
        const cfg = runtime.getConfig();
        const show = cfg.enabled && cfg.modules?.classSystem && cfg.classSystem?.floatingWidget;
        if (!show) {
            if (el) el.style.display = 'none';
            return;
        }
        if (!el) {
            el = document.createElement('div');
            el.id = 'gf-class-widget';
            el.className = 'gf-class-widget';
            const geom = loadUiGeometry('class_widget_pos', { left: 18, top: 84 });
            el.style.left = `${geom.left}px`;
            el.style.top = `${geom.top}px`;
            document.body.appendChild(el);
        }
        el.style.display = 'block';
        const st = runtime.store.getState('classSystem')?.state;
        if (!st) return;
        const ready = st.capstonePending || st.ambition?.status === 'ready';

        el.innerHTML = `
            <div class="gf-cw-header">
                <span>${ready ? '<span class="gf-pulse-dot"></span>' : ''}<strong>${esc(st.activeClassName)}</strong> <span class="gf-badge">${esc(st.tier)}</span></span>
                <div>
                    <button type="button" class="gf-icon-btn gf-cw-col">${collapsed ? '▸' : '▾'}</button>
                    <button type="button" class="gf-icon-btn gf-cw-codex" title="Open Class & Skill Codex">📜</button>
                </div>
            </div>
            ${collapsed ? '' : `
                <div class="gf-cw-body">
                    <div class="gf-meter-label"><span>Mastery</span><span>${st.mastery}/100</span></div>
                    <div class="gf-meter-track"><div class="gf-meter-fill" style="width:${st.mastery}%"></div></div>
                    ${st.ambition ? `<div class="gf-muted-sm">Ambition: ${esc(st.ambition.targetName)} (${esc(st.ambition.status)})</div>` : ''}
                </div>
            `}
        `;
        el.querySelector('.gf-cw-col').addEventListener('click', () => {
            collapsed = !collapsed;
            saveUiGeometry('class_widget_collapsed', collapsed);
            render();
        });
        el.querySelector('.gf-cw-codex').addEventListener('click', () => openClassCodexModal(runtime));
    }

    return { render };
}
