/**
 * Canonical Combat Effect Template Engine.
 * Evaluates @variables, conditions, scaling, and canonical primitives:
 * damage, drain, heal, status, cure, terrain, summon, transform, defeat, log.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import { rollFormula } from '../dice/dice.js';
import { chebyshevDistance, inBounds } from './aoe.js';

function getStatusStacks(unit, statusName = '') {
    if (!unit?.statuses?.length) return 0;
    const targetLower = String(statusName || '').toLowerCase();
    let total = 0;
    for (const s of unit.statuses) {
        if (typeof s === 'string') {
            if (!targetLower || s.toLowerCase() === targetLower) total += 1;
        } else if (s && typeof s === 'object') {
            if (!targetLower || String(s.name || '').toLowerCase() === targetLower) {
                total += Number(s.stacks ?? 1);
            }
        }
    }
    return total;
}

/**
 * Computes tactical @variables for condition/scale evaluation.
 */
export function resolveCombatVariables(board, caster, target = null) {
    const units = (board?.units || []).filter(u => !u.defeated && !u.observing);
    const casterSide = caster?.side || 'ally';
    const enemies = units.filter(u => u.side !== casterSide);
    const alliesIncludingSelf = units.filter(u => u.side === casterSide);
    const allies = alliesIncludingSelf.filter(u => u.id !== caster?.id);

    const adjacentEnemies = caster
        ? enemies.filter(u => chebyshevDistance(caster, u) <= 1).length
        : 0;
    const adjacentAllies = caster
        ? allies.filter(u => chebyshevDistance(caster, u) <= 1).length
        : 0;

    const maxHp = Math.max(1, Number(caster?.maxHp ?? 1));
    const curHp = Math.max(0, Number(caster?.hp ?? 0));
    const missingHp = Math.max(0, maxHp - curHp);
    const hpPct = Math.round((curHp / maxHp) * 100);
    const missingHpPct = Math.round((missingHp / maxHp) * 100);

    const tMaxHp = Math.max(1, Number(target?.maxHp ?? 1));
    const tCurHp = Math.max(0, Number(target?.hp ?? 0));
    const targetHpPct = target ? Math.round((tCurHp / tMaxHp) * 100) : 100;
    const targetMissingHpPct = target ? Math.round(((tMaxHp - tCurHp) / tMaxHp) * 100) : 0;

    return {
        '@enemies': enemies.length,
        '@outnumbered': Math.max(0, enemies.length - alliesIncludingSelf.length),
        '@allies': allies.length,
        '@alliesIncludingSelf': alliesIncludingSelf.length,
        '@adjacentEnemies': adjacentEnemies,
        '@adjacentAllies': adjacentAllies,
        '@round': Number(board?.round ?? 1),
        '@missingHp': missingHp,
        '@missingHpPct': missingHpPct,
        '@hpPct': hpPct,
        '@targetMissingHpPct': targetMissingHpPct,
        '@targetHpPct': targetHpPct,
        '@level': Number(caster?.level ?? 1),
        '@targetStacks': getStatusStacks(target),
    };
}

function resolveVarValue(key, vars = {}) {
    if (typeof key === 'number') return key;
    const s = String(key || '').trim();
    if (s in vars) return Number(vars[s]) || 0;
    const withAt = s.startsWith('@') ? s : `@${s}`;
    if (withAt in vars) return Number(vars[withAt]) || 0;
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
}

/**
 * Evaluates a combat condition object or simple expression string against resolved @variables.
 */
export function evaluateCombatCondition(cond, vars = {}) {
    if (!cond) return true;
    if (typeof cond === 'boolean') return cond;

    if (typeof cond === 'string') {
        const m = cond.trim().match(/^(@?\w+)\s*(>=|<=|==|!=|>|<)\s*(-?\d+(?:\.\d+)?)$/);
        if (!m) return Boolean(resolveVarValue(cond, vars));
        return evaluateCombatCondition({ var: m[1], op: m[2], value: Number(m[3]) }, vars);
    }

    if (typeof cond === 'object') {
        if (Array.isArray(cond.all)) return cond.all.every(c => evaluateCombatCondition(c, vars));
        if (Array.isArray(cond.any)) return cond.any.some(c => evaluateCombatCondition(c, vars));
        if (cond.not) return !evaluateCombatCondition(cond.not, vars);

        const lhs = resolveVarValue(cond.var ?? cond.variable ?? cond.left, vars);
        const rhs = typeof cond.value === 'string' && cond.value.startsWith('@')
            ? resolveVarValue(cond.value, vars)
            : Number(cond.value ?? 0);
        const op = cond.op || cond.operator || '>=';

        switch (op) {
            case '>': return lhs > rhs;
            case '>=': return lhs >= rhs;
            case '<': return lhs < rhs;
            case '<=': return lhs <= rhs;
            case '==':
            case '=': return lhs === rhs;
            case '!=': return lhs !== rhs;
            default: return lhs >= rhs;
        }
    }

    return true;
}

