/**
 * Unified Class & Skill Codex Modal (#gf-class-codex), Standalone Draggable Floating Class Mini-Widget (#gf-class-widget),
 * and Narrative Toast Notification Stack (.gf-toast-stack).
 * Tabs:
 * 1. Classes (Lorebook Injection Bar, Active/Inspected Preview + Inline Card Editor, Create Custom Class, AI Ambition Compiler, Roster & Past Classes)
 * 2. Skill Codex (Visual Search/Filter, Create/Edit Custom Skill, AI Skill Compiler, Scan Sheet/Classes, Lock/Delete)
 * 3. JSON / Lorebook (Bidirectional ST Lorebook Mirror & Hydration, Raw JSON Import/Export)
 */

import { CLASS_MASTERY_TIERS } from '../core/class-system/constants.js';
import { describeFormDuration, normalizeFormDuration } from '../core/rulesets/skill-registry.js';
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
import { buildFallbackTransformationForm, evaluateRaceTransitionEligibility, slugifyRace, buildRaceDraft, raceCardStatus } from '../core/class-system/races.js';

const RACE_STATUS_BADGE = {
    draft: { label: 'Draft', title: 'Not compiled yet; compiling in the background.', color: 'var(--gf-warn, #d9a441)' },
    placeholder: { label: 'Placeholder', title: 'The AI compile failed; these are generic offline traits. Use ↻ Compile to retry.', color: 'var(--gf-danger)' },
    manual: { label: 'Manual', title: 'Edited by hand.', color: 'var(--gf-accent)' },
    compiled: { label: 'Compiled', title: 'Compiled by the AI.', color: 'var(--gf-good)' },
};

function raceStatusBadge(card, reason = '') {
    const st = RACE_STATUS_BADGE[raceCardStatus(card)];
    if (!st) return '';
    const title = reason ? `${st.title} Last failure: ${reason}` : st.title;
    return `<span class="gf-badge" style="color:${st.color};border-color:${st.color};" title="${esc(title)}">${st.label}</span>`;
}

/** Status line after a compile, with the fallback reason when there is one. */
function compileStatusText(kind, name, res) {
    if (!res) return `${kind} "${name}": no result.`;
    const src = (res.groundingSources || []).length ? ` Grounded in: ${res.groundingSources.slice(0, 5).join(', ')}${res.groundingSources.length > 5 ? '…' : ''}.` : '';
    if (res.fallback) return `${kind} "${name}" fell back to placeholder traits: ${res.reason || 'unknown error'}.${src}`;
    const warn = (res.warnings || []).length ? ` (${res.warnings.join(' ')})` : '';
    return `Compiled ${kind} "${name}" with the AI${warn}.${src}`;
}

function renderHooksDrawer(ambition, { isLineage = false } = {}) {
    if (!ambition) return '';
    const allHooks = [];
    for (const st of ambition.steps || []) {
        for (const h of st.hooks || []) {
            allHooks.push({ ...h, stepId: st.id, stepLabel: st.label });
        }
    }
    for (const h of ambition.hooks || []) {
        allHooks.push({ ...h, stepId: '', stepLabel: 'General' });
    }
    const activeCount = allHooks.filter(h => h.status === 'active').length;
    const resolvedCount = allHooks.filter(h => h.status === 'resolved').length;
    const closedCount = allHooks.filter(h => h.status === 'closed').length;
    const clsPrefix = isLineage ? 'gf-lin-hook' : 'gf-amb-hook';
    return `
        <details class="gf-cs-hooks-drawer" style="margin-top:6px;">
            <summary class="gf-muted-sm" style="cursor:pointer;"><i class="fa-solid fa-user-secret" aria-hidden="true"></i> Planted Hooks (Spoiler) — ${activeCount} active · ${resolvedCount} resolved · ${closedCount} closed</summary>
            <div style="margin-top:6px;display:flex;flex-direction:column;gap:4px;">
                ${allHooks.length ? allHooks.map(h => `
                    <div class="gf-card" style="padding:5px 8px;margin:0;">
                        <div class="gf-card-title" style="font-size:11px;">
                            <span><span class="gf-badge">${esc(h.status)}</span> ${h.stepId ? `<span class="gf-badge">[${esc(h.stepId)}]</span>` : ''} ${esc(h.summary)}</span>
                            <div class="gf-chips" style="margin:0;">
                                ${h.status === 'active' ? `<button type="button" class="gf-btn-xs ${clsPrefix}-close" data-hid="${esc(h.id)}" data-sid="${esc(h.stepId)}">Close</button>` : ''}
                                <button type="button" class="gf-btn-xs ${clsPrefix}-rm" data-hid="${esc(h.id)}" data-sid="${esc(h.stepId)}">Remove</button>
                            </div>
                        </div>
                        ${h.closedReason ? `<div class="gf-muted-sm">Reason: ${esc(h.closedReason)}</div>` : ''}
                    </div>
                `).join('') : '<div class="gf-muted-sm">No hidden leads planted yet.</div>'}
            </div>
        </details>
    `;
}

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
                <strong><i class="fa-solid fa-pen" aria-hidden="true"></i> Editing Class Card: ${esc(card.name)}</strong>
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
            <label class="gf-toggle-row" style="margin-top:4px;"><input type="checkbox" id="ced-lock" ${card.locked ? 'checked' : ''} /><span><i class="fa-solid fa-lock" aria-hidden="true"></i> Lock Class Card (protect manual edits from auto-recompile)</span></label>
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
        const hasAction = Boolean(t.actionLabel && typeof t.onAction === 'function');
        el.className = `gf-toast gf-toast-${t.level || 'info'}${hasAction ? ' gf-toast-action' : ''}`;
        const span = document.createElement('span');
        span.textContent = t.text || '';
        el.appendChild(span);
        if (hasAction) {
            const btnWrap = document.createElement('span');
            const actBtn = document.createElement('button');
            actBtn.type = 'button';
            actBtn.className = 'gf-btn-xs gf-btn-primary';
            actBtn.textContent = t.actionLabel;
            actBtn.addEventListener('click', () => {
                el.remove();
                t.onAction();
            });
            const dimBtn = document.createElement('button');
            dimBtn.type = 'button';
            dimBtn.className = 'gf-icon-btn';
            dimBtn.title = 'Dismiss';
            dimBtn.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
            dimBtn.addEventListener('click', () => el.remove());
            btnWrap.append(actBtn, dimBtn);
            el.appendChild(btnWrap);
        }
        stack.appendChild(el);
        setTimeout(() => el.remove(), hasAction ? 15000 : 5000);
    }
}

