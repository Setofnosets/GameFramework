/**
 * Opt-In Lewd Combat Board Modal UI:
 * - Participant cards (Stamina, Arousal, Poise meters, Posture selector, collapsible [LEWD] Profile editor)
 * - Active Pair / Act / Bindings status badges
 * - Categorized Technique buttons with `tipAttr` hover/tap popovers
 * - Automatic Opponent AI turn execution + round advancement
 * - Prose Beat transcript pane (`proseLog` + `proseMode` selector)
 * - Submit, Surrender, Finish, and prominent Safe Word / Stop button
 */

import {
    LEWD_POSTURES,
    listLegalLewdActions,
    executeLewdAction,
    chooseLewdAiAction,
    advanceLewdRound,
    submitLewdEncounter,
    surrenderLewdEncounter,
    triggerSafeWord,
} from '../core/combat/lewd-combat.js';
import { narrateLewdBeat } from '../host/lewd-prose.js';
import { tipAttr } from './tooltip.js';

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function parseCsv(str) {
    return [...new Set(String(str || '').split(',').map(x => x.trim()).filter(Boolean))];
}

function pct(cur, max) {
    if (!max || max <= 0) return 0;
    return Math.max(0, Math.min(100, Math.round((cur / max) * 100)));
}

const CATEGORY_ORDER = ['technique', 'stance', 'hold', 'counter', 'command', 'submit', 'finisher'];
const CATEGORY_LABELS = {
    technique: 'Techniques',
    stance: 'Stances & Reset',
    hold: 'Holds & Bindings',
    counter: 'Counters',
    command: 'Commands',
    submit: 'Submission',
    finisher: 'Finishers',
};

/**
 * Renders the interactive Lewd Combat Board inside `overlayEl`.
 */
