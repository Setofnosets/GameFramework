/**
 * Interactive Combat Board Overlays:
 * - Tactical Grid Board (CSS grid, terrain, Burst/Cone/Line AOE hover preview, Action Preview, Multiattack/APR, Save-DC spells, Resource Ledger)
 * - Traditional Turn-Based JRPG/SMT Board (sharing Action Previews, APR, Save DC, Resource Ledger)
 * - Opt-In Lewd Combat Board (Stamina/Arousal/Poise, postures, hard-limit gated techniques, Safe Word / Stop)
 */

import {
    previewAction,
    executeAction,
    endTurn,
    endPlayerPhase,
    runPendingAiTurns,
    getPendingAiUnitIds,
    getSkillTargetRole,
    isAiControlled,
    isUnitsTurn,
    describeBudget,
    setUnitObserving,
    surrenderEncounter,
    switchSidesEncounter,
    describeSkillUses,
    getSkillCost,
    deployUnit,
    finishDeployment,
    isDowned,
} from '../core/combat/combat-engine.js';
import { defaultRow } from '../core/combat/rules.js';
import {
    getReachableCells,
    getTargetableCells,
} from '../core/combat/procedural-terrain.js';
import {
    listLegalLewdActions,
    executeLewdAction,
    triggerSafeWord,
} from '../core/combat/lewd-combat.js';
import { tipAttr } from './tooltip.js';
import { isBonusActionSkill } from '../core/combat/turns.js';
import {
    esc,
    barHtml,
    hpTier,
    statusChipsHtml,
    tokenHtml,
    unitCardHtml,
    turnRailHtml,
    computeTargetHighlights,
    skillReachRange,
    hpDeltas,
} from './combat-board-view.js';

const FLOATER_MS = 1600;