/**
 * Evaluates a combat scaling rule against resolved @variables.
 */
export function evaluateCombatScale(scale, vars = {}) {
    if (!scale) return 0;
    if (typeof scale === 'number') return scale;
    const v = resolveVarValue(scale.var ?? scale.variable, vars);
    const factor = Number(scale.factor ?? scale.per ?? 1);
    const base = Number(scale.base ?? 0);
    let out = base + Math.floor(v * factor);
    if (scale.cap != null) out = Math.min(out, Number(scale.cap));
    if (scale.max != null) out = Math.min(out, Number(scale.max));
    if (scale.min != null) out = Math.max(out, Number(scale.min));
    return out;
}

function selectRoleTargets(board, role, { caster, target, areaCells }) {
    const sel = String(role || '$target');
    if (sel === '$caster' || sel === 'self') return caster ? [caster] : [];
    if (sel === '$target' || sel === 'target') return target && !target.defeated ? [target] : [];

    const cellSet = new Set((areaCells || []).map(c => `${c.x},${c.y}`));
    const inArea = (board.units || []).filter(u => !u.defeated && cellSet.has(`${u.x},${u.y}`));
    if (sel === '$area') return inArea.length ? inArea : (target && !target.defeated ? [target] : []);
    if (sel === '$areaHostile') {
        const hostiles = inArea.filter(u => u.side !== caster?.side);
        return hostiles.length ? hostiles : (target && !target.defeated && target.side !== caster?.side ? [target] : []);
    }
    if (sel === '$areaFriendly') {
        const friendlies = inArea.filter(u => u.side === caster?.side);
        return friendlies.length ? friendlies : (caster ? [caster] : []);
    }
    return target && !target.defeated ? [target] : [];
}

function applyStructuredStatus(unit, rawStatus) {
    if (!unit) return;
    unit.statuses = Array.isArray(unit.statuses) ? unit.statuses : [];
    const st = typeof rawStatus === 'string'
        ? { name: rawStatus, rounds: 2, stacks: 1, maxStacks: 1 }
        : {
            name: String(rawStatus.name || 'Status'),
            rounds: Math.max(1, Number(rawStatus.rounds ?? 2)),
            acBonus: Number(rawStatus.acBonus || 0),
            attackBonus: Number(rawStatus.attackBonus || 0),
            damageBonus: Number(rawStatus.damageBonus || 0),
            damageReduction: Math.max(0, Number(rawStatus.damageReduction || 0)),
            dotDice: String(rawStatus.dotDice || ''),
            behavior: String(rawStatus.behavior || ''),
            stacks: Math.max(1, Number(rawStatus.stacks ?? 1)),
            maxStacks: Math.max(1, Number(rawStatus.maxStacks ?? rawStatus.stacks ?? 1)),
        };

    const idx = unit.statuses.findIndex(s =>
        (typeof s === 'string' ? s : s?.name || '').toLowerCase() === st.name.toLowerCase()
    );
    if (idx >= 0) {
        const existing = unit.statuses[idx];
        if (typeof existing === 'object') {
            existing.rounds = Math.max(existing.rounds || 1, st.rounds);
            existing.stacks = Math.min(st.maxStacks, (existing.stacks || 1) + st.stacks);
            existing.acBonus = st.acBonus || existing.acBonus;
            existing.attackBonus = st.attackBonus || existing.attackBonus;
            existing.damageBonus = st.damageBonus || existing.damageBonus;
            existing.damageReduction = st.damageReduction || existing.damageReduction;
            existing.dotDice = st.dotDice || existing.dotDice;
            existing.behavior = st.behavior || existing.behavior;
        } else {
            unit.statuses[idx] = st;
        }
    } else {
        unit.statuses.push(st);
    }
}

/**
 * Executes an array of canonical effectTemplate primitives on `board` (mutates the cloned board in-place).
 */