export function openClassCodexModal(runtime, { initialTab = 'classes' } = {}) {
    let existing = document.getElementById('gf-class-codex');
    if (existing) existing.remove();

    const backdrop = document.createElement('div');
    backdrop.id = 'gf-class-codex';
    backdrop.className = 'gf-modal-backdrop';

    let activeTab = initialTab; // 'classes' | 'lineage' | 'races' | 'skills' | 'sync'
    let selectedCharId = ''; // '' = PC, else companion id
    let pendingConfirm = null;
    let inspected = null; // { classId, name, kind, item }
    let editingClassId = null;
    let showNewClassForm = false;
    let showLoreBar = false;
    let statusMsg = '';
    const skillTabState = { skillQuery: '', skillFilter: 'all', editingSkill: null };

    const setStatus = (msg) => { statusMsg = String(msg || ''); };
    // Seed races from sheet species and compile Drafts in the background; re-render when one lands.
    runtime.raceDrafts?.run()?.then?.((res) => { if (res?.compiled && document.getElementById('gf-class-codex')) render(); });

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
        const raceCount = Object.keys(skillReg.races || {}).length;
        const formCount = Object.keys(skillReg.forms || {}).length;
        const classCount = Object.keys(codex).length;
        const sandboxBypass = Boolean(cfg.classSystem?.sandboxBypass);
        const racesEnabled = Boolean(cfg.classSystem?.racesEnabled);
        const evolutionsEnabled = racesEnabled && Boolean(cfg.classSystem?.raceEvolutionsEnabled);
        const transformationsEnabled = racesEnabled && Boolean(cfg.classSystem?.transformationsEnabled);
        const trackCompanions = Boolean(cfg.classSystem?.trackCompanions);
        const companions = Object.values(st.companions || {});
        const showSwitcher = trackCompanions || companions.length > 0;
        if (selectedCharId && !st.companions?.[selectedCharId]) selectedCharId = '';
        const subject = selectedCharId ? st.companions[selectedCharId] : st;
        const pcName = runtime.store.getState('rpgSheet')?.pc?.name || 'PC';

        const switcherHtml = showSwitcher ? `
            <div class="gf-cs-char-switcher gf-chips" style="margin-bottom:8px;">
                <button type="button" class="gf-btn-xs ${!selectedCharId ? 'gf-btn-primary' : ''} gf-cs-pick-char" data-cid=""><i class="fa-solid fa-user" aria-hidden="true"></i> ${esc(pcName)}</button>
                ${companions.map(c => `<button type="button" class="gf-btn-xs ${selectedCharId === c.id ? 'gf-btn-primary' : ''} gf-cs-pick-char" data-cid="${esc(c.id)}">${c.role === 'party' ? '🛡' : '👥'} ${esc(c.name)}${c.paused ? ' (Paused)' : ''}</button>`).join('')}
            </div>
            ${selectedCharId ? `
                <div class="gf-cs-companion-bar gf-card" style="padding:6px 10px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;">
                    <span><strong>${esc(subject.name)}</strong> <span class="gf-badge">${esc(subject.role || 'npc')}</span> ${subject.paused ? '<span class="gf-badge" style="color:var(--gf-warn);">Paused</span>' : ''}</span>
                    <div class="gf-chips" style="margin:0;">
                        <button type="button" class="gf-btn-xs gf-cs-comp-pause">${subject.paused ? '▶ Resume Tracking' : '⏸ Pause Tracking'}</button>
                        <button type="button" class="gf-btn-xs gf-cs-comp-rm"><i class="fa-solid fa-trash-can" aria-hidden="true"></i> Remove</button>
                    </div>
                </div>
            ` : ''}
        ` : '';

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
        } else if (activeTab === 'lineage' && racesEnabled) {
            const racesMap = skillReg.races || {};
            const formsMap = skillReg.forms || {};
            const activeRaceCard = subject.raceId ? (racesMap[subject.raceId] || null) : null;
            const activeRaceStatus = raceCardStatus(activeRaceCard);
            const evolutions = subject.raceRoster?.evolutions || [];
            const transforms = subject.raceRoster?.transformations || [];
            const formCardFor = (t) => skillReg.forms?.[t.formId || slugifyRace(t.name)]
                || Object.values(skillReg.forms || {}).find(f => String(f?.name || '').toLowerCase() === String(t.name || '').toLowerCase());
            const pastRaces = Object.values(subject.raceHistory || {}).filter(h => h && h.raceId !== subject.raceId);
            const inCombat = Boolean(runtime.getActiveCombat());

            bodyHtml = `
                ${switcherHtml}
                <div class="gf-card">
                    <div class="gf-card-title">
                        <span><i class="fa-solid fa-dna" aria-hidden="true"></i> Active Race: <strong>${esc(subject.raceName || 'Unset')}</strong> ${subject.raceName ? raceStatusBadge(activeRaceCard, runtime.raceDrafts?.reasonFor(subject.raceId)) : ''} ${subject.bloodlineAwakened ? '<span class="gf-badge" style="color:var(--gf-good);">Bloodline Awakened</span>' : ''}</span>
                        <div class="gf-chips" style="margin:0;">
                            <input id="gf-lin-race-inp" class="gf-input" placeholder="Set race name..." value="${esc(subject.raceName || '')}" style="width:140px;" />
                            <button type="button" class="gf-btn-xs gf-btn-primary gf-lin-set-race">Set</button>
                            ${subject.raceName ? '<button type="button" class="gf-btn-xs gf-lin-compile-race"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i> AI Compile</button>' : ''}
                            ${subject.raceName && !subject.bloodlineAwakened ? '<button type="button" class="gf-btn-xs gf-lin-awaken"><i class="fa-solid fa-star" aria-hidden="true"></i> Awaken Bloodline</button>' : ''}
                        </div>
                    </div>
                    ${subject.forcedRaceArc ? `<div class="gf-muted-sm" style="color:var(--gf-danger);margin-top:4px;"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> Forced Race Arc: ${esc(subject.forcedRaceArc.raceName)} (${esc(subject.forcedRaceArc.cause)})</div>` : ''}
                    ${subject.raceName && (activeRaceStatus === 'draft' || activeRaceStatus === 'missing') ? `
                        <div class="gf-muted-sm" style="margin-top:4px;">Racial traits and skills appear once the Race Card is compiled${runtime.raceDrafts?.isRunning() ? ' (compiling now…)' : '. Use ↻ AI Compile to do it now'}.</div>
                    ` : activeRaceCard ? `
                        <div class="gf-muted-sm" style="margin-top:4px;">${esc(activeRaceCard.brief || '')}</div>
                        ${activeRaceCard.traits?.summary ? `<div class="gf-muted-sm"><strong>Traits:</strong> ${esc(activeRaceCard.traits.summary)}</div>` : ''}
                        <div class="gf-chips" style="margin-top:4px;">
                            ${(activeRaceCard.innateSkills || []).map(sk => `<span class="gf-chip">${esc(sk.name)}</span>`).join('')}
                            ${activeRaceCard.awakened?.skill ? `<span class="gf-chip" style="border-color:var(--gf-good);"><i class="fa-solid fa-star" aria-hidden="true"></i> ${esc(activeRaceCard.awakened.skill.name)} (Lv.${activeRaceCard.awakened.minLevel || 5})</span>` : ''}
                        </div>
                    ` : '<div class="gf-muted-sm" style="margin-top:4px;">Set a race above to attach canonical racial traits and skills.</div>'}
                </div>

                ${transformationsEnabled ? `
                    <div class="gf-section-label">Transformations &amp; Alternate Forms</div>
                    ${subject.activeFormName ? `
                        <div class="gf-card" style="border-color:var(--gf-accent);">
                            <div class="gf-card-title"><span><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Active Form: <strong>${esc(subject.activeFormName)}</strong></span><button type="button" class="gf-btn-xs gf-lin-revert-form">Revert Form</button></div>
                        </div>
                    ` : ''}
                    <div class="gf-toolbar">
                        <button type="button" class="gf-btn-xs gf-lin-discover"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i> Discover Evolutions &amp; Forms</button>
                    </div>
                    ${transforms.length ? transforms.map(t => `
                        <div class="gf-card">
                            <div class="gf-card-title">
                                <span>${esc(t.name)} <span class="gf-badge">${t.replaceSkills ? 'Full-Shift' : 'Additive Aspect'}</span> <span class="gf-badge">${esc(describeFormDuration(formCardFor(t)?.duration))}</span> <span class="gf-badge">${esc(t.status || 'available')}</span></span>
                                ${(() => {
                                    const combatOnly = normalizeFormDuration(formCardFor(t)?.duration).mode !== 'toggle';
                                    const blocked = combatOnly && !runtime.getActiveCombat?.() && subject.activeFormName !== t.name;
                                    return `<button type="button" class="gf-btn-xs gf-btn-primary gf-lin-shift" data-name="${esc(t.name)}" ${blocked ? 'disabled title="This form can only be entered during combat (use the combat board)."' : ''}>${subject.activeFormName === t.name ? 'Active' : 'Shift'}</button>`;
                                })()}
                            </div>
                            ${t.condition ? `<div class="gf-muted-sm">Condition: ${esc(t.condition)}</div>` : ''}
                        </div>
                    `).join('') : '<div class="gf-muted-sm">No transformations discovered yet.</div>'}
                ` : ''}

                ${evolutionsEnabled ? `
                    <div class="gf-section-label">Lineage Ambition</div>
                    ${subject.raceAmbition ? `
                        <div class="gf-card">
                            <div class="gf-card-title">${esc(subject.raceAmbition.targetName)} <span class="gf-badge">${esc(subject.raceAmbition.status)}</span> <button type="button" class="gf-btn-xs gf-lin-clear-amb">Clear</button></div>
                            ${(subject.raceAmbition.steps || []).map(step => `
                                <label class="gf-toggle-row"><input type="checkbox" class="gf-lin-step" data-id="${esc(step.id)}" ${step.done ? 'checked' : ''} /><span><span class="gf-badge">${esc(step.type || 'story')}</span> ${esc(step.label)}</span></label>
                            `).join('')}
                            ${renderHooksDrawer(subject.raceAmbition, { isLineage: true })}
                        </div>
                    ` : `
                        <div class="gf-form-inline" style="margin-bottom:6px;">
                            <input id="gf-lin-amb-inp" class="gf-input" placeholder="Pin lineage ambition (evolution or form)..." style="flex:1;" />
                            <button type="button" class="gf-btn-xs gf-btn-primary gf-lin-pin-amb"><i class="fa-solid fa-thumbtack" aria-hidden="true"></i> Pin Lineage Goal</button>
                        </div>
                    `}
                    <div class="gf-section-label">Racial Evolutions (${evolutions.length})</div>
                    ${evolutions.length ? evolutions.map(e => {
                        const gate = evaluateRaceTransitionEligibility(subject, { ...e, kind: 'evolution' }, { inCombat, sandboxBypass });
                        return `
                            <div class="gf-card">
                                <div class="gf-card-title">
                                    <span>${esc(e.name)} <span class="gf-badge">${esc(e.status || 'available')}</span></span>
                                    <div class="gf-chips" style="margin:0;">
                                        <button type="button" class="gf-btn-xs gf-lin-pin-evo" data-name="${esc(e.name)}" data-cond="${esc(e.condition || '')}"><i class="fa-solid fa-thumbtack" aria-hidden="true"></i> Pin</button>
                                        <button type="button" class="gf-btn-xs ${gate.allowed ? 'gf-btn-primary' : ''} gf-lin-evolve" data-name="${esc(e.name)}" ${gate.allowed ? '' : `disabled title="${esc(gate.reason)}"`}>${gate.allowed ? 'Evolve' : '🔒 Locked'}</button>
                                    </div>
                                </div>
                                ${e.condition ? `<div class="gf-muted-sm">Condition: ${esc(e.condition)}</div>` : ''}
                            </div>
                        `;
                    }).join('') : '<div class="gf-muted-sm">No evolution paths discovered yet.</div>'}
                ` : ''}

                ${pastRaces.length ? `
                    <div class="gf-section-label">Lineage History (${pastRaces.length})</div>
                    ${pastRaces.map(h => `
                        <div class="gf-card">
                            <div class="gf-card-title">
                                <span>${esc(h.name)} ${h.reclaimLocked ? '<span class="gf-badge" style="color:var(--gf-danger);">Sealed</span>' : ''}</span>
                                <button type="button" class="gf-btn-xs gf-lin-reclaim" data-name="${esc(h.name)}" ${h.reclaimLocked && !sandboxBypass ? 'disabled' : ''}>Reclaim</button>
                            </div>
                        </div>
                    `).join('')}
                ` : ''}
            `;

            postBind = (root) => {
                const targetOpt = selectedCharId ? { targetCompanionId: selectedCharId } : {};
                root.querySelector('.gf-lin-set-race')?.addEventListener('click', () => {
                    const rn = root.querySelector('#gf-lin-race-inp')?.value.trim();
                    if (!rn) return;
                    runtime.store.recordUserEdit('classSystem', { delta: { ...targetOpt, raceAction: { type: 'setRace', raceName: rn } }, summary: `Set race ${rn}` });
                    if (!skillReg.races?.[slugifyRace(rn)]) {
                        const ownerName = subject.name || runtime.store.getState('rpgSheet')?.pc?.name || 'Player';
                        const draft = buildRaceDraft(rn, { owners: [{ type: 'character', name: ownerName }] });
                        if (draft) runtime.store.recordUserEdit('skills', { delta: { upsertRace: draft, force: false }, summary: `Draft race ${rn}` });
                        setStatus(`Set race "${rn}". Its Race Card is compiling in the background.`);
                        runtime.raceDrafts?.compileDrafts().then(() => render()).catch(() => {});
                    } else {
                        setStatus(`Set race "${rn}".`);
                    }
                    runtime.syncClassToRpgSheet();
                    render();
                });
                root.querySelector('.gf-lin-compile-race')?.addEventListener('click', async () => {
                    if (!subject.raceName) return;
                    setStatus(`AI-compiling Race Card "${subject.raceName}"...`);
                    render();
                    const res = await runtime.compileRaceCard(subject.raceName, { force: true, ownerNames: [subject.name].filter(Boolean) });
                    if (res?.raceCard) {
                        runtime.store.recordUserEdit('skills', { delta: { upsertRace: res.raceCard, force: true }, summary: `Compiled race ${res.raceCard.name}` });
                        runtime.raceDrafts?.noteReason(res.raceCard.id, res.fallback ? res.reason : '');
                        runtime.syncClassToRpgSheet();
                    }
                    setStatus(compileStatusText('Race Card', subject.raceName, res));
                    render();
                });
                root.querySelector('.gf-lin-awaken')?.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...targetOpt, raceAction: { type: 'awakenBloodline', raceName: subject.raceName } }, summary: 'Awakened Bloodline' });
                    runtime.syncClassToRpgSheet();
                    render();
                });
                root.querySelector('.gf-lin-revert-form')?.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...targetOpt, raceAction: { type: 'clearForm' } }, summary: 'Reverted form' });
                    runtime.syncClassToRpgSheet();
                    render();
                });
                root.querySelectorAll('.gf-lin-shift').forEach(b => b.addEventListener('click', () => {
                    const fn = b.dataset.name;
                    if (!skillReg.forms?.[slugifyRace(fn)]) {
                        runtime.store.recordUserEdit('skills', { delta: { upsertForm: buildFallbackTransformationForm(fn) }, summary: `Seeded form ${fn}` });
                    }
                    runtime.store.recordUserEdit('classSystem', { delta: { ...targetOpt, raceAction: { type: 'activateForm', formName: fn } }, summary: `Shifted into ${fn}` });
                    runtime.syncClassToRpgSheet();
                    render();
                }));
                root.querySelector('.gf-lin-discover')?.addEventListener('click', async () => {
                    setStatus('Discovering evolutions & transformation forms...');
                    render();
                    const res = await runtime.discoverRaceOptions({ raceName: subject.raceName });
                    runtime.store.recordUserEdit('classSystem', { delta: { ...targetOpt, raceAction: { type: 'mergeRaceDiscovery', evolutions: res.evolutions, transformations: res.transformations } }, summary: 'Discovered lineage options' });
                    setStatus(`Discovered ${(res.evolutions || []).length} evolution(s) and ${(res.transformations || []).length} form(s)${res.source === 'offline' ? ` from offline rules (AI discovery failed: ${res.reason || 'unknown error'})` : ''}.`);
                    render();
                });
                root.querySelector('.gf-lin-pin-amb')?.addEventListener('click', () => {
                    const tn = root.querySelector('#gf-lin-amb-inp')?.value.trim();
                    if (!tn) return;
                    runtime.store.recordUserEdit('classSystem', { delta: { ...targetOpt, raceAction: { type: 'pinLineageAmbition', targetName: tn } }, summary: `Pinned lineage ${tn}` });
                    render();
                });
                root.querySelectorAll('.gf-lin-pin-evo').forEach(b => b.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...targetOpt, raceAction: { type: 'pinLineageAmbition', targetName: b.dataset.name, kind: 'evolution', condition: b.dataset.cond } }, summary: `Pinned ${b.dataset.name}` });
                    render();
                }));
                root.querySelector('.gf-lin-clear-amb')?.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...targetOpt, raceAction: { type: 'clearLineageAmbition' } }, summary: 'Cleared lineage ambition' });
                    render();
                });
                root.querySelectorAll('.gf-lin-step').forEach(cb => cb.addEventListener('change', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...targetOpt, raceAction: { type: 'toggleLineageStep', stepId: cb.dataset.id } }, summary: 'Toggled lineage step' });
                    render();
                }));
                root.querySelectorAll('.gf-lin-hook-close').forEach(b => b.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...targetOpt, raceAction: { type: 'closeLineageHook', hookId: b.dataset.hid, stepId: b.dataset.sid } }, summary: 'Closed lineage hook' });
                    render();
                }));
                root.querySelectorAll('.gf-lin-hook-rm').forEach(b => b.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...targetOpt, raceAction: { type: 'removeLineageHook', hookId: b.dataset.hid, stepId: b.dataset.sid } }, summary: 'Removed lineage hook' });
                    render();
                }));
                root.querySelectorAll('.gf-lin-evolve').forEach(b => b.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...targetOpt, raceAction: { type: 'evolveRace', newRace: b.dataset.name } }, summary: `Evolved -> ${b.dataset.name}` });
                    runtime.syncClassToRpgSheet();
                    render();
                }));
                root.querySelectorAll('.gf-lin-reclaim').forEach(b => b.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...targetOpt, raceAction: { type: 'reclaimRace', raceName: b.dataset.name } }, summary: `Reclaimed ${b.dataset.name}` });
                    runtime.syncClassToRpgSheet();
                    render();
                }));
            };
        } else if (activeTab === 'races' && racesEnabled) {
            const raceList = Object.values(skillReg.races || {});
            const formList = Object.values(skillReg.forms || {});
            bodyHtml = `
                <div class="gf-form-inline" style="margin-bottom:8px;">
                    <input id="gf-enc-race-name" class="gf-input" placeholder="Add & compile canonical race (e.g. High Elf)..." style="flex:1;" />
                    <button type="button" class="gf-btn-xs gf-btn-primary gf-enc-add-race"><i class="fa-solid fa-bolt" aria-hidden="true"></i> Add &amp; Compile Race</button>
                </div>
                <div class="gf-section-label">Canonical World Races (${raceList.length})</div>
                ${raceList.length ? raceList.map(r => `
                    <div class="gf-card">
                        <div class="gf-card-title">
                            <span>${r.locked ? '🔒 ' : ''}<strong>${esc(r.name)}</strong> <span class="gf-badge">${esc(r.kind || 'base')}</span> ${raceStatusBadge(r, runtime.raceDrafts?.reasonFor(r.id))}</span>
                            <div class="gf-chips" style="margin:0;">
                                <button type="button" class="gf-btn-xs gf-enc-assign-race" data-name="${esc(r.name)}">Assign</button>
                                <button type="button" class="gf-btn-xs gf-enc-compile-race" data-name="${esc(r.name)}"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i> Compile</button>
                                <button type="button" class="gf-btn-xs gf-enc-del-race" data-id="${esc(r.id)}"><i class="fa-solid fa-trash-can" aria-hidden="true"></i></button>
                            </div>
                        </div>
                        <div class="gf-muted-sm">${esc(r.brief || r.traits?.summary || (raceCardStatus(r) === 'draft' ? 'Awaiting compile.' : ''))}${(r.owners || []).length ? ` <span class="gf-muted-sm">· ${esc(r.owners.map(o => o.name).join(', '))}</span>` : ''}</div>
                    </div>
                `).join('') : '<div class="gf-empty">No canonical races yet.</div>'}

                <div class="gf-form-inline" style="margin:10px 0 8px;">
                    <input id="gf-enc-form-name" class="gf-input" placeholder="Add & compile form (e.g. Dragon Aspect)..." style="flex:1;" />
                    <label class="gf-chip" style="cursor:pointer;"><input type="checkbox" id="gf-enc-form-full" /> Full-Shift</label>
                    <button type="button" class="gf-btn-xs gf-btn-primary gf-enc-add-form"><i class="fa-solid fa-bolt" aria-hidden="true"></i> Add &amp; Compile Form</button>
                </div>
                <div class="gf-section-label">Transformation Forms (${formList.length})</div>
                ${formList.length ? formList.map(f => `
                    <div class="gf-card">
                        <div class="gf-card-title">
                            <span><strong>${esc(f.name)}</strong> <span class="gf-badge">${f.replaceSkills ? 'Full-Shift' : 'Additive Aspect'}</span></span>
                            <div class="gf-chips" style="margin:0;">
                                <select class="gf-input gf-enc-form-duration" data-id="${esc(f.id)}" title="How long the form lasts" style="width:auto;">
                                    ${[['toggle', 'At will (stays after combat)'], ['combat', 'Combat only'], ['rounds', 'Set number of rounds']].map(([v, l]) => `<option value="${v}" ${normalizeFormDuration(f.duration).mode === v ? 'selected' : ''}>${l}</option>`).join('')}
                                </select>
                                ${normalizeFormDuration(f.duration).mode === 'rounds' ? `<input type="number" class="gf-input gf-enc-form-rounds" data-id="${esc(f.id)}" min="1" max="20" value="${normalizeFormDuration(f.duration).rounds}" style="width:56px;" title="Rounds" />` : ''}
                                <button type="button" class="gf-btn-xs gf-enc-activate-form" data-name="${esc(f.name)}">Activate</button>
                                <button type="button" class="gf-btn-xs gf-enc-del-form" data-id="${esc(f.id)}"><i class="fa-solid fa-trash-can" aria-hidden="true"></i></button>
                            </div>
                        </div>
                        <div class="gf-muted-sm">${esc(f.brief || '')}</div>
                    </div>
                `).join('') : '<div class="gf-empty">No transformation forms compiled yet.</div>'}
            `;
            postBind = (root) => {
                root.querySelector('.gf-enc-add-race')?.addEventListener('click', async () => {
                    const rn = root.querySelector('#gf-enc-race-name')?.value.trim();
                    if (!rn) return;
                    setStatus(`Compiling race "${rn}"...`);
                    render();
                    const res = await runtime.compileRaceCard(rn, { force: true });
                    if (res?.raceCard) {
                        runtime.store.recordUserEdit('skills', { delta: { upsertRace: res.raceCard, force: true }, summary: `Added race ${rn}` });
                        runtime.raceDrafts?.noteReason(res.raceCard.id, res.fallback ? res.reason : '');
                    }
                    setStatus(compileStatusText('Race Card', rn, res));
                    render();
                });
                root.querySelectorAll('.gf-enc-assign-race').forEach(b => b.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...(selectedCharId ? { targetCompanionId: selectedCharId } : {}), raceAction: { type: 'setRace', raceName: b.dataset.name } }, summary: `Assigned race ${b.dataset.name}` });
                    runtime.syncClassToRpgSheet();
                    setStatus(`Assigned race "${b.dataset.name}".`);
                    render();
                }));
                root.querySelectorAll('.gf-enc-compile-race').forEach(b => b.addEventListener('click', async () => {
                    setStatus(`Compiling race "${b.dataset.name}"...`);
                    render();
                    const owners = skillReg.races?.[slugifyRace(b.dataset.name)]?.owners || [];
                    const res = await runtime.compileRaceCard(b.dataset.name, { force: true, ownerNames: owners.map(o => o.name) });
                    if (res?.raceCard) {
                        runtime.store.recordUserEdit('skills', { delta: { upsertRace: { ...res.raceCard, owners }, force: true }, summary: `Recompiled race ${b.dataset.name}` });
                        runtime.raceDrafts?.noteReason(res.raceCard.id, res.fallback ? res.reason : '');
                        runtime.syncClassToRpgSheet();
                    }
                    setStatus(compileStatusText('Race Card', b.dataset.name, res));
                    render();
                }));
                root.querySelectorAll('.gf-enc-del-race').forEach(b => b.addEventListener('click', () => {
                    runtime.store.recordUserEdit('skills', { delta: { deleteRaceId: b.dataset.id }, summary: 'Deleted race' });
                    render();
                }));
                root.querySelector('.gf-enc-add-form')?.addEventListener('click', async () => {
                    const fn = root.querySelector('#gf-enc-form-name')?.value.trim();
                    if (!fn) return;
                    const replaceSkills = Boolean(root.querySelector('#gf-enc-form-full')?.checked);
                    setStatus(`Compiling form "${fn}"...`);
                    render();
                    const res = await runtime.compileTransformationForm(fn, { replaceSkills, force: true });
                    if (res?.form) runtime.store.recordUserEdit('skills', { delta: { upsertForm: res.form, force: true }, summary: `Added form ${fn}` });
                    setStatus(compileStatusText('Form', fn, res));
                    render();
                });
                root.querySelectorAll('.gf-enc-activate-form').forEach(b => b.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...(selectedCharId ? { targetCompanionId: selectedCharId } : {}), raceAction: { type: 'activateForm', formName: b.dataset.name } }, summary: `Activated ${b.dataset.name}` });
                    runtime.syncClassToRpgSheet();
                    render();
                }));
                const saveDuration = (id, patch) => {
                    const card = skillReg.forms?.[id];
                    if (!card) return;
                    const duration = normalizeFormDuration({ ...normalizeFormDuration(card.duration), ...patch });
                    runtime.store.recordUserEdit('skills', { delta: { upsertForm: { ...card, duration }, force: true }, summary: `${card.name}: ${describeFormDuration(duration)}` });
                    render();
                };
                root.querySelectorAll('.gf-enc-form-duration').forEach(sel => sel.addEventListener('change', () => saveDuration(sel.dataset.id, { mode: sel.value })));
                root.querySelectorAll('.gf-enc-form-rounds').forEach(inp => inp.addEventListener('change', () => saveDuration(inp.dataset.id, { rounds: Number(inp.value) || 3 })));
                root.querySelectorAll('.gf-enc-del-form').forEach(b => b.addEventListener('click', () => {
                    runtime.store.recordUserEdit('skills', { delta: { deleteFormId: b.dataset.id }, summary: 'Deleted form' });
                    render();
                }));
            };
        } else {
            // The Classes tab shows the selected character (PC or companion): only what they actually have.
            const who = subject;
            const tgt = selectedCharId ? { targetCompanionId: selectedCharId } : {};
            const hasClass = Boolean(who.activeClassId);
            const activeCard = hasClass ? (codex[who.activeClassId] || buildFallbackClassCard(who.activeClassName, runtime.getActiveSchema())) : null;
            const effectivePromotions = (who.roster?.promotions?.length)
                ? who.roster.promotions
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
                        fromClassId: who.activeClassId,
                    };
                });
            const effectiveRoster = {
                promotions: effectivePromotions,
                hybrids: who.roster?.hybrids || [],
                discoverables: who.roster?.discoverables || [],
            };
            const loadout = computeActiveClassLoadout(who, codex);
            const inCombat = Boolean(runtime.getActiveCombat());
            const inspectedCard = inspected ? (codex[inspected.classId] || buildFallbackClassCard(inspected.name, runtime.getActiveSchema())) : null;
            const inspectedGate = inspected
                ? evaluateClassTransitionEligibility(who, { ...(inspected.item || { name: inspected.name }), kind: inspected.kind }, { inCombat, sandboxBypass })
                : null;
            const pastClasses = Object.values(who.history || {}).filter(h => h.classId !== who.activeClassId);
            const editingCard = editingClassId ? (codex[editingClassId] || (editingClassId === who.activeClassId ? activeCard : inspectedCard)) : null;

            const lorebooks = runtime.listLorebooks?.() || [];
            const loreEnabled = cfg.classSystem?.lorebooksEnabled !== false;
            const loreFilter = cfg.classSystem?.lorebookFilter || [];
            const loreBadge = !loreEnabled ? 'Off' : (loreFilter.length ? `${loreFilter.length} selected` : `All (${lorebooks.length})`);

            const renderRosterBucket = (title, items, kind) => {
                if (!items?.length) return '';
                return `
                    <div class="gf-section-label">${title} (${items.length})</div>
                    ${items.map((item, idx) => {
                        const gate = evaluateClassTransitionEligibility(who, { ...item, kind }, { inCombat, sandboxBypass });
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
                                        <button type="button" class="gf-btn-xs gf-preview-btn" data-kind="${kind}" data-idx="${idx}"><i class="fa-solid fa-eye" aria-hidden="true"></i> Preview</button>
                                        <button type="button" class="gf-btn-xs gf-pin-amb" data-kind="${kind}" data-idx="${idx}"><i class="fa-solid fa-thumbtack" aria-hidden="true"></i> Pin</button>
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
                ${switcherHtml}
                <div class="gf-toolbar">
                    <button type="button" class="gf-btn-xs gf-btn-primary gf-new-class-toggle">+ Custom Class</button>
                    <button type="button" class="gf-btn-xs gf-discover-btn"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i> AI Discover Classes</button>
                    <button type="button" class="gf-btn-xs gf-compile-party"><i class="fa-solid fa-users" aria-hidden="true"></i> Compile Party Classes</button>
                    <button type="button" class="gf-btn-xs gf-lore-toggle"><i class="fa-solid fa-book" aria-hidden="true"></i> Lorebooks: ${esc(loreBadge)}</button>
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
                        <div class="gf-card-title"><strong><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Create Custom Class</strong><button type="button" class="gf-btn-xs gf-new-class-cancel">Cancel</button></div>
                        <div class="gf-form-inline" style="margin-top:6px;">
                            <input id="gf-nc-name" class="gf-input" placeholder="Class name (e.g. Chronomancer)" style="width:180px;" />
                            <input id="gf-nc-brief" class="gf-input" placeholder="Concept / lore hint (optional)" style="flex:1;" />
                            <button type="button" class="gf-btn-xs gf-btn-primary gf-nc-compile"><i class="fa-solid fa-bolt" aria-hidden="true"></i> AI Compile & Add</button>
                            <button type="button" class="gf-btn-xs gf-nc-draft">Create Draft</button>
                        </div>
                    </div>
                ` : ''}

                ${editingCard ? renderInlineClassEditor(editingCard) : ''}

                ${inspected && inspectedCard ? `
                    <div class="gf-inspect-panel" id="gf-codex-inspect">
                        <div class="gf-card-title">
                            <span><i class="fa-solid fa-eye" aria-hidden="true"></i> Inspecting: ${inspectedCard.locked ? '🔒 ' : ''}<strong>${esc(inspectedCard.name)}</strong> <span class="gf-badge">${esc(inspected.kind)}</span></span>
                            <div class="gf-chips" style="margin:0;">
                                <button type="button" class="gf-btn-xs gf-inspect-compile"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i> AI Compile</button>
                                <button type="button" class="gf-btn-xs gf-inspect-edit"><i class="fa-solid fa-pen" aria-hidden="true"></i> Edit Card</button>
                                ${inspected.kind !== 'reequip' ? '<button type="button" class="gf-btn-xs gf-inspect-pin"><i class="fa-solid fa-thumbtack" aria-hidden="true"></i> Pin Ambition</button>' : ''}
                                <button type="button" class="gf-btn-xs ${inspectedGate?.allowed ? 'gf-btn-primary' : ''} gf-inspect-trans" ${inspectedGate?.allowed ? '' : `disabled title="${esc(inspectedGate?.reason || '')}"`}>${inspected.kind === 'reequip' ? 'Re-equip' : (inspectedGate?.allowed ? 'Transition' : '🔒 Locked')}</button>
                                <button type="button" class="gf-btn-xs gf-inspect-close">Close Preview</button>
                            </div>
                        </div>
                        <div class="gf-muted-sm" style="margin:4px 0;">${esc(inspectedCard.brief || '')}</div>
                        <div class="gf-toolbar">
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

                ${!hasClass ? `
                <div class="gf-card">
                    <div class="gf-card-title"><span><strong>${esc(selectedCharId ? who.name : pcName)}</strong> has no class yet</span></div>
                    <div class="gf-muted-sm" style="margin:4px 0;">Nothing is unlocked until a class is set. Type one, or pick a class below once it's discovered.</div>
                    <div class="gf-form-inline">
                        <input id="gf-set-class-name" class="gf-input" placeholder="Class name (e.g. Paladin)" style="flex:1;" />
                        <button type="button" class="gf-btn-xs gf-btn-primary gf-set-class">Set Class</button>
                    </div>
                </div>
                ` : `
                <div class="gf-card">
                    <div class="gf-card-title">
                        <span>${activeCard.locked ? '🔒 ' : ''}${esc(who.activeClassName)} <span class="gf-badge">${esc(who.tier.toUpperCase())}</span></span>
                        <div class="gf-chips" style="margin:0;">
                            <button type="button" class="gf-btn-xs gf-compile-active"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i> AI Compile</button>
                            <button type="button" class="gf-btn-xs gf-edit-active"><i class="fa-solid fa-pen" aria-hidden="true"></i> Edit Card</button>
                            <strong>${who.mastery}/100</strong>
                        </div>
                    </div>
                    <div class="gf-meter-track"><div class="gf-meter-fill" style="width:${who.mastery}%"></div></div>
                    ${who.capstonePending ? '<div style="margin-top:6px;"><button type="button" class="gf-btn-xs gf-btn-primary gf-complete-cap"><i class="fa-solid fa-star" aria-hidden="true"></i> Complete Capstone Trial (100/100)</button></div>' : ''}
                    ${who.forcedArc ? `<div class="gf-muted-sm" style="color:var(--gf-danger);"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> Forced Class Arc: ${esc(who.forcedArc.cause)}</div>` : ''}
                    ${renderTierCards(activeCard, who.tier, false)}
                </div>
                `}

                ${pendingConfirm ? `
                    <div class="gf-card" style="border-color:var(--gf-warn);">
                        <div><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> ${esc(pendingConfirm.warning)}</div>
                        <div class="gf-chips" style="margin-top:6px;">
                            <button type="button" class="gf-btn-xs gf-btn-primary gf-confirm-yes">Confirm Transition</button>
                            <button type="button" class="gf-btn-xs gf-confirm-no">Cancel</button>
                        </div>
                    </div>
                ` : ''}

                <div class="gf-section-label">Pinned Ambition</div>
                ${who.ambition ? `
                    <div class="gf-card">
                        <div class="gf-card-title">
                            <span>${esc(who.ambition.targetName)} <span class="gf-badge">${esc(who.ambition.status)}</span></span>
                            <div class="gf-chips" style="margin:0;">
                                <button type="button" class="gf-btn-xs gf-amb-preview"><i class="fa-solid fa-eye" aria-hidden="true"></i> Preview</button>
                                <button type="button" class="gf-btn-xs gf-clear-amb">Clear</button>
                            </div>
                        </div>
                        ${(who.ambition.steps || []).map(step => `
                            <label class="gf-toggle-row"><input type="checkbox" class="gf-amb-step" data-id="${step.id}" ${step.done ? 'checked' : ''} /><span><span class="gf-badge">${esc(step.type || 'story')}</span> ${esc(step.label)}</span></label>
                        `).join('')}
                        ${renderHooksDrawer(who.ambition, { isLineage: false })}
                    </div>
                ` : `
                    <div class="gf-form-inline" style="margin-bottom:6px;">
                        <input id="gf-custom-amb-name" class="gf-input" placeholder="Pin custom class ambition (e.g. Dragon Knight)..." style="flex:1;" />
                        <button type="button" class="gf-btn-xs gf-btn-primary gf-pin-custom-amb"><i class="fa-solid fa-thumbtack" aria-hidden="true"></i> Pin & AI Compile Steps</button>
                    </div>
                `}

                ${renderRosterBucket('Promotions', effectiveRoster.promotions, 'promotion')}
                ${renderRosterBucket('Hybrids', effectiveRoster.hybrids, 'hybrid')}
                ${renderRosterBucket('Discoverables', effectiveRoster.discoverables, 'discoverable')}

                ${pastClasses.length ? `
                    <div class="gf-section-label">Past Classes (${pastClasses.length})</div>
                    ${pastClasses.map(h => {
                        const gate = evaluateClassTransitionEligibility(who, { name: h.name, kind: 'reequip' }, { inCombat, sandboxBypass });
                        return `
                            <div class="gf-card">
                                <div class="gf-card-title">
                                    <span>${esc(h.name)} <span class="gf-badge">${h.mastery}/100${h.mastered ? ' ★' : ''}${h.suppressed ? ' (Suppressed)' : ''}</span></span>
                                    <div class="gf-chips" style="margin:0;">
                                        <button type="button" class="gf-btn-xs gf-past-preview" data-cid="${esc(h.classId)}" data-name="${esc(h.name)}"><i class="fa-solid fa-eye" aria-hidden="true"></i> Preview</button>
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
                        delta: { ...tgt, mergeDiscovery: { discoverables: [{ name: card.name, condition: `Custom class (${card.brief})`, brief: card.brief }] } },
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

                root.querySelector('.gf-set-class')?.addEventListener('click', () => {
                    const name = root.querySelector('#gf-set-class-name')?.value.trim();
                    if (!name) return;
                    runtime.store.recordUserEdit('classSystem', { delta: { ...tgt, transition: { targetName: name, kind: 'base' } }, summary: `Set class ${name}` });
                    runtime.syncClassToRpgSheet();
                    setStatus(`Set ${selectedCharId ? who.name : pcName}'s class to "${name}".`);
                    render();
                });
                root.querySelector('.gf-edit-active')?.addEventListener('click', () => { editingClassId = who.activeClassId; hideRichTooltip(); render(); });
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
                            ...tgt,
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
                    runtime.store.recordUserEdit('classSystem', { delta: { ...tgt, transition: { targetName: inspected.name, kind: inspected.kind } }, summary: `Class -> ${inspected.name}` });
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
                    runtime.store.recordUserEdit('classSystem', { delta: { ...tgt, transition: { targetName: b.dataset.name, kind: 'reequip' } }, summary: `Re-equipped ${b.dataset.name}` });
                    runtime.syncClassToRpgSheet();
                    render();
                }));
                root.querySelector('.gf-complete-cap')?.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...tgt, completeCapstone: true }, summary: 'Completed Capstone Trial' });
                    runtime.syncClassToRpgSheet();
                    render();
                });
                root.querySelector('.gf-discover-btn')?.addEventListener('click', async () => {
                    setStatus('Discovering lore-grounded classes...');
                    render();
                    const disc = await runtime.discoverClassesBroadly();
                    runtime.store.recordUserEdit('classSystem', { delta: { ...tgt, mergeDiscovery: disc }, summary: 'Broad class discovery' });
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
                    setStatus(`AI-compiling "${who.activeClassName}"...`);
                    render();
                    const res = await runtime.compileClassCard(who.activeClassName, { force: true });
                    if (res?.card) {
                        runtime.store.recordUserEdit('classSystem', { delta: { upsertCard: res.card, force: true }, summary: `Compiled ${who.activeClassName}` });
                        runtime.syncClassToRpgSheet();
                        setStatus(`Compiled "${who.activeClassName}"${res.fallback ? ' (offline fallback)' : ' (AI)'}.`);
                        render();
                    }
                });
                root.querySelector('.gf-amb-preview')?.addEventListener('click', () => {
                    const amb = who.ambition;
                    if (!amb?.targetName) return;
                    // A pinned ambition may be a roster entry or a free-typed custom class, so look it up
                    // in the roster first and fall back to a bare item built from the ambition itself.
                    const sid = amb.targetClassId || slugifyClass(amb.targetName);
                    const buckets = [['promotion', effectiveRoster.promotions], ['hybrid', effectiveRoster.hybrids], ['discoverable', effectiveRoster.discoverables]];
                    let found = null;
                    for (const [kind, items] of buckets) {
                        const item = (items || []).find(it => (it.classId || slugifyClass(it.name)) === sid);
                        if (item) { found = { kind, item }; break; }
                    }
                    const kind = found?.kind || amb.kind || 'discoverable';
                    const item = found?.item || { name: amb.targetName, classId: sid, condition: amb.condition || '' };
                    inspectClass({ name: item.name, classId: item.classId || sid, kind, item });
                });
                root.querySelector('.gf-clear-amb')?.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...tgt, clearAmbition: true }, summary: 'Cleared Ambition' });
                    render();
                });
                root.querySelectorAll('.gf-amb-step').forEach(cb => cb.addEventListener('change', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...tgt, toggleAmbitionStep: cb.dataset.id }, summary: 'Updated Ambition step' });
                    render();
                }));
                root.querySelectorAll('.gf-amb-hook-close').forEach(b => b.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...tgt, closeHook: { hookId: b.dataset.hid, stepId: b.dataset.sid } }, summary: 'Closed ambition hook' });
                    render();
                }));
                root.querySelectorAll('.gf-amb-hook-rm').forEach(b => b.addEventListener('click', () => {
                    runtime.store.recordUserEdit('classSystem', { delta: { ...tgt, removeHook: { hookId: b.dataset.hid, stepId: b.dataset.sid } }, summary: 'Removed ambition hook' });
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
                    const gate = evaluateClassTransitionEligibility(who, { ...item, kind: b.dataset.kind }, { inCombat, sandboxBypass });
                    if (!gate.allowed) return;
                    if (gate.softWarning) {
                        pendingConfirm = { item, kind: b.dataset.kind, warning: gate.softWarning };
                        render();
                        return;
                    }
                    runtime.store.recordUserEdit('classSystem', { delta: { ...tgt, transition: { targetName: item.name, kind: b.dataset.kind } }, summary: `Class -> ${item.name}` });
                    runtime.syncClassToRpgSheet();
                    render();
                }));
                root.querySelector('.gf-confirm-yes')?.addEventListener('click', () => {
                    const { item, kind } = pendingConfirm;
                    pendingConfirm = null;
                    runtime.store.recordUserEdit('classSystem', { delta: { ...tgt, transition: { targetName: item.name, kind } }, summary: `Class -> ${item.name}` });
                    runtime.syncClassToRpgSheet();
                    render();
                });
                root.querySelector('.gf-confirm-no')?.addEventListener('click', () => { pendingConfirm = null; render(); });
            };
        }

        backdrop.innerHTML = `
            <div class="gf-modal gf-combat-modal">
                <div class="gf-modal-header">
                    <strong><i class="fa-solid fa-scroll" aria-hidden="true"></i> Class & Skill Codex ${sandboxBypass ? '<span class="gf-badge" style="color:var(--gf-warn);">Sandbox Bypass ON</span>' : ''}</strong>
                    <div class="gf-header-right">
                        <div class="gf-subtabs" style="margin:0;">
                            <button type="button" class="gf-btn-xs ${activeTab === 'classes' ? 'gf-btn-primary' : ''} gf-codex-tab" data-tab="classes"><i class="fa-solid fa-scroll" aria-hidden="true"></i> Classes (${classCount})</button>
                            ${racesEnabled ? `<button type="button" class="gf-btn-xs ${activeTab === 'lineage' ? 'gf-btn-primary' : ''} gf-codex-tab" data-tab="lineage"><i class="fa-solid fa-dna" aria-hidden="true"></i> Lineage &amp; Forms</button>` : ''}
                            ${racesEnabled ? `<button type="button" class="gf-btn-xs ${activeTab === 'races' ? 'gf-btn-primary' : ''} gf-codex-tab" data-tab="races"><i class="fa-solid fa-earth-americas" aria-hidden="true"></i> Race Encyclopedia (${raceCount}/${formCount})</button>` : ''}
                            <button type="button" class="gf-btn-xs ${activeTab === 'skills' ? 'gf-btn-primary' : ''} gf-codex-tab" data-tab="skills"><i class="fa-solid fa-bolt" aria-hidden="true"></i> Skill Codex (${skillCount})</button>
                            <button type="button" class="gf-btn-xs ${activeTab === 'sync' ? 'gf-btn-primary' : ''} gf-codex-tab" data-tab="sync"><i class="fa-solid fa-box-archive" aria-hidden="true"></i> JSON / Lorebook</button>
                        </div>
                        <button type="button" class="gf-icon-btn gf-codex-close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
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
        backdrop.querySelectorAll('.gf-cs-pick-char').forEach(b => b.addEventListener('click', () => {
            selectedCharId = b.dataset.cid || '';
            render();
        }));
        backdrop.querySelector('.gf-cs-comp-pause')?.addEventListener('click', () => {
            if (!selectedCharId) return;
            const cur = runtime.store.getState('classSystem')?.state?.companions?.[selectedCharId];
            if (!cur) return;
            runtime.store.recordUserEdit('classSystem', { delta: { companionAction: { companionId: selectedCharId, action: cur.paused ? 'resume' : 'pause' } }, summary: 'Toggled companion pause' });
            render();
        });
        backdrop.querySelector('.gf-cs-comp-rm')?.addEventListener('click', () => {
            if (!selectedCharId) return;
            runtime.store.recordUserEdit('classSystem', { delta: { companionAction: { companionId: selectedCharId, action: 'remove' } }, summary: 'Removed companion' });
            selectedCharId = '';
            render();
        });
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
                <span>${ready ? '<span class="gf-pulse-dot"></span>' : ''}<strong>${esc(st.activeClassName || 'No class yet')}</strong> ${st.activeClassId ? `<span class="gf-badge">${esc(st.tier)}</span>` : ''}</span>
                <div>
                    <button type="button" class="gf-icon-btn gf-cw-col">${collapsed ? '▸' : '▾'}</button>
                    <button type="button" class="gf-icon-btn gf-cw-codex" title="Open Class & Skill Codex"><i class="fa-solid fa-scroll" aria-hidden="true"></i></button>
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