export function createCombatBoardController(runtime, { renderLewdOverlay = null } = {}) {
    let overlayEl = null;
    let selectedAction = { type: 'multiattack', skillId: null };
    let selectedAllyId = null;
    let hoveredCell = null;
    let showLedger = false;
    let aiBusy = false;
    let lastError = '';
    let lastAutoRunBoard = null;
    let inspectId = null;
    let lastSeenBoard = null;
    let floaters = new Map();
    let floatersAt = 0;

    function closeOverlay() {
        if (overlayEl) {
            overlayEl.remove();
            overlayEl = null;
        }
    }

    function aiPicker() {
        const cfg = runtime.getConfig?.() || {};
        const useAgent = Boolean(cfg.decisions?.enabled && cfg.decisions?.tasks?.combatAi?.enabled && typeof runtime.chooseAiTurnWithAgent === 'function');
        return useAgent ? (b, unitId) => runtime.chooseAiTurnWithAgent({ board: b, unitId }) : null;
    }

    /** Plays every AI turn that is due (enemies, AI allies), then hands control back to the player. */
    async function runAiTurns(board) {
        if (aiBusy) return;
        aiBusy = true;
        render();
        try {
            const next = await runPendingAiTurns(board, aiPicker());
            runtime.setActiveCombat(next);
        } finally {
            aiBusy = false;
            render();
        }
    }

    function commit(res) {
        lastError = res.ok ? '' : (res.reason || 'Action not allowed');
        if (res.ok) runtime.setActiveCombat(res.board);
        else render();
        if (res.ok && getPendingAiUnitIds(res.board).length) runAiTurns(res.board);
    }

    function renderPrimaryBoard(board) {
        if (!overlayEl) {
            overlayEl = document.createElement('div');
            overlayEl.id = 'gf-combat-overlay';
            overlayEl.className = 'gf-modal-backdrop';
            document.body.appendChild(overlayEl);
        }

        const livingAllies = board.units.filter(u => u.side === 'ally' && !u.defeated);
        const activeAlly = board.turnStyle === 'initiative' && board.phase !== 'deployment'
            ? livingAllies.find(u => u.id === board.activeUnitId && !isAiControlled(board, u))
            : null;
        const pc = activeAlly || livingAllies.find(u => u.id === selectedAllyId) || livingAllies[0] || board.units[0];
        selectedAllyId = pc?.id || null;
        const enemies = board.units.filter(u => u.side === 'enemy' && !u.defeated);
        const myTurn = isUnitsTurn(board, pc) && !isAiControlled(board, pc) && !aiBusy;
        const budget = pc.budget || { move: pc.move, action: true, bonus: true };
        const activeName = board.turnStyle === 'initiative'
            ? (board.units.find(u => u.id === board.activeUnitId)?.name || '—')
            : ((board.activeSide || 'ally') === 'ally' ? 'Player phase' : 'Enemy phase');

        // Preview only: aim at the hovered unit/cell, else the nearest legal enemy (or self for support skills).
        const selSkill = selectedAction.skillId ? board.skills?.[selectedAction.skillId] : null;
        const role = selSkill ? getSkillTargetRole(selSkill) : 'hostile';
        const onBoard = (u) => !u.defeated || isDowned(u);
        const hoverUnit = hoveredCell ? board.units.find(u => onBoard(u) && u.x === hoveredCell.x && u.y === hoveredCell.y) : null;
        const previewTarget = hoverUnit || (role === 'hostile' ? enemies[0] : pc);
        const prevObj = previewAction(board, pc.id, {
            ...selectedAction,
            targetId: previewTarget?.id,
            targetCell: hoveredCell || (previewTarget ? { x: previewTarget.x, y: previewTarget.y } : { x: pc.x, y: pc.y }),
        });

        // Damage/heal floaters: diff against the last board we drew, keep them briefly across re-renders.
        if (board !== lastSeenBoard) {
            const d = hpDeltas(lastSeenBoard, board);
            if (d.size) {
                floaters = d;
                floatersAt = Date.now();
                setTimeout(() => { if (overlayEl) render(); }, FLOATER_MS + 50);
            }
            lastSeenBoard = board;
        }
        if (floaters.size && Date.now() - floatersAt > FLOATER_MS) floaters = new Map();

        const targets = myTurn ? computeTargetHighlights(board, pc, selectedAction) : new Map();
        const reach = skillReachRange(board, pc, selectedAction);
        const activeUnitId = board.turnStyle === 'initiative' ? board.activeUnitId : null;
        if (inspectId && !board.units.some(u => u.id === inspectId)) inspectId = null;
        const inspectUnit = board.units.find(u => u.id === inspectId)
            || (hoverUnit && hoverUnit.id !== pc.id ? hoverUnit : null);

        const aoeSet = new Set((prevObj.affectedCells || []).map(c => `${c.x},${c.y}`));
        const moveSet = selectedAction.type === 'move' && board.mode === 'tactical'
            ? new Set(getReachableCells(board, pc).map(c => `${c.x},${c.y}`))
            : new Set();
        const atkRange = (selectedAction.type === 'multiattack' || selectedAction.type === 'attack') ? pc.range : reach;
        const atkSet = atkRange && board.mode === 'tactical' && myTurn
            ? new Set(getTargetableCells(board, pc, atkRange).map(c => `${c.x},${c.y}`))
            : new Set();
        const skills = (pc.skillIds || []).map(id => board.skills?.[id]).filter(Boolean);
        const consumables = (pc.items || []).filter(it => it && it.qty > 0);

        const deployBanner = board.phase === 'deployment'
            ? `<div class="gf-card gf-deploy-banner" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <span><strong>Deployment Phase</strong> — Click a highlighted cell to place ${esc(pc.name)}. Click another ally to place them next.</span>
                <button type="button" class="gf-btn-xs gf-btn-primary gf-start-battle">Start Battle</button>
            </div>`
            : '';

        const initStrip = board.phase === 'deployment' ? '' : turnRailHtml(board, { selectedId: pc.id, inspectId });

        const telegraphBanner = board.bossTelegraph
            ? `<div class="gf-card gf-telegraph-banner" style="border-color:var(--gf-danger);margin-bottom:6px;">
                <strong><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> Boss Telegraph:</strong> ${esc(board.bossTelegraph.warning || board.bossTelegraph.name)}
            </div>`
            : '';

        const tradCardClasses = (u) => [
            u.id === pc.id ? 'gf-btn-primary' : '',
            u.defeated ? 'gf-diff-disabled' : '',
            u.id === activeUnitId ? 'gf-token-active' : '',
            targets.has(u.id) ? (targets.get(u.id).legal ? 'gf-token-legal' : 'gf-token-illegal') : '',
        ].filter(Boolean).join(' ');
        const tradTip = (u) => {
            const t = targets.get(u.id);
            return t ? (t.legal ? `Legal target${t.hitPct != null ? ` · ${t.hitPct}% to hit` : ''}` : `Can't target: ${t.reason}`) : u.name;
        };
        const tradOrder = (side) => board.units
            .filter(u => u.side === side && !u.fled)
            .sort((a, b) => (defaultRow(a) === 'front' ? 0 : 1) - (defaultRow(b) === 'front' ? 0 : 1));
        const tradCardBody = (u) => {
            const t = targets.get(u.id);
            const f = floaters.get(u.id);
            const st = u.dead ? 'Dead' : isDowned(u) ? (u.stable ? 'Stable' : 'Dying') : u.brokenReason === 'surrender' ? 'Surrendered' : u.defeated ? 'Down' : '';
            return `<div class="gf-unit-card-head"><strong>${u.isBoss ? '♛ ' : ''}${esc(u.name)}</strong><span class="gf-badge">${defaultRow(u) === 'back' ? 'Back' : 'Front'}</span>${st ? `<span class="gf-badge gf-badge-warn">${st}</span>` : ''}${t?.legal && t.hitPct != null ? `<span class="gf-tok-hit">${t.hitPct}%</span>` : ''}${f ? `<span class="gf-floater ${f > 0 ? 'gf-floater-heal' : 'gf-floater-dmg'}">${f > 0 ? '+' : ''}${f}</span>` : ''}</div>
                <div class="gf-kv"><span>HP</span><span>${Math.max(0, u.hp)}/${u.maxHp}</span></div>
                ${barHtml(u.hp, u.maxHp, 'hp', { tier: hpTier(u) })}
                ${u.maxWillpower ? `<div class="gf-kv"><span>Willpower</span><span>${u.willpower}/${u.maxWillpower}</span></div>${barHtml(u.willpower, u.maxWillpower, 'wp')}` : ''}
                ${statusChipsHtml(u)}`;
        };

        let gridHtml = '';
        if (board.mode === 'tactical' && board.grid) {
            const { width, height, cells } = board.grid;
            // Fallen units stay on the board (dimmed); a standing unit drawn on the same cell wins.
            const unitByPos = new Map();
            for (const u of board.units.filter(x => !x.fled && x.defeated && !isDowned(x))) unitByPos.set(`${u.x},${u.y}`, u);
            for (const u of board.units.filter(onBoard)) unitByPos.set(`${u.x},${u.y}`, u);
            const teleSet = new Set((board.bossTelegraph?.cells || []).map(c => `${c.x},${c.y}`));
            const zone = board.phase === 'deployment' ? (board.deploymentZone || { minX: 0, maxX: 2 }) : null;
            const rows = [];
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const key = `${x},${y}`;
                    const u = unitByPos.get(key);
                    const isAoe = aoeSet.has(key);
                    const isMove = moveSet.has(key);
                    const isAtk = atkSet.has(key);
                    const isTele = teleSet.has(key);
                    const isDeploy = zone && x >= zone.minX && x <= zone.maxX && cells[y][x] !== 'wall';
                    const terr = cells[y][x];
                    const classes = [
                        'gf-grid-cell',
                        `gf-terr-${terr}`,
                        isAoe ? 'gf-aoe-cell' : '',
                        isMove ? 'gf-move-cell' : '',
                        isAtk ? 'gf-atk-cell' : '',
                        isTele ? 'gf-telegraph-cell' : '',
                        isDeploy ? 'gf-deploy-cell' : '',
                    ].filter(Boolean).join(' ');
                    rows.push(`
                        <div class="${classes}" data-x="${x}" data-y="${y}">
                            ${u ? tokenHtml(board, u, {
                                selected: u.id === pc.id,
                                active: u.id === activeUnitId,
                                target: targets.get(u.id) || null,
                                floater: floaters.get(u.id) || null,
                            }) : ''}
                        </div>
                    `);
                }
            }
            gridHtml = `<div class="gf-combat-grid" style="grid-template-columns: repeat(${width}, 1fr);">${rows.join('')}</div>`;
        } else {
            gridHtml = `
                <div class="gf-trad-arena">
                    <div class="gf-trad-col">
                        <div class="gf-section-label">Allies</div>
                        ${tradOrder('ally').map(u => `
                            <div class="gf-card gf-ally-card ${tradCardClasses(u)}" data-ally-id="${u.id}" title="${esc(tradTip(u))}">
                                ${tradCardBody(u)}
                            </div>
                        `).join('')}
                    </div>
                    <div class="gf-trad-col">
                        <div class="gf-section-label">Enemies</div>
                        ${tradOrder('enemy').map(u => `
                            <div class="gf-card gf-enemy-card ${tradCardClasses(u)}" data-target-id="${u.id}" title="${esc(tradTip(u))}">
                                ${tradCardBody(u)}
                            </div>
                        `).join('')}
                    </div>
                </div>
            `;
        }

        const noAction = !myTurn || !budget.action;
        const stabilizeTargets = board.units.filter(u => u.side === pc.side && isDowned(u) && !u.stable
            && (board.mode !== 'tactical' || Math.max(Math.abs(u.x - pc.x), Math.abs(u.y - pc.y)) <= 1));
        const formButtons = Object.entries(pc.formLoadouts || {}).map(([fid, lo]) => (
            `<button type="button" class="gf-btn-xs ${pc.activeFormId === fid ? 'gf-btn-primary' : ''}" data-form="${esc(fid)}" ${noAction || pc.activeFormId === fid ? 'disabled' : ''} title="${esc(`${lo.replaceSkills ? 'Full-Shift' : 'Additive Aspect'} · ${lo.duration?.mode === 'rounds' ? `${lo.duration.rounds} rounds` : lo.duration?.mode === 'combat' ? 'this fight only' : 'at will'}: ${(lo.skillNames || []).join(', ') || 'no form skills'}`)}"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> ${esc(lo.name)}</button>`
        )).join('') + (pc.activeFormId ? `<button type="button" class="gf-btn-xs" data-form="" ${noAction ? 'disabled' : ''}>Revert Form</button>` : '');
        const turnHtml = `<div class="gf-turn-info"><strong>Round ${board.round}</strong> · ${esc(activeName)}${aiBusy ? ' · <em>Enemies are acting…</em>' : ''}${myTurn ? ` · ${esc(pc.name)}: ${esc(describeBudget(pc))}` : ''}${pc.activeFormId ? ` · Form: ${esc(pc.formLoadouts?.[pc.activeFormId]?.name || pc.activeFormId)}${pc.formRoundsLeft != null ? ` (${pc.formRoundsLeft} rd left)` : pc.formLoadouts?.[pc.activeFormId]?.duration?.mode === 'combat' ? ' (this fight)' : ''}` : ''}</div>`;
        const errorHtml = lastError ? `<div class="gf-action-error" style="color:var(--gf-danger);">${esc(lastError)}</div>` : '';
        const previewHtml = prevObj.legal
            ? (prevObj.hitPct !== undefined
                ? (prevObj.skillName
                    ? `Preview: ${esc(prevObj.skillName)} | Hit ${prevObj.hitPct}%${prevObj.saveDc ? ` | ${prevObj.saveAbility.toUpperCase()} DC ${prevObj.saveDc}` : ''}${prevObj.maxDmg ? ` | Dmg ${prevObj.minDmg}–${prevObj.maxDmg}${prevObj.damageType ? ` ${esc(prevObj.damageType)}` : ''}` : ''}${prevObj.modeNote ? ` | ${esc(prevObj.modeNote)}` : ''}`
                    : `Preview: ${prevObj.attacks}x Strike | Hit ${prevObj.hitPct}% (Crit ${prevObj.critPct}%) | Est Dmg ${prevObj.minDmg}–${prevObj.maxDmg} (avg ${prevObj.avgDmg})${prevObj.modeNote ? ` | ${esc(prevObj.modeNote)}` : ''}`)
                : prevObj.skillName
                    ? `Preview: ${esc(prevObj.skillName)}${prevObj.saveDc ? ` | ${prevObj.saveAbility.toUpperCase()} DC ${prevObj.saveDc} (Fail ${prevObj.saveFailPct ?? '?'}%)` : ''}${prevObj.maxDmg ? ` | Dmg ${prevObj.minDmg}–${prevObj.maxDmg}${prevObj.damageType ? ` ${esc(prevObj.damageType)}` : ''}` : ''}${prevObj.maxHeal ? ` | Heal ${prevObj.minHeal}–${prevObj.maxHeal}` : ''}`
                    : 'Ready')
            : `Blocked: ${esc(prevObj.reason)}`;

        overlayEl.innerHTML = `
            <div class="gf-modal gf-combat-modal">
                <div class="gf-modal-header">
                    <strong>${board.mode === 'tactical' ? 'Tactical Grid Combat' : 'Traditional Turn-Based Combat'} — Round ${board.round}</strong>
                    <div class="gf-header-right">
                        <button type="button" class="gf-btn-xs gf-export-state" title="Download the full board state as JSON">Export State</button>
                        <button type="button" class="gf-btn-xs gf-toggle-ledger">Resource Ledger (${board.resourceLedger.spent.length})</button>
                        <button type="button" class="gf-btn-xs gf-finish-combat">${board.finished ? 'Commit & Close' : 'End / Flee'}</button>
                    </div>
                </div>
                <div class="gf-combat-body">
                    <div class="gf-combat-main">
                        ${deployBanner}
                        ${initStrip}
                        ${telegraphBanner}
                        ${gridHtml}
                        ${turnHtml}
                        <div class="gf-action-preview">${previewHtml}</div>
                        ${errorHtml}
                        <div class="gf-combat-toolbar">
                            <button type="button" class="gf-btn-xs ${selectedAction.type === 'multiattack' ? 'gf-btn-primary' : ''}" data-act="multiattack" ${noAction ? 'disabled' : ''}>Strike (${pc.attacksPerRound}x APR)</button>
                            ${board.mode === 'tactical' ? `<button type="button" class="gf-btn-xs ${selectedAction.type === 'move' ? 'gf-btn-primary' : ''}" data-act="move" ${!myTurn || budget.move <= 0 ? 'disabled' : ''}>Move <small>${budget.move}</small></button>` : ''}
                            ${board.mode === 'tactical' ? `<button type="button" class="gf-btn-xs" data-act="dash" ${noAction ? 'disabled' : ''} title="Spend your action to double your movement this turn.">Dash</button>` : ''}
                            ${skills.map(s => {
                                const saveLabel = typeof s.save === 'string'
                                    ? s.save.toUpperCase()
                                    : (s.save?.ability ? `${String(s.save.ability).toUpperCase()}${s.save.dc ? ` DC ${s.save.dc}` : ''}` : '');
                                const eff = [
                                    s.damage ? `Dmg: ${s.damage}` : '',
                                    s.heal ? `Heal: ${s.heal}` : '',
                                    saveLabel ? `Save: ${saveLabel}` : '',
                                    s.area ? `Area: ${s.area.shape} (${s.area.radius || s.area.length || 1})` : '',
                                    s.slotLevel ? `Cost: L${s.slotLevel} slot` : '',
                                ].filter(Boolean).join(' • ');
                                const usesLabel = describeSkillUses(pc, s, s.id);
                                const cost = getSkillCost(pc, s, s.id);
                                const bonus = isBonusActionSkill(s);
                                const spent = (cost.slotLevel
                                    ? (pc.spellSlots?.[cost.slotLevel]?.cur ?? 0) <= 0
                                    : Boolean(cost.uses && cost.uses.cur <= 0))
                                    || !myTurn || (bonus ? !budget.bonus : !budget.action);
                                const tip = tipAttr({ title: s.name, badge: s.type || 'Skill', description: s.description || '', effect: [s.effectSummary || eff, usesLabel].filter(Boolean).join(' • ') });
                                return `<button type="button" class="gf-btn-xs ${selectedAction.skillId === s.id ? 'gf-btn-primary' : ''}" data-skill="${esc(s.id)}" ${spent ? 'disabled' : ''} ${tip}>${esc(s.name)}${s.area ? ` (${esc(s.area.shape)})` : ''} <small>${esc(usesLabel)}${bonus ? ' · bonus' : ''}</small></button>`;
                            }).join('')}
                            ${consumables.map((it, idx) => `<button type="button" class="gf-btn-xs gf-item-btn" data-item-idx="${idx}" ${noAction ? 'disabled' : ''} title="${esc(it.description || it.name)}"><i class="fa-solid fa-flask" aria-hidden="true"></i> ${esc(it.name || 'Item')} <small>x${it.qty}</small></button>`).join('')}
                            ${formButtons}
                            ${stabilizeTargets.map(d => `<button type="button" class="gf-btn-xs gf-stabilize-btn" data-stabilize="${esc(d.id)}" ${noAction ? 'disabled' : ''} title="DC 10 check to stop ${esc(d.name)}'s death saves">✚ Stabilize ${esc(d.name)}</button>`).join('')}
                            <button type="button" class="gf-btn-xs" data-act="defend" ${noAction ? 'disabled' : ''} title="Attacks against you have disadvantage until your next turn.">Defend</button>
                            <button type="button" class="gf-btn-xs" data-act="wait" ${!myTurn ? 'disabled' : ''} title="End this character's turn.">Wait</button>
                            <button type="button" class="gf-btn-xs" data-act="flee" ${noAction ? 'disabled' : ''} title="Leave the battle. If every ally flees, the fight ends in a retreat.">Flee</button>
                            <button type="button" class="gf-btn-xs gf-obs-btn">${pc.observing ? '⚔ Join Fight' : '👁 Observe'}</button>
                            <button type="button" class="gf-btn-xs gf-surr-btn"><i class="fa-solid fa-flag" aria-hidden="true"></i> Surrender</button>
                            <button type="button" class="gf-btn-xs gf-defect-btn"><i class="fa-solid fa-shuffle" aria-hidden="true"></i> Switch Sides</button>
                            <button type="button" class="gf-btn-xs gf-btn-primary" data-act="end_round" ${aiBusy || board.finished ? 'disabled' : ''}>${board.turnStyle === 'initiative' ? 'End Turn →' : 'End Player Phase →'}</button>
                        </div>
                    </div>
                    <div class="gf-combat-side">
                        ${unitCardHtml(board, pc, { heading: myTurn ? 'Acting' : 'Selected' })}
                        ${inspectUnit && inspectUnit.id !== pc.id ? unitCardHtml(board, inspectUnit, { heading: 'Inspecting', pinned: inspectUnit.id === inspectId }) : ''}
                        <div class="gf-section-label">Combat Log</div>
                        <div class="gf-combat-log">${board.log.slice(-14).map(l => `<div>${esc(l)}</div>`).join('')}</div>
                        ${showLedger ? `<div class="gf-section-label">Resource Ledger</div><pre class="gf-pre">${esc(JSON.stringify(board.resourceLedger, null, 2))}</pre>` : ''}
                    </div>
                </div>
            </div>
        `;

        overlayEl.querySelectorAll('[data-inspect-id]').forEach(chip => {
            chip.addEventListener('click', () => {
                const id = chip.dataset.inspectId;
                const u = board.units.find(x => x.id === id);
                // Picking one of your own idle allies in phased mode makes it the acting unit.
                if (u && u.side === 'ally' && !u.defeated && !isAiControlled(board, u) && board.turnStyle !== 'initiative') {
                    selectedAllyId = u.id;
                    inspectId = null;
                } else {
                    inspectId = inspectId === id ? null : id;
                }
                render();
            });
        });
        overlayEl.querySelector('.gf-unpin-card')?.addEventListener('click', () => {
            inspectId = null;
            render();
        });

        overlayEl.querySelector('.gf-export-state')?.addEventListener('click', () => {
            const blob = new Blob([JSON.stringify(board, null, 2)], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `gf-combat-round${board.round}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        });
        overlayEl.querySelectorAll('[data-stabilize]').forEach(btn => btn.addEventListener('click', () => {
            commit(executeAction(board, { actorId: pc.id, type: 'stabilize', targetId: btn.dataset.stabilize }));
        }));

        overlayEl.querySelector('.gf-toggle-ledger').addEventListener('click', () => {
            showLedger = !showLedger;
            render();
        });
        overlayEl.querySelector('.gf-finish-combat').addEventListener('click', () => {
            runtime.finishCombat(board.outcome || 'fled');
        });
        overlayEl.querySelector('.gf-obs-btn')?.addEventListener('click', () => {
            runtime.setActiveCombat(setUnitObserving(board, pc.id, !pc.observing).board);
        });
        overlayEl.querySelector('.gf-surr-btn')?.addEventListener('click', () => {
            const surr = surrenderEncounter(board).board;
            runtime.setActiveCombat(surr);
            runtime.finishCombat('surrender');
        });
        overlayEl.querySelector('.gf-defect-btn')?.addEventListener('click', () => {
            const def = switchSidesEncounter(board, pc.id).board;
            runtime.setActiveCombat(def);
            runtime.finishCombat('defected');
        });

        overlayEl.querySelectorAll('[data-act]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const act = btn.dataset.act;
                if (act === 'defend' || act === 'dash' || act === 'flee' || act === 'wait') {
                    commit(executeAction(board, { actorId: pc.id, type: act }));
                    return;
                }
                if (act === 'end_round') {
                    lastError = '';
                    const res = board.turnStyle === 'initiative'
                        ? (board.activeUnitId === pc.id ? endTurn(board, pc.id) : { ok: true, board })
                        : endPlayerPhase(board);
                    commit(res);
                    return;
                }
                selectedAction = { type: act, skillId: null };
                lastError = '';
                render();
            });
        });

        overlayEl.querySelectorAll('[data-form]').forEach(btn => {
            btn.addEventListener('click', () => {
                const formId = btn.dataset.form;
                commit(executeAction(board, formId
                    ? { actorId: pc.id, type: 'transform', formId }
                    : { actorId: pc.id, type: 'revert_form' }));
            });
        });

        overlayEl.querySelectorAll('[data-skill]').forEach(btn => {
            btn.addEventListener('click', () => {
                selectedAction = { type: 'skill', skillId: btn.dataset.skill };
                lastError = '';
                const sk = board.skills?.[btn.dataset.skill];
                // Self-only skills fire right away; others wait for a target click.
                if (sk && getSkillTargetRole(sk) === 'self') {
                    commit(executeAction(board, { actorId: pc.id, type: 'skill', skillId: sk.id, targetId: pc.id }));
                    return;
                }
                render();
            });
        });

        overlayEl.querySelector('.gf-start-battle')?.addEventListener('click', () => {
            runtime.setActiveCombat(finishDeployment(board).board);
        });
        overlayEl.querySelectorAll('.gf-ally-card').forEach(card => {
            card.addEventListener('click', () => {
                if (selectedAction.type === 'skill' && role !== 'hostile') {
                    commit(executeAction(board, { actorId: pc.id, type: 'skill', skillId: selectedAction.skillId, targetId: card.dataset.allyId }));
                    return;
                }
                selectedAllyId = card.dataset.allyId;
                lastError = '';
                render();
            });
        });
        overlayEl.querySelectorAll('.gf-item-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const it = consumables[Number(btn.dataset.itemIdx)];
                if (!it) return;
                commit(executeAction(board, { actorId: pc.id, type: 'use_item', itemId: it.id, targetId: pc.id }));
            });
        });

        // Tactical grid cell hover & click
        overlayEl.querySelectorAll('.gf-grid-cell').forEach(cell => {
            const x = Number(cell.dataset.x);
            const y = Number(cell.dataset.y);
            cell.addEventListener('mouseenter', () => {
                if (selectedAction.type !== 'move' && (!hoveredCell || hoveredCell.x !== x || hoveredCell.y !== y)) {
                    hoveredCell = { x, y };
                    render();
                }
            });
            cell.addEventListener('click', () => {
                const clickedUnit = board.units.find(u => onBoard(u) && u.x === x && u.y === y);
                const supportSkill = selectedAction.type === 'skill' && role !== 'hostile';
                if (clickedUnit && clickedUnit.side === 'ally' && clickedUnit.id !== pc.id && !supportSkill && !clickedUnit.defeated
                    && !isAiControlled(board, clickedUnit) && (board.turnStyle !== 'initiative' || board.phase === 'deployment')) {
                    selectedAllyId = clickedUnit.id;
                    lastError = '';
                    render();
                    return;
                }
                if (board.phase === 'deployment') {
                    const res = deployUnit(board, pc.id, x, y);
                    lastError = res.ok ? '' : res.reason;
                    if (res.ok) runtime.setActiveCombat(res.board);
                    else render();
                    return;
                }
                if ((selectedAction.type === 'attack' || selectedAction.type === 'multiattack') && (!clickedUnit || clickedUnit.side === pc.side)) {
                    lastError = 'Click an enemy to attack.';
                    render();
                    return;
                }
                commit(executeAction(board, {
                    actorId: pc.id,
                    type: selectedAction.type,
                    skillId: selectedAction.skillId,
                    targetId: clickedUnit?.id,
                    targetCell: { x, y },
                }));
            });
        });

        // Traditional mode enemy click
        overlayEl.querySelectorAll('.gf-enemy-card').forEach(card => {
            card.addEventListener('click', () => {
                commit(executeAction(board, {
                    actorId: pc.id,
                    type: selectedAction.type,
                    skillId: selectedAction.skillId,
                    targetId: card.dataset.targetId,
                }));
            });
        });

        // Kick off AI turns that are already due (e.g. an enemy won initiative).
        if (!aiBusy && !board.finished && board !== lastAutoRunBoard && getPendingAiUnitIds(board).length) {
            lastAutoRunBoard = board;
            setTimeout(() => runAiTurns(runtime.getActiveCombat() || board), 0);
        }
    }

    function renderLewdBoard(board) {
        if (!overlayEl) {
            overlayEl = document.createElement('div');
            overlayEl.id = 'gf-combat-overlay';
            overlayEl.className = 'gf-modal-backdrop';
            document.body.appendChild(overlayEl);
        }

        const pc = board.participants[0];
        const partner = board.participants[1] || board.participants[0];
        const legal = listLegalLewdActions(board, pc.id, partner.id);

        overlayEl.innerHTML = `
            <div class="gf-modal gf-modal-sm">
                <div class="gf-modal-header">
                    <strong>Intimate Contest (${esc(board.mode)}) — Round ${board.round}</strong>
                    <button type="button" class="gf-btn-xs gf-safeword-btn" style="background:var(--gf-danger);color:#fff;">Safe Word / Stop</button>
                </div>
                <div class="gf-modal-body">
                    ${board.participants.map(p => `
                        <div class="gf-card">
                            <div class="gf-card-title">${esc(p.name)} <span class="gf-badge">${esc(p.posture)}</span></div>
                            <div class="gf-kv"><span>Stamina</span><span>${p.stamina}/${p.maxStamina}</span></div>
                            <div class="gf-kv"><span>Arousal</span><span>${p.arousal}/${p.maxArousal}</span></div>
                            <div class="gf-kv"><span>Poise</span><span>${p.poise}/${p.maxPoise}</span></div>
                        </div>
                    `).join('')}
                    <div class="gf-chips">
                        ${legal.map(t => `<button type="button" class="gf-btn-xs gf-lewd-act" data-tech="${t.id}">${esc(t.name)}</button>`).join('')}
                    </div>
                    <div class="gf-combat-log">${board.log.slice(-8).map(l => `<div>${esc(l)}</div>`).join('')}</div>
                </div>
                <div class="gf-modal-footer">
                    <button type="button" class="gf-btn gf-lewd-finish">${board.finished ? 'Commit & Close' : 'Conclude'}</button>
                </div>
            </div>
        `;

        overlayEl.querySelector('.gf-safeword-btn').addEventListener('click', () => {
            const stopped = triggerSafeWord(board).board;
            runtime.finishLewdCombat(stopped);
        });
        overlayEl.querySelector('.gf-lewd-finish').addEventListener('click', () => {
            runtime.finishLewdCombat(board);
        });
        overlayEl.querySelectorAll('.gf-lewd-act').forEach(btn => {
            btn.addEventListener('click', () => {
                const res = executeLewdAction(board, { actorId: pc.id, targetId: partner.id, techniqueId: btn.dataset.tech });
                if (res.ok) runtime.setActiveLewdCombat(res.board);
            });
        });
    }

    function render() {
        const primary = runtime.getActiveCombat();
        const lewd = runtime.getActiveLewdCombat();
        if (primary) {
            renderPrimaryBoard(primary);
        } else if (lewd) {
            if (typeof renderLewdOverlay === 'function') {
                if (!overlayEl) {
                    overlayEl = document.createElement('div');
                    overlayEl.id = 'gf-combat-overlay';
                    overlayEl.className = 'gf-modal-backdrop';
                    document.body.appendChild(overlayEl);
                }
                renderLewdOverlay({
                    overlayEl,
                    board: lewd,
                    runtime,
                    closeOverlay,
                    onUpdate: (nextBoard) => runtime.setActiveLewdCombat(nextBoard),
                    onFinish: (finalBoard) => runtime.finishLewdCombat(finalBoard),
                });
            } else {
                renderLewdBoard(lewd);
            }
        } else {
            closeOverlay();
        }
    }

    return { render };
}
