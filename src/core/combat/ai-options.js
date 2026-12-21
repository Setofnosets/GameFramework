/**
 * The legal moves an AI-controlled unit has right now, as a numbered menu.
 * The LLM combat agent picks from this list instead of inventing actions, so whatever it
 * chooses is already known to be legal; the local AI remains the fallback.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { previewAction, isDowned } from './combat-engine.js';
import { getReachableCells } from './procedural-terrain.js';
import { chebyshevDistance } from './aoe.js';
import { ensureBudget, isBonusActionSkill } from './turns.js';

function label(parts) {
    return parts.filter(Boolean).join(' ');
}

/**
 * @returns {Array<{ action: object, label: string }>} legal actions for the unit's current turn.
 */
export function listLegalActions(board, unitId, { maxMoves = 8 } = {}) {
    const actor = board?.units?.find(u => u.id === unitId && !u.defeated);
    if (!actor) return [];
    const enforce = board.enforceTurns !== false;
    const budget = enforce ? ensureBudget({ ...actor, budget: actor.budget ? { ...actor.budget } : null }) : { move: actor.move, action: true, bonus: true };
    const out = [];
    const foes = board.units.filter(u => !u.defeated && !u.observing && u.side !== actor.side);
    const friends = board.units.filter(u => u.side === actor.side && (!u.defeated || isDowned(u)));

    if (budget.action) {
        const type = actor.attacksPerRound > 1 ? 'multiattack' : 'attack';
        for (const f of foes) {
            const act = { actorId: actor.id, type, targetId: f.id };
            const pv = previewAction(board, actor.id, act);
            if (!pv.legal) continue;
            out.push({ action: act, label: label([`Strike ${f.name}`, `(${f.hp}/${f.maxHp} HP)`, `hit ${pv.hitPct}%`, `dmg ${pv.minDmg}-${pv.maxDmg}`, pv.modeNote ? `· ${pv.modeNote}` : '']) });
        }
    }

    for (const id of actor.skillIds || []) {
        const skill = board.skills?.[id];
        if (!skill || skill.mechanics?.passive) continue;
        const bonus = isBonusActionSkill(skill);
        if (bonus ? !budget.bonus : !budget.action) continue;
        const pool = skill.heal || skill.mechanics?.kind === 'buff' ? friends : foes;
        const seen = new Set();
        for (const t of pool) {
            const act = { actorId: actor.id, type: 'skill', skillId: id, targetId: t.id, targetCell: { x: t.x, y: t.y } };
            const pv = previewAction(board, actor.id, act);
            if (!pv.legal) continue;
            const key = (pv.affectedUnitIds || []).slice().sort().join(',');
            if (seen.has(key)) continue;
            seen.add(key);
            const hits = (pv.affectedUnitIds || []).map(uid => board.units.find(u => u.id === uid)?.name).filter(Boolean);
            out.push({
                action: act,
                label: label([
                    `${skill.name}${bonus ? ' (bonus action)' : ''} on ${hits.join(', ') || t.name}`,
                    pv.maxHeal ? `heal ${pv.minHeal}-${pv.maxHeal}` : '',
                    pv.maxDmg ? `dmg ${pv.minDmg}-${pv.maxDmg}${pv.damageType ? ` ${pv.damageType}` : ''}` : '',
                    pv.hitPct != null ? `hit ${pv.hitPct}%` : '',
                    pv.saveDc ? `${String(pv.saveAbility || '').toUpperCase()} DC ${pv.saveDc}` : '',
                ]),
            });
        }
    }

    if (budget.action) {
        for (const d of friends.filter(u => isDowned(u) && !u.stable)) {
            if (board.mode === 'tactical' && chebyshevDistance(actor, d) > 1) continue;
            out.push({ action: { actorId: actor.id, type: 'stabilize', targetId: d.id }, label: `Stabilize dying ${d.name}` });
        }
    }

    if (board.mode === 'tactical' && board.grid && budget.move > 0) {
        const cells = getReachableCells(board, actor);
        const picks = [];
        for (const f of foes) {
            const near = cells.slice().sort((a, b) => chebyshevDistance(a, f) - chebyshevDistance(b, f))[0];
            if (near) picks.push({ c: near, why: `toward ${f.name}` });
        }
        const far = cells.slice().sort((a, b) => Math.min(...foes.map(f => chebyshevDistance(b, f))) - Math.min(...foes.map(f => chebyshevDistance(a, f))))[0];
        if (far) picks.push({ c: far, why: 'away from enemies' });
        const tele = new Set((board.bossTelegraph?.cells || []).map(c => `${c.x},${c.y}`));
        const seen = new Set();
        for (const { c, why } of picks) {
            const key = `${c.x},${c.y}`;
            if (seen.has(key) || picks.length > maxMoves * 2) continue;
            seen.add(key);
            out.push({ action: { actorId: actor.id, type: 'move', targetCell: { x: c.x, y: c.y } }, label: `Move to (${c.x},${c.y}) ${why}${tele.has(key) ? ' [inside the telegraphed area!]' : ''}` });
            if (seen.size >= maxMoves) break;
        }
    }

    if (budget.action) {
        out.push({ action: { actorId: actor.id, type: 'defend' }, label: 'Defend (attacks against you have disadvantage)' });
        if (actor.hp <= actor.maxHp * 0.25) out.push({ action: { actorId: actor.id, type: 'flee' }, label: 'Flee the battle' });
    }
    out.push({ action: { actorId: actor.id, type: 'wait' }, label: 'End turn' });
    return out;
}
