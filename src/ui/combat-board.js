/**
 * Interactive Combat Board Overlays:
 * - Tactical Grid Board (CSS grid, terrain, Burst/Cone/Line AOE hover preview, Action Preview, Multiattack/APR, Save-DC spells, Resource Ledger)
 * - Traditional Turn-Based JRPG/SMT Board (sharing Action Previews, APR, Save DC, Resource Ledger)
 * - Opt-In Lewd Combat Board (Stamina/Arousal/Poise, postures, hard-limit gated techniques, Safe Word / Stop)
 */

import {
    previewAction,
    executeAction,
    chooseLocalAiAction,
    advanceRound,
    setUnitObserving,
    surrenderEncounter,
    switchSidesEncounter,
    describeSkillUses,
    getSkillCost,
    deployUnit,
    finishDeployment,
} from '../core/combat/combat-engine.js';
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

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

export function createCombatBoardController(runtime, { renderLewdOverlay = null } = {}) {
    let overlayEl = null;
    let selectedAction = { type: 'multiattack', skillId: null };
    let selectedAllyId = null;
    let hoveredCell = null;
    let showLedger = false;

    function closeOverlay() {
        if (overlayEl) {
            overlayEl.remove();
            overlayEl = null;
        }
    }

    async function runEnemyTurns(board) {
        const cfg = runtime.getConfig?.() || {};
        const useAgent = Boolean(cfg.decisions?.enabled && cfg.decisions?.tasks?.combatAi?.enabled && typeof runtime.chooseAiTurnWithAgent === 'function');
        let cur = board;
        for (const u of cur.units) {
            if (cur.finished) break;
            if (u.side === 'enemy' && !u.defeated && !u.actedThisRound) {
                const act = useAgent
                    ? (await runtime.chooseAiTurnWithAgent({ board: cur, unitId: u.id }).catch(() => null)) || chooseLocalAiAction(cur, u.id)
                    : chooseLocalAiAction(cur, u.id);
                if (act) cur = executeAction(cur, act).board;
            }
        }
        if (!cur.finished) cur = advanceRound(cur);
        return cur;
    }

    function renderPrimaryBoard(board) {
        if (!overlayEl) {
            overlayEl = document.createElement('div');
            overlayEl.id = 'gf-combat-overlay';
            overlayEl.className = 'gf-modal-backdrop';
            document.body.appendChild(overlayEl);
        }

        const livingAllies = board.units.filter(u => u.side === 'ally' && !u.defeated);
        const pc = livingAllies.find(u => u.id === selectedAllyId) || livingAllies[0] || board.units[0];
        selectedAllyId = pc?.id || null;
        const enemies = board.units.filter(u => u.side === 'enemy' && !u.defeated);
        const defaultTarget = enemies[0];

        const prevObj = previewAction(board, pc.id, {
            ...selectedAction,
            targetId: defaultTarget?.id,
            targetCell: hoveredCell || (defaultTarget ? { x: defaultTarget.x, y: defaultTarget.y } : { x: pc.x, y: pc.y }),
        });

        const aoeSet = new Set((prevObj.affectedCells || []).map(c => `${c.x},${c.y}`));
        const moveSet = selectedAction.type === 'move' && board.mode === 'tactical'
            ? new Set(getReachableCells(board, pc).map(c => `${c.x},${c.y}`))
            : new Set();
        const atkSet = (selectedAction.type === 'multiattack' || selectedAction.type === 'attack') && board.mode === 'tactical'
            ? new Set(getTargetableCells(board, pc, pc.range).map(c => `${c.x},${c.y}`))
            : new Set();
        const skills = (pc.skillIds || []).map(id => board.skills?.[id]).filter(Boolean);
        const consumables = (pc.items || []).filter(it => it && it.qty > 0);

        const deployBanner = board.phase === 'deployment'
            ? `<div class="gf-card gf-deploy-banner" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <span><strong>Deployment Phase</strong> — Click highlighted left-lane cells to position ${esc(pc.name)}.</span>
                <button type="button" class="gf-btn-xs gf-btn-primary gf-start-battle">Start Battle</button>
            </div>`
            : '';

        const initStrip = board.turnStyle === 'initiative' && board.initiativeOrder?.length
            ? `<div class="gf-chips gf-init-strip" style="margin-bottom:6px;">
                ${board.initiativeOrder.map(o => {
                    const u = board.units.find(x => x.id === o.unitId);
                    if (!u || u.defeated) return '';
                    const active = board.activeUnitId === u.id ? 'gf-btn-primary' : '';
                    return `<span class="gf-chip ${active}">${esc(u.name)} (${o.roll})</span>`;
                }).join('')}
            </div>`
            : '';

        const telegraphBanner = board.bossTelegraph
            ? `<div class="gf-card gf-telegraph-banner" style="border-color:var(--gf-danger);margin-bottom:6px;">
                <strong><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> Boss Telegraph:</strong> ${esc(board.bossTelegraph.warning || board.bossTelegraph.name)}
            </div>`
            : '';

        let gridHtml = '';
        if (board.mode === 'tactical' && board.grid) {
            const { width, height, cells } = board.grid;
            const unitByPos = new Map(board.units.filter(u => !u.defeated).map(u => [`${u.x},${u.y}`, u]));
            const rows = [];
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const key = `${x},${y}`;
                    const u = unitByPos.get(key);
                    const isAoe = aoeSet.has(key);
                    const isMove = moveSet.has(key);
                    const isAtk = atkSet.has(key);
                    const terr = cells[y][x];
                    const classes = [
                        'gf-grid-cell',
                        `gf-terr-${terr}`,
                        isAoe ? 'gf-aoe-cell' : '',
                        isMove ? 'gf-move-cell' : '',
                        isAtk ? 'gf-atk-cell' : '',
                    ].filter(Boolean).join(' ');
                    rows.push(`
                        <div class="${classes}" data-x="${x}" data-y="${y}">
                            ${u ? `<span class="gf-token gf-side-${u.side} ${u.id === pc.id ? 'gf-token-selected' : ''}" data-unit-id="${u.id}" title="${esc(u.name)} (${u.hp}/${u.maxHp} HP)">${esc(u.name.slice(0, 3))}</span>` : ''}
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
                        ${board.units.filter(u => u.side === 'ally').map(u => `
                            <div class="gf-card gf-ally-card ${u.id === pc.id ? 'gf-btn-primary' : ''} ${u.defeated ? 'gf-diff-disabled' : ''}" data-ally-id="${u.id}">
                                <strong>${esc(u.name)}</strong>
                                <div class="gf-kv"><span>HP</span><span>${u.hp}/${u.maxHp}</span></div>
                                <div class="gf-kv"><span>Willpower</span><span>${u.willpower}/${u.maxWillpower}</span></div>
                            </div>
                        `).join('')}
                    </div>
                    <div class="gf-trad-col">
                        <div class="gf-section-label">Enemies</div>
                        ${board.units.filter(u => u.side === 'enemy').map(u => `
                            <div class="gf-card gf-enemy-card ${u.defeated ? 'gf-diff-disabled' : ''}" data-target-id="${u.id}">
                                <strong>${esc(u.name)}</strong>
                                <div class="gf-kv"><span>HP</span><span>${u.hp}/${u.maxHp}</span></div>
                                <div class="gf-kv"><span>Willpower</span><span>${u.willpower}/${u.maxWillpower}</span></div>
                            </div>
                        `).join('')}
                    </div>
                </div>
            `;
        }

        const previewHtml = prevObj.legal
            ? (prevObj.hitPct !== undefined
                ? `Preview: ${prevObj.attacks}x Strike | Hit ${prevObj.hitPct}% (Crit ${prevObj.critPct}%) | Est Dmg ${prevObj.minDmg}–${prevObj.maxDmg} (avg ${prevObj.avgDmg})`
                : prevObj.skillName
                    ? `Preview: ${esc(prevObj.skillName)}${prevObj.saveDc ? ` | ${prevObj.saveAbility.toUpperCase()} DC ${prevObj.saveDc} (Fail ${prevObj.saveFailPct ?? '?'}%)` : ''}${prevObj.maxDmg ? ` | Dmg ${prevObj.minDmg}–${prevObj.maxDmg}` : ''}${prevObj.maxHeal ? ` | Heal ${prevObj.minHeal}–${prevObj.maxHeal}` : ''}`
                    : 'Ready')
            : `Blocked: ${esc(prevObj.reason)}`;

        overlayEl.innerHTML = `
            <div class="gf-modal gf-combat-modal">
                <div class="gf-modal-header">
                    <strong>${board.mode === 'tactical' ? 'Tactical Grid Combat' : 'Traditional Turn-Based Combat'} — Round ${board.round}</strong>
                    <div class="gf-header-right">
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
                        <div class="gf-action-preview">${previewHtml}</div>
                        <div class="gf-combat-toolbar">
                            <button type="button" class="gf-btn-xs ${selectedAction.type === 'multiattack' ? 'gf-btn-primary' : ''}" data-act="multiattack">Strike (${pc.attacksPerRound}x APR)</button>
                            ${board.mode === 'tactical' ? `<button type="button" class="gf-btn-xs ${selectedAction.type === 'move' ? 'gf-btn-primary' : ''}" data-act="move">Move</button>` : ''}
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
                                const spent = cost.slotLevel
                                    ? (pc.spellSlots?.[cost.slotLevel]?.cur ?? 0) <= 0
                                    : Boolean(cost.uses && cost.uses.cur <= 0);
                                const tip = tipAttr({ title: s.name, badge: s.type || 'Skill', description: s.description || '', effect: [s.effectSummary || eff, usesLabel].filter(Boolean).join(' • ') });
                                return `<button type="button" class="gf-btn-xs ${selectedAction.skillId === s.id ? 'gf-btn-primary' : ''}" data-skill="${esc(s.id)}" ${spent ? 'disabled' : ''} ${tip}>${esc(s.name)}${s.area ? ` (${esc(s.area.shape)})` : ''} <small>${esc(usesLabel)}</small></button>`;
                            }).join('')}
                            ${consumables.map((it, idx) => `<button type="button" class="gf-btn-xs gf-item-btn" data-item-idx="${idx}" title="${esc(it.description || it.name)}"><i class="fa-solid fa-flask" aria-hidden="true"></i> ${esc(it.name || 'Item')} <small>x${it.qty}</small></button>`).join('')}
                            <button type="button" class="gf-btn-xs" data-act="defend">Defend</button>
                            <button type="button" class="gf-btn-xs gf-obs-btn">${pc.observing ? '⚔ Join Fight' : '👁 Observe'}</button>
                            <button type="button" class="gf-btn-xs gf-surr-btn"><i class="fa-solid fa-flag" aria-hidden="true"></i> Surrender</button>
                            <button type="button" class="gf-btn-xs gf-defect-btn"><i class="fa-solid fa-shuffle" aria-hidden="true"></i> Switch Sides</button>
                            <button type="button" class="gf-btn-xs gf-btn-primary" data-act="end_round">End Turn →</button>
                        </div>
                    </div>
                    <div class="gf-combat-side">
                        <div class="gf-section-label">Combat Log</div>
                        <div class="gf-combat-log">${board.log.slice(-14).map(l => `<div>${esc(l)}</div>`).join('')}</div>
                        ${showLedger ? `<div class="gf-section-label">Resource Ledger</div><pre class="gf-pre">${esc(JSON.stringify(board.resourceLedger, null, 2))}</pre>` : ''}
                    </div>
                </div>
            </div>
        `;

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
                if (act === 'defend') {
                    const next = executeAction(board, { actorId: pc.id, type: 'defend' }).board;
                    runtime.setActiveCombat(next);
                    return;
                }
                if (act === 'end_round') {
                    runtime.setActiveCombat(await runEnemyTurns(board));
                    return;
                }
                selectedAction = { type: act, skillId: null };
                render();
            });
        });

        overlayEl.querySelectorAll('[data-skill]').forEach(btn => {
            btn.addEventListener('click', () => {
                selectedAction = { type: 'skill', skillId: btn.dataset.skill };
                render();
            });
        });

        overlayEl.querySelector('.gf-start-battle')?.addEventListener('click', () => {
            runtime.setActiveCombat(finishDeployment(board).board);
        });
        overlayEl.querySelectorAll('.gf-ally-card').forEach(card => {
            card.addEventListener('click', () => {
                selectedAllyId = card.dataset.allyId;
                render();
            });
        });
        overlayEl.querySelectorAll('.gf-item-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const it = consumables[Number(btn.dataset.itemIdx)];
                if (!it) return;
                const res = executeAction(board, { actorId: pc.id, type: 'use_item', itemId: it.id, targetId: pc.id });
                if (res.ok) runtime.setActiveCombat(res.board);
            });
        });

        // Tactical grid cell hover & click
        overlayEl.querySelectorAll('.gf-grid-cell').forEach(cell => {
            const x = Number(cell.dataset.x);
            const y = Number(cell.dataset.y);
            cell.addEventListener('mouseenter', () => {
                if (selectedAction.type === 'skill' && (!hoveredCell || hoveredCell.x !== x || hoveredCell.y !== y)) {
                    hoveredCell = { x, y };
                    render();
                }
            });
            cell.addEventListener('click', () => {
                const clickedUnit = board.units.find(u => !u.defeated && u.x === x && u.y === y);
                if (clickedUnit && clickedUnit.side === 'ally' && clickedUnit.id !== pc.id && selectedAction.type !== 'skill') {
                    selectedAllyId = clickedUnit.id;
                    render();
                    return;
                }
                if (board.phase === 'deployment') {
                    const res = deployUnit(board, pc.id, x, y);
                    if (res.ok) runtime.setActiveCombat(res.board);
                    return;
                }
                const res = executeAction(board, {
                    actorId: pc.id,
                    type: selectedAction.type,
                    skillId: selectedAction.skillId,
                    targetId: clickedUnit?.id || defaultTarget?.id,
                    targetCell: { x, y },
                });
                if (res.ok) runtime.setActiveCombat(res.board);
            });
        });

        // Traditional mode enemy click
        overlayEl.querySelectorAll('.gf-enemy-card').forEach(card => {
            card.addEventListener('click', () => {
                const res = executeAction(board, {
                    actorId: pc.id,
                    type: selectedAction.type,
                    skillId: selectedAction.skillId,
                    targetId: card.dataset.targetId,
                });
                if (res.ok) runtime.setActiveCombat(res.board);
            });
        });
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