export function renderLewdCombatModal({
    overlayEl,
    board: initialBoard,
    runtime = {},
    onUpdate = () => {},
    onFinish = () => {},
} = {}) {
    if (!overlayEl || !initialBoard) return;

    let board = initialBoard;
    let selectedActorId = board.participants.find(p => p.control === 'player')?.id || board.participants[0]?.id || '';
    let selectedTargetId = board.participants.find(p => p.id !== selectedActorId)?.id || '';
    let proseMode = runtime?.proseMode || 'per-exchange';
    let fadeToBlack = Boolean(runtime?.fadeToBlack);
    let busy = false;

    function renderPairsBar() {
        const pairs = (board.pairs || []).filter(p => p.act || p.bindings?.active);
        if (pairs.length === 0) {
            return `<div class="gf-lewd-pairs"><span class="gf-muted">No active pair acts or bindings.</span></div>`;
        }
        return `
            <div class="gf-lewd-pairs">
                ${pairs.map(p => {
                    const a = board.participants.find(x => x.id === p.aId)?.name || p.aId;
                    const b = board.participants.find(x => x.id === p.bId)?.name || p.bId;
                    return `
                        <div class="gf-pair-badge">
                            <strong>${esc(a)} ↔ ${esc(b)}</strong>
                            ${p.act ? `<span class="gf-badge">Act: ${esc(p.act)} (Lv.${p.actIntensity || 1})</span>` : ''}
                            ${p.bindings?.active ? `<span class="gf-badge gf-badge-warn">Bound: ${esc(p.bindings.type)} (Lv.${p.bindings.intensity || 1}, ${p.bindings.turnsRemaining}r)</span>` : ''}
                        </div>
                    `;
                }).join('')}
            </div>
        `;
    }

    function renderParticipantCard(p) {
        const isActor = p.id === selectedActorId;
        const isTarget = p.id === selectedTargetId;
        const prof = p.profile || { anatomy: [], sensitivities: [], kinks: [], likes: [], dislikes: [], traits: [] };

        return `
            <div class="gf-lewd-card ${isActor ? 'gf-card-actor' : ''} ${isTarget ? 'gf-card-target' : ''}" data-participant-id="${esc(p.id)}">
                <div class="gf-lewd-card-head">
                    <div>
                        <strong>${esc(p.name)}</strong>
                        <span class="gf-badge">${esc(p.control)}</span>
                        ${p.overwhelmed ? `<span class="gf-badge gf-badge-warn">Overwhelmed</span>` : ''}
                        ${p.atMercy ? `<span class="gf-badge gf-badge-danger">At Mercy</span>` : ''}
                        ${p.spectator ? `<span class="gf-badge">Spectator</span>` : ''}
                    </div>
                    <div class="gf-lewd-card-select">
                        ${!isActor && !p.spectator ? `<button type="button" class="gf-btn gf-btn-xs" data-select-target="${esc(p.id)}">${isTarget ? 'Targeted ✓' : 'Target'}</button>` : ''}
                        <select class="gf-select gf-select-xs" data-posture-for="${esc(p.id)}" ${board.finished ? 'disabled' : ''}>
                            ${Object.keys(LEWD_POSTURES).map(pos => `<option value="${pos}" ${p.posture === pos ? 'selected' : ''}>Posture: ${pos}</option>`).join('')}
                        </select>
                    </div>
                </div>

                <div class="gf-lewd-meters">
                    <div class="gf-meter-row">
                        <span>Stamina</span>
                        <div class="gf-meter-bar"><div class="gf-meter-fill gf-fill-stamina" style="width:${pct(p.stamina, p.maxStamina)}%"></div></div>
                        <span>${p.stamina}/${p.maxStamina}</span>
                    </div>
                    <div class="gf-meter-row">
                        <span>Arousal</span>
                        <div class="gf-meter-bar"><div class="gf-meter-fill gf-fill-arousal" style="width:${pct(p.arousal, p.maxArousal)}%"></div></div>
                        <span>${p.arousal}/${p.maxArousal}</span>
                    </div>
                    <div class="gf-meter-row">
                        <span>Poise</span>
                        <div class="gf-meter-bar"><div class="gf-meter-fill gf-fill-poise" style="width:${pct(p.poise, p.maxPoise)}%"></div></div>
                        <span>${p.poise}/${p.maxPoise}</span>
                    </div>
                </div>

                <details class="gf-lewd-profile-editor">
                    <summary>[LEWD] Profile & Hard Limits</summary>
                    <div class="gf-lewd-profile-fields">
                        <label>Anatomy (comma-separated, never auto-inferred)
                            <input type="text" class="gf-input" data-profile-field="anatomy" data-pid="${esc(p.id)}" value="${esc((prof.anatomy || []).join(', '))}" placeholder="e.g. cock, strap-on" />
                        </label>
                        <label>Sensitivities
                            <input type="text" class="gf-input" data-profile-field="sensitivities" data-pid="${esc(p.id)}" value="${esc((prof.sensitivities || []).join(', '))}" placeholder="e.g. oral, tease" />
                        </label>
                        <label>Kinks
                            <input type="text" class="gf-input" data-profile-field="kinks" data-pid="${esc(p.id)}" value="${esc((prof.kinks || []).join(', '))}" placeholder="e.g. bondage, dominance" />
                        </label>
                        <label>Hard Limits (unconditionally enforced)
                            <input type="text" class="gf-input" data-profile-field="hardLimits" data-pid="${esc(p.id)}" value="${esc((p.hardLimits || []).join(', '))}" placeholder="e.g. bondage, penetration" />
                        </label>
                    </div>
                </details>
            </div>
        `;
    }

    function renderTechniquesPanel() {
        if (board.finished) {
            return `<div class="gf-lewd-finished">Encounter finished (Outcome: <strong>${esc(board.outcome || 'done')}</strong>).</div>`;
        }
        const legal = listLegalLewdActions(board, selectedActorId, selectedTargetId);
        const grouped = new Map();
        for (const cat of CATEGORY_ORDER) grouped.set(cat, []);
        for (const tech of legal) {
            const cat = grouped.has(tech.category) ? tech.category : 'technique';
            grouped.get(cat).push(tech);
        }

        return `
            <div class="gf-lewd-techniques">
                ${CATEGORY_ORDER.map(cat => {
                    const list = grouped.get(cat);
                    if (!list || list.length === 0) return '';
                    return `
                        <div class="gf-lewd-tech-group">
                            <div class="gf-lewd-tech-cat">${esc(CATEGORY_LABELS[cat] || cat)}</div>
                            <div class="gf-lewd-tech-btns">
                                ${list.map(t => {
                                    const tip = tipAttr({
                                        title: t.name,
                                        badge: `${t.category || 'technique'} · ${t.targetMode || 'single'}`,
                                        description: t.description || '',
                                        effect: t.effect || '',
                                        meta: (t.tags || []).length ? `Tags: ${t.tags.join(', ')}` : '',
                                    });
                                    return `<button type="button" class="gf-btn gf-btn-sm gf-lewd-tech-btn" data-tech-id="${esc(t.id)}" ${tip} ${busy ? 'disabled' : ''}>${esc(t.name)}</button>`;
                                }).join('')}
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>
        `;
    }

    function renderProsePane() {
        const entries = Array.isArray(board.proseLog) ? board.proseLog : [];
        return `
            <div class="gf-lewd-prose-pane">
                <div class="gf-lewd-prose-head">
                    <strong>Prose Transcript (${entries.length})</strong>
                    <select class="gf-select gf-select-xs" data-prose-mode>
                        <option value="per-exchange" ${proseMode === 'per-exchange' ? 'selected' : ''}>Prose: Per Exchange</option>
                        <option value="per-round" ${proseMode === 'per-round' ? 'selected' : ''}>Prose: Per Round</option>
                        <option value="climax-only" ${proseMode === 'climax-only' ? 'selected' : ''}>Prose: Climax Only</option>
                        <option value="off" ${proseMode === 'off' ? 'selected' : ''}>Prose: Off</option>
                    </select>
                </div>
                <div class="gf-lewd-prose-list">
                    ${entries.length === 0
                        ? `<div class="gf-muted">No prose beats narrated yet.</div>`
                        : entries.slice(-15).map(e => `<div class="gf-prose-beat">${esc(e.text)}</div>`).join('')}
                </div>
            </div>
        `;
    }

    function render() {
        overlayEl.innerHTML = `
            <div class="gf-modal gf-lewd-modal" role="dialog" aria-label="Lewd Combat Board">
                <div class="gf-modal-header">
                    <div>
                        <h3>Intimate Contest — Round ${board.round} (${esc(board.mode)})</h3>
                    </div>
                    <div class="gf-lewd-header-actions">
                        <button type="button" class="gf-btn gf-btn-danger gf-safeword-btn" data-action="safeword"><i class="fa-solid fa-hand" aria-hidden="true"></i> Safe Word / Stop</button>
                    </div>
                </div>

                ${renderPairsBar()}

                <div class="gf-lewd-grid">
                    <div class="gf-lewd-participants">
                        ${board.participants.map(renderParticipantCard).join('')}
                    </div>
                    <div class="gf-lewd-right">
                        ${renderTechniquesPanel()}
                        ${renderProsePane()}
                    </div>
                </div>

                <div class="gf-modal-footer gf-lewd-footer">
                    <button type="button" class="gf-btn" data-action="submit" ${board.finished ? 'disabled' : ''}>Submit</button>
                    <button type="button" class="gf-btn" data-action="surrender" ${board.finished ? 'disabled' : ''}>Surrender</button>
                    <button type="button" class="gf-btn gf-btn-primary" data-action="finish">Finish</button>
                </div>
            </div>
        `;
        bindEvents();
    }

    async function handleTechniqueClick(techId) {
        if (busy || board.finished) return;
        busy = true;
        render();

        const prevLogLen = board.log.length;
        const res = executeLewdAction(board, {
            actorId: selectedActorId,
            targetId: selectedTargetId,
            techniqueId: techId,
        });

        if (res.ok) {
            board = res.board;
            const playerClimax = board.log.slice(prevLogLen).some(l => l.includes('reached climax'));

            // Automatic Opponent AI turns
            if (!board.finished) {
                for (const p of board.participants) {
                    if (board.finished) break;
                    if (p.control === 'ai' && !p.atMercy && !p.spectator) {
                        const aiChoice = chooseLewdAiAction(board, p.id);
                        if (aiChoice) {
                            const aiRes = executeLewdAction(board, aiChoice);
                            if (aiRes.ok) board = aiRes.board;
                        }
                    }
                }
            }

            if (!board.finished) {
                const adv = advanceLewdRound(board);
                board = adv.board;
            }

            const newLines = board.log.slice(prevLogLen).join(' ');
            const anyClimax = playerClimax || newLines.includes('reached climax');
            await narrateLewdBeat({
                board,
                exchangeSummary: newLines,
                proseMode,
                fadeToBlack,
                profileId: runtime?.profileId || '',
                isRoundEnd: true,
                isClimax: anyClimax,
            });

            onUpdate(board);
        }

        busy = false;
        render();
    }

    function bindEvents() {
        overlayEl.querySelectorAll('[data-tech-id]').forEach(btn => {
            btn.addEventListener('click', () => handleTechniqueClick(btn.getAttribute('data-tech-id')));
        });

        overlayEl.querySelectorAll('[data-select-target]').forEach(btn => {
            btn.addEventListener('click', () => {
                selectedTargetId = btn.getAttribute('data-select-target');
                render();
            });
        });

        overlayEl.querySelectorAll('[data-posture-for]').forEach(sel => {
            sel.addEventListener('change', () => {
                const pid = sel.getAttribute('data-posture-for');
                const p = board.participants.find(x => x.id === pid);
                if (p && LEWD_POSTURES[sel.value]) {
                    p.posture = sel.value;
                    onUpdate(board);
                }
            });
        });

        overlayEl.querySelectorAll('[data-profile-field]').forEach(inp => {
            inp.addEventListener('change', () => {
                const pid = inp.getAttribute('data-pid');
                const field = inp.getAttribute('data-profile-field');
                const p = board.participants.find(x => x.id === pid);
                if (!p) return;
                const vals = parseCsv(inp.value);
                if (field === 'hardLimits') {
                    p.hardLimits = vals;
                } else {
                    if (!p.profile) p.profile = { anatomy: [], sensitivities: [], kinks: [], likes: [], dislikes: [], traits: [] };
                    p.profile[field] = vals;
                }
                onUpdate(board);
                render();
            });
        });

        const proseSel = overlayEl.querySelector('[data-prose-mode]');
        if (proseSel) {
            proseSel.addEventListener('change', () => {
                proseMode = proseSel.value;
            });
        }

        overlayEl.querySelector('[data-action="safeword"]')?.addEventListener('click', () => {
            const stopped = triggerSafeWord(board);
            board = stopped.board;
            onUpdate(board);
            render();
        });

        overlayEl.querySelector('[data-action="submit"]')?.addEventListener('click', () => {
            const res = submitLewdEncounter(board, selectedActorId);
            if (res.ok) {
                board = res.board;
                onUpdate(board);
                render();
            }
        });

        overlayEl.querySelector('[data-action="surrender"]')?.addEventListener('click', () => {
            const res = surrenderLewdEncounter(board, selectedActorId);
            if (res.ok) {
                board = res.board;
                onUpdate(board);
                render();
            }
        });

        overlayEl.querySelector('[data-action="finish"]')?.addEventListener('click', () => {
            onFinish(board);
        });
    }

    render();
}