export function executeEffectTemplate(board, {
    caster,
    target = null,
    targetCell = null,
    areaCells = [],
    primitives = [],
    rng = null,
} = {}) {
    const events = [];
    if (!Array.isArray(primitives) || !primitives.length) return { events };

    for (const prim of primitives) {
        if (!prim || typeof prim !== 'object') continue;
        const vars = resolveCombatVariables(board, caster, target);
        if (prim.condition && !evaluateCombatCondition(prim.condition, vars)) continue;

        const op = String(prim.op || prim.type || '').toLowerCase();
        const role = prim.to || prim.target || (op === 'heal' || op === 'transform' ? '$caster' : '$target');
        const recipients = selectRoleTargets(board, role, { caster, target, areaCells });
        const scaleBonus = prim.scale ? evaluateCombatScale(prim.scale, vars) : 0;

        if (op === 'damage') {
            for (const u of recipients) {
                const rolled = prim.formula || prim.amount ? rollFormula(String(prim.formula ?? prim.amount), rng).total : 0;
                const amt = Math.max(1, rolled + scaleBonus);
                const resType = prim.resource || 'hp';
                if (resType === 'willpower' || resType === 'both') {
                    u.willpower = Math.max(0, u.willpower - amt);
                    board.log.push(`${u.name} took ${amt} Willpower damage.`);
                }
                if (resType === 'hp' || resType === 'both') {
                    u.hp -= amt;
                    board.log.push(`${u.name} took ${amt} damage.`);
                }
                events.push({ op: 'damage', unitId: u.id, amount: amt, resource: resType });
            }
        } else if (op === 'drain') {
            const ratio = Number(prim.ratio ?? 1);
            let totalHealed = 0;
            for (const u of recipients) {
                const rolled = prim.formula || prim.amount ? rollFormula(String(prim.formula ?? prim.amount), rng).total : 0;
                const amt = Math.max(1, rolled + scaleBonus);
                // Overkill-capped drain: cannot heal more than target's remaining HP
                const actualDealt = Math.max(0, Math.min(u.hp, amt));
                u.hp -= amt;
                const healAmt = Math.floor(actualDealt * ratio);
                if (caster && healAmt > 0) {
                    caster.hp = Math.min(caster.maxHp, caster.hp + healAmt);
                    totalHealed += healAmt;
                }
                board.log.push(`${caster?.name || 'Caster'} drained ${amt} HP from ${u.name} (+${healAmt} HP).`);
                events.push({ op: 'drain', unitId: u.id, damage: amt, healed: healAmt });
            }
        } else if (op === 'heal') {
            for (const u of recipients) {
                const rolled = prim.formula || prim.amount ? rollFormula(String(prim.formula ?? prim.amount), rng).total : 0;
                const amt = Math.max(1, rolled + scaleBonus);
                if (prim.resource === 'willpower') {
                    u.willpower = Math.min(u.maxWillpower, u.willpower + amt);
                    board.log.push(`${u.name} recovered ${amt} Willpower.`);
                } else {
                    u.hp = Math.min(u.maxHp, u.hp + amt);
                    board.log.push(`${u.name} healed ${amt} HP.`);
                }
                events.push({ op: 'heal', unitId: u.id, amount: amt });
            }
        } else if (op === 'status') {
            const statusDef = prim.status || prim;
            for (const u of recipients) {
                applyStructuredStatus(u, statusDef);
                board.log.push(`${u.name} gained status ${statusDef.name || statusDef}.`);
                events.push({ op: 'status', unitId: u.id, name: statusDef.name || String(statusDef) });
            }
        } else if (op === 'cure') {
            const targetName = String(prim.name || prim.status || '').toLowerCase();
            for (const u of recipients) {
                const before = (u.statuses || []).length;
                u.statuses = (u.statuses || []).filter(s => {
                    const n = (typeof s === 'string' ? s : s?.name || '').toLowerCase();
                    if (targetName) return n !== targetName;
                    return !(typeof s === 'object' && (s.behavior || s.dotDice));
                });
                const removed = before - u.statuses.length;
                if (removed > 0) {
                    board.log.push(`${u.name} cured ${targetName || `${removed} affliction(s)`}.`);
                    events.push({ op: 'cure', unitId: u.id, removed });
                }
            }
        } else if (op === 'terrain' && board.grid) {
            const cells = areaCells?.length ? areaCells : (targetCell ? [targetCell] : []);
            const terrainType = String(prim.terrain || prim.terrainType || 'hazard');
            for (const c of cells) {
                if (inBounds(c.x, c.y, board.grid.width, board.grid.height)) {
                    board.grid.cells[c.y][c.x] = terrainType;
                }
            }
            if (cells.length) {
                board.log.push(`Terrain altered to ${terrainType} (${cells.length} cell${cells.length > 1 ? 's' : ''}).`);
                events.push({ op: 'terrain', terrainType, count: cells.length });
            }
        } else if (op === 'summon') {
            const spec = prim.unit || prim;
            const pos = targetCell || (caster ? { x: caster.x, y: caster.y } : { x: 0, y: 0 });
            const summonId = spec.id || `summon_${board.units.length}_${board.round}`;
            const maxHp = Math.max(1, Number(spec.maxHp ?? spec.hp ?? 12));
            const maxWp = Math.max(1, Number(spec.maxWillpower ?? 10));
            const summoned = {
                id: summonId,
                name: String(spec.name || 'Summoned Ally'),
                side: caster?.side || 'ally',
                control: caster?.control || 'player',
                hp: maxHp,
                maxHp,
                willpower: maxWp,
                maxWillpower: maxWp,
                ac: Number(spec.ac ?? 12),
                atkBonus: Number(spec.atkBonus ?? 3),
                damage: String(spec.damage || '1d6+1'),
                range: Math.max(1, Number(spec.range || 1)),
                move: Math.max(1, Number(spec.move || 5)),
                attacksPerRound: 1,
                iterativeBonuses: [Number(spec.atkBonus ?? 3)],
                spellDc: Number(spec.spellDc ?? 12),
                saves: { fort: 1, ref: 1, will: 1, ...(spec.saves || {}) },
                x: pos.x,
                y: pos.y,
                skillIds: Array.isArray(spec.skillIds) ? [...spec.skillIds] : [],
                passives: Array.isArray(spec.passives) ? [...spec.passives] : [],
                spellSlots: {},
                abilityUses: {},
                statuses: [],
                defeated: false,
                brokenReason: null,
                observing: false,
                switchedSides: false,
                actedThisRound: false,
                movedThisRound: false,
                summonedBy: caster?.id || null,
            };
            board.units.push(summoned);
            board.log.push(`${caster?.name || 'Caster'} summoned ${summoned.name}!`);
            events.push({ op: 'summon', unitId: summoned.id });
        } else if (op === 'transform') {
            const form = prim.form || (prim.formId ? board.forms?.[prim.formId] : null);
            if (form) {
                for (const u of recipients) {
                    if (!u._priorForm) {
                        u._priorForm = deepClone({
                            name: u.name,
                            maxHp: u.maxHp,
                            ac: u.ac,
                            atkBonus: u.atkBonus,
                            damage: u.damage,
                            move: u.move,
                            skillIds: u.skillIds,
                        });
                    }
                    if (form.maxHp != null) {
                        u.maxHp = Number(form.maxHp);
                        u.hp = Math.min(u.maxHp, Math.max(u.hp, Number(form.hp ?? form.maxHp)));
                    }
                    if (form.ac != null) u.ac = Number(form.ac);
                    if (form.attackBonus != null) {
                        u.atkBonus = Number(form.attackBonus);
                        u.iterativeBonuses = [u.atkBonus];
                    }
                    if (form.damage) u.damage = String(form.damage);
                    if (form.speed != null) u.move = Number(form.speed);
                    u._activeForm = {
                        id: form.id || 'form',
                        name: form.name || 'Transformed',
                        roundsLeft: (form.duration?.mode === 'rounds' || (!form.duration?.mode && !form.duration?.permanent)) ? Number(form.duration?.rounds ?? 3) : null,
                    };
                    board.log.push(`${u.name} transformed into ${u._activeForm.name}!`);
                    events.push({ op: 'transform', unitId: u.id, formName: u._activeForm.name });
                }
            }
        } else if (op === 'defeat') {
            for (const u of recipients) {
                u.hp = 0;
                u.defeated = true;
                board.log.push(`${u.name} was instantly defeated!`);
                events.push({ op: 'defeat', unitId: u.id });
            }
        } else if (op === 'log') {
            let msg = String(prim.message || prim.text || '');
            for (const [k, v] of Object.entries(vars)) {
                msg = msg.replaceAll(k, String(v));
            }
            if (msg) {
                board.log.push(msg);
                events.push({ op: 'log', message: msg });
            }
        }
    }

    return { events };
}
