/**
 * Unified Deterministic Combat Engine (Tactical Grid + Traditional Turn-Based JRPG).
 * - Zero Math.random(): 100% persisted mulberry32 seeded RNG.
 * - Multiattack / APR with iterative bonuses (e.g. [9, 4]).
 * - Spell Save DC & Saving Throws (full vs half damage + save-based conditions).
 * - Burst / Cone / Line AOE templates + Bresenham LOS + 9 terrain types.
 * - Willpower Morale Pool + Action Previews + Authoritative Resource Ledger + JSON writeback.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import { createSeededRng, hashSeed, rollFormula } from '../dice/dice.js';
import { STARTER_SKILLS, evaluatePassives } from '../rulesets/skill-registry.js';
import {
    TERRAIN_MODIFIERS,
    chebyshevDistance,
    getTerrainAt,
    hasLineOfSight,
    getAoeCells,
    findPath,
    inBounds,
} from './aoe.js';
import {
    resolveCombatVariables,
    evaluateCombatCondition,
    executeEffectTemplate,
} from './effect-template.js';
import { generateProceduralTerrain } from './procedural-terrain.js';

function nextRng(board) {
    const rng = createSeededRng(board.rngState);
    const wrapped = {
        nextInt(min, max) {
            const v = rng.nextInt(min, max);
            board.rngState = rng.getState();
            board.rollCount += 1;
            return v;
        },
        nextFloat() {
            const v = rng.nextFloat();
            board.rngState = rng.getState();
            board.rollCount += 1;
            return v;
        },
    };
    return wrapped;
}

function estimateFormulaStats(formula = '1d8') {
    const m = String(formula || '1d8').replace(/\s+/g, '').toLowerCase().match(/^(\d*)d(\d+)([+-]\d+)?$/);
    if (!m) {
        const flat = Number(formula) || 0;
        return { min: flat, avg: flat, max: flat };
    }
    const c = m[1] ? Number(m[1]) : 1;
    const s = Number(m[2]);
    const mod = m[3] ? Number(m[3]) : 0;
    return {
        min: c + mod,
        avg: Number((c * ((s + 1) / 2) + mod).toFixed(1)),
        max: c * s + mod,
    };
}

function createGrid(size = 10, terrainOverrides = []) {
    const cells = Array.from({ length: size }, () => Array.from({ length: size }, () => 'open'));
    for (const ov of terrainOverrides || []) {
        if (ov && ov.y >= 0 && ov.y < size && ov.x >= 0 && ov.x < size) {
            cells[ov.y][ov.x] = ov.type || 'open';
        }
    }
    return { width: size, height: size, cells };
}

function normalizeUnit(u, idx, gridSize) {
    const side = u.side === 'enemy' ? 'enemy' : 'ally';
    const maxHp = Math.max(1, Number(u.maxHp ?? u.hp ?? 25));
    const maxWillpower = Math.max(1, Number(u.maxWillpower ?? u.willpower ?? 20));
    const apr = Math.max(1, Number(u.attacksPerRound || (u.iterativeBonuses?.length || 1)));
    const baseAtk = Number(u.atkBonus ?? u.bab ?? 4);
    const iterativeBonuses = Array.isArray(u.iterativeBonuses) && u.iterativeBonuses.length
        ? u.iterativeBonuses.map(Number)
        : Array.from({ length: apr }, (_, i) => Math.max(0, baseAtk - i * 5));

    return {
        id: String(u.id || `u_${idx}`),
        name: String(u.name || `Unit ${idx + 1}`),
        side,
        control: u.control || (side === 'ally' ? 'player' : 'ai'),
        hp: Math.min(maxHp, Math.max(0, Number(u.hp ?? maxHp))),
        maxHp,
        willpower: Math.min(maxWillpower, Math.max(0, Number(u.willpower ?? maxWillpower))),
        maxWillpower,
        ac: Number(u.ac ?? 13),
        atkBonus: baseAtk,
        damage: String(u.damage || '1d8+2'),
        range: Math.max(1, Number(u.range || 1)),
        move: Math.max(1, Number(u.move || 5)),
        attacksPerRound: apr,
        iterativeBonuses,
        spellDc: Number(u.spellDc ?? 13),
        saves: {
            fort: Number(u.saves?.fort ?? 2),
            ref: Number(u.saves?.ref ?? 2),
            will: Number(u.saves?.will ?? 2),
        },
        x: typeof u.x === 'number' ? u.x : (side === 'ally' ? 1 : Math.max(2, gridSize - 2)),
        y: typeof u.y === 'number' ? u.y : Math.min(gridSize - 1, 1 + idx * 2),
        skillIds: Array.isArray(u.skillIds) ? [...u.skillIds] : [],
        passives: Array.isArray(u.passives) ? [...u.passives] : [],
        spellSlots: deepClone(u.spellSlots || { 1: { cur: 3, max: 3 }, 2: { cur: 2, max: 2 } }),
        abilityUses: deepClone(u.abilityUses || {}),
        skillMeta: deepClone(u.skillMeta || {}),
        items: Array.isArray(u.items) ? deepClone(u.items) : [],
        className: String(u.className || ''),
        statuses: Array.isArray(u.statuses) ? deepClone(u.statuses) : [],
        level: Number(u.level ?? 1),
        init: Number(u.init ?? u.initiative ?? 0),
        isBoss: Boolean(u.isBoss),
        legendaryResistances: Math.max(0, Number(u.legendaryResistances || 0)),
        defeated: false,
        brokenReason: null,
        observing: Boolean(u.observing),
        switchedSides: false,
        actedThisRound: false,
        movedThisRound: false,
        _passiveUses: {},
    };
}

export function createEncounter({
    mode = 'tactical',
    gridSize = 10,
    units = [],
    terrain = [],
    terrainTheme = null,
    terrainDensity = 0.22,
    seed = 'encounter_1',
    skills = STARTER_SKILLS,
    forms = {},
    engagementState = 'ACTIVE',
    turnStyle = 'phased',
} = {}) {
    const size = Math.min(20, Math.max(6, Number(gridSize) || 10));
    const normUnits = units.map((u, i) => normalizeUnit(u, i, size));
    const initSeed = hashSeed(seed);

    let grid = null;
    if (mode !== 'traditional') {
        if (terrainTheme) {
            grid = generateProceduralTerrain({
                size,
                theme: terrainTheme,
                density: terrainDensity,
                rng: createSeededRng(`${seed}_terrain`),
            });
            for (const ov of terrain || []) {
                if (ov && ov.y >= 0 && ov.y < size && ov.x >= 0 && ov.x < size) {
                    grid.cells[ov.y][ov.x] = ov.type || 'open';
                }
            }
        } else {
            grid = createGrid(size, terrain);
        }
    }

    const resourceLedger = {
        starting: Object.fromEntries(normUnits.map(u => [u.id, { hp: u.hp, willpower: u.willpower, spellSlots: deepClone(u.spellSlots) }])),
        spent: [],
    };

    const validEngagement = ['DORMANT', 'HOSTILE', 'ACTIVE'].includes(engagementState) ? engagementState : 'ACTIVE';
    const validTurnStyle = turnStyle === 'initiative' ? 'initiative' : 'phased';

    const board = {
        format: 'gf-combat',
        mode: mode === 'traditional' ? 'traditional' : 'tactical',
        phase: 'combat',
        engagementState: validEngagement,
        turnStyle: validTurnStyle,
        initiativeOrder: [],
        activeUnitId: null,
        deploymentZone: null,
        bossTelegraph: null,
        round: 1,
        turnIndex: 0,
        seed: String(seed),
        rngState: initSeed,
        rollCount: 0,
        grid,
        units: normUnits,
        skills: deepClone(skills || STARTER_SKILLS),
        forms: deepClone(forms || {}),
        resourceLedger,
        observerAutoControlAllies: false,
        classSkillUses: 0,
        log: [`Encounter started (${mode}, Round 1).`],
        finished: false,
        outcome: null,
    };

    if (validTurnStyle === 'initiative' && normUnits.length) {
        const initRng = createSeededRng(`${seed}_init`);
        const rolled = normUnits.map(u => ({
            unitId: u.id,
            roll: initRng.nextInt(1, 20) + (u.init || 0),
        }));
        rolled.sort((a, b) => b.roll - a.roll);
        board.initiativeOrder = rolled;
        board.activeUnitId = rolled[0]?.unitId || null;
    }

    return board;
}

function getStatusStatTotals(unit) {
    let acBonus = 0;
    let attackBonus = 0;
    let damageBonus = 0;
    let damageReduction = 0;
    for (const s of unit?.statuses || []) {
        if (s === 'defending') acBonus += 2;
        else if (s && typeof s === 'object') {
            acBonus += Number(s.acBonus || 0);
            attackBonus += Number(s.attackBonus || 0);
            damageBonus += Number(s.damageBonus || 0);
            damageReduction += Math.max(0, Number(s.damageReduction || 0));
        }
    }
    return { acBonus, attackBonus, damageBonus, damageReduction };
}

function hasBehavior(unit, behaviorName) {
    const target = String(behaviorName || '').toLowerCase();
    return (unit?.statuses || []).some(s => {
        if (typeof s === 'string') return s.toLowerCase() === target;
        if (s && typeof s === 'object') {
            return String(s.behavior || '').toLowerCase() === target
                || String(s.name || '').toLowerCase() === target;
        }
        return false;
    });
}

function getEffectiveAc(board, unit) {
    let ac = unit.ac;
    if (board.grid) {
        const t = TERRAIN_MODIFIERS[getTerrainAt(board.grid, unit.x, unit.y)];
        if (t?.acBonus) ac += t.acBonus;
    }
    ac += getStatusStatTotals(unit).acBonus;
    return ac;
}

function getTerrainAtkBonus(board, unit) {
    if (!board.grid) return 0;
    return TERRAIN_MODIFIERS[getTerrainAt(board.grid, unit.x, unit.y)]?.atkBonus || 0;
}

function triggerCompiledPassives(board, trigger, unit, ctx = {}, rng = null) {
    if (!unit || !board?.skills) return;
    unit._passiveUses = unit._passiveUses || {};
    for (const sid of [...(unit.passives || []), ...(unit.skillIds || [])]) {
        const sk = board.skills[sid];
        if (!sk?.mechanics?.passive || sk.mechanics.trigger?.event !== trigger) continue;
        const trig = sk.mechanics.trigger;
        const limit = trig.limit || 'per-turn';
        const maxCount = Math.max(1, Number(trig.count ?? 1));
        const key = limit === 'per-encounter' ? `${sid}:enc` : `${sid}:r${board.round}`;
        const used = unit._passiveUses[key] || 0;
        if (used >= maxCount) continue;

        const vars = resolveCombatVariables(board, unit, ctx.target || null);
        if (sk.mechanics.condition && !evaluateCombatCondition(sk.mechanics.condition, vars)) continue;

        unit._passiveUses[key] = used + 1;
        if (Array.isArray(sk.mechanics.effectTemplate) && sk.mechanics.effectTemplate.length) {
            executeEffectTemplate(board, {
                caster: unit,
                target: ctx.target || null,
                primitives: sk.mechanics.effectTemplate,
                rng: rng || nextRng(board),
            });
        }
    }
}

export function tryUseLegendaryResistance(board, unit) {
    if (!unit || (unit.legendaryResistances || 0) <= 0) return false;
    unit.legendaryResistances -= 1;
    board.log.push(`${unit.name} used Legendary Resistance (${unit.legendaryResistances} remaining)!`);
    return true;
}

export function declareBossTelegraph(prevBoard, bossId, {
    name = 'Devastating Strike',
    area = null,
    targetCell = null,
    damage = '3d8',
    save = null,
    warning = '',
} = {}) {
    const board = deepClone(prevBoard);
    const boss = board.units.find(u => u.id === bossId && !u.defeated);
    if (!boss) return { board, ok: false, reason: 'Boss not found' };
    board.bossTelegraph = {
        bossId: boss.id,
        bossName: boss.name,
        name: String(name),
        area: area ? deepClone(area) : null,
        targetCell: targetCell ? deepClone(targetCell) : null,
        damage: String(damage),
        save: save ? deepClone(save) : null,
        warning: String(warning || `${boss.name} telegraphs ${name}!`),
        round: board.round,
    };
    board.log.push(`[TELEGRAPH] ${board.bossTelegraph.warning}`);
    return { board, ok: true };
}

export function triggerBossBloodiedPhase(prevBoard, bossId, {
    phaseName = 'Enraged Phase',
    heal = 0,
    atkBonus = 2,
    acBonus = 0,
    status = null,
    log = '',
} = {}) {
    const board = deepClone(prevBoard);
    const boss = board.units.find(u => u.id === bossId && !u.defeated);
    if (!boss) return { board, ok: false, triggered: false, reason: 'Boss not found' };
    if (boss._bloodiedTriggered || boss.hp > Math.floor(boss.maxHp / 2)) {
        return { board, ok: true, triggered: false };
    }
    boss._bloodiedTriggered = true;
    if (heal > 0) boss.hp = Math.min(boss.maxHp, boss.hp + Number(heal));
    if (atkBonus) {
        boss.atkBonus += Number(atkBonus);
        boss.iterativeBonuses = boss.iterativeBonuses.map(b => b + Number(atkBonus));
    }
    if (acBonus) boss.ac += Number(acBonus);
    if (status) boss.statuses.push(deepClone(status));
    board.log.push(log || `[BOSS PHASE] ${boss.name} enters ${phaseName}!`);
    return { board, ok: true, triggered: true };
}

export function beginDeployment(prevBoard) {
    const board = deepClone(prevBoard);
    board.phase = 'deployment';
    board.deploymentZone = {
        minX: 0,
        maxX: Math.min(2, (board.grid?.width || 10) - 1),
    };
    board.log.push('Deployment phase started. Position your allies.');
    return { board, ok: true };
}

export function deployUnit(prevBoard, unitId, x, y) {
    const board = deepClone(prevBoard);
    if (board.phase !== 'deployment') return { board, ok: false, reason: 'Not in deployment phase' };
    const unit = board.units.find(u => u.id === unitId && u.side === 'ally' && !u.defeated);
    if (!unit) return { board, ok: false, reason: 'Invalid ally unit' };
    if (board.grid) {
        if (!inBounds(x, y, board.grid.width, board.grid.height)) return { board, ok: false, reason: 'Out of bounds' };
        const zone = board.deploymentZone || { minX: 0, maxX: 2 };
        if (x < zone.minX || x > zone.maxX) return { board, ok: false, reason: 'Outside deployment zone' };
        const terr = TERRAIN_MODIFIERS[getTerrainAt(board.grid, x, y)];
        if (terr && !terr.passable) return { board, ok: false, reason: 'Impassable terrain' };
    }
    const occupied = board.units.some(u => !u.defeated && u.id !== unit.id && u.x === x && u.y === y);
    if (occupied) return { board, ok: false, reason: 'Cell occupied' };
    unit.x = x;
    unit.y = y;
    board.log.push(`${unit.name} deployed to (${x}, ${y}).`);
    return { board, ok: true };
}

export function finishDeployment(prevBoard) {
    const board = deepClone(prevBoard);
    board.phase = 'combat';
    board.engagementState = 'ACTIVE';
    board.log.push('Deployment complete. Combat begins!');
    return { board, ok: true };
}

function checkDefeatAndWillpower(board, unit, wpOutcome = 'flee', attacker = null) {
    if (unit.hp <= 0 && !unit.defeated) {
        const passives = evaluatePassives('damaged', unit, {});
        const prevent = passives.find(p => p.preventDefeat);
        if (prevent) {
            unit.hp = prevent.setHp || 1;
            if (prevent.markFlag) unit[prevent.markFlag] = true;
            board.log.push(`${unit.name} triggered ${prevent.note}!`);
        } else {
            unit.hp = 0;
            unit.defeated = true;
            board.log.push(`${unit.name} was defeated!`);
            if (attacker) triggerCompiledPassives(board, 'kill', attacker, { target: unit });
        }
    } else if (!unit.defeated && unit.hp <= Math.floor(unit.maxHp / 2)) {
        triggerCompiledPassives(board, 'low-hp', unit, { target: attacker });
    }
    if (unit.willpower <= 0 && !unit.defeated) {
        triggerCompiledPassives(board, 'willpower-break', unit, { target: attacker });
        if (wpOutcome === 'switch_side') {
            unit.side = unit.side === 'ally' ? 'enemy' : 'ally';
            unit.switchedSides = true;
            unit.willpower = Math.max(1, Math.floor(unit.maxWillpower / 2));
            unit.brokenReason = 'switch_side';
            board.log.push(`${unit.name}'s Willpower broke and they switched sides!`);
        } else {
            unit.willpower = 0;
            unit.defeated = true;
            unit.brokenReason = ['defeat', 'flee', 'incapacitate', 'surrender'].includes(wpOutcome) ? wpOutcome : 'flee';
            board.log.push(`${unit.name}'s Willpower broke (${unit.brokenReason})!`);
        }
    }
}

/** Per-unit skill use counts for improve-by-use skill growth (sheet skill named by `growthSkill` or the skill name). */
function recordSkillUse(board, actor, skill, skillId) {
    if (!skill || actor?.side !== 'ally') return;
    board.skillUses = board.skillUses || {};
    const per = board.skillUses[actor.id] || (board.skillUses[actor.id] = {});
    const name = String(skill.growthSkill || skill.name || skillId || '').trim();
    if (name) per[name] = (per[name] || 0) + 1;
}

function checkEncounterEnd(board) {
    const alliesAlive = board.units.some(u => u.side === 'ally' && !u.defeated && !u.observing);
    const soloObserver = board.units.some(u => u.side === 'ally' && !u.defeated && u.observing);
    const enemiesAlive = board.units.some(u => u.side === 'enemy' && !u.defeated);
    if (!enemiesAlive) {
        board.finished = true;
        board.outcome = 'victory';
        board.log.push('Victory! All enemies resolved.');
    } else if (!alliesAlive && !soloObserver) {
        board.finished = true;
        board.outcome = 'defeat';
        board.log.push('Defeat! All allies incapacitated.');
    }
}

/**
 * PR #34: Toggle Observer Mode ("Stand Back / Observe" <-> "Join Fight").
 */
export function setUnitObserving(prevBoard, unitId, observing = true) {
    const board = deepClone(prevBoard);
    const u = board.units.find(x => x.id === unitId);
    if (!u || u.defeated) return { board, ok: false };
    u.observing = Boolean(observing);
    board.log.push(u.observing ? `${u.name} stepped back to observe the fight.` : `${u.name} joined the fight!`);
    return { board, ok: true };
}

export function setObserverAutoControlAllies(prevBoard, enabled = true) {
    const board = deepClone(prevBoard);
    board.observerAutoControlAllies = Boolean(enabled);
    return { board, ok: true };
}

/**
 * PR #34: Voluntary Surrender (single unit or whole party).
 */
export function surrenderEncounter(prevBoard, reason = 'Party surrendered voluntarily') {
    const board = deepClone(prevBoard);
    board.finished = true;
    board.outcome = 'surrender';
    for (const u of board.units) {
        if (u.side === 'ally' && !u.defeated) {
            if (!u.statuses.includes('Surrendered')) u.statuses.push('Surrendered');
        }
    }
    board.log.push(`[SURRENDER] ${reason}.`);
    return { board, ok: true };
}

/**
 * PR #34: Switch Sides / Defection.
 */
export function switchSidesEncounter(prevBoard, unitId = 'pc') {
    const board = deepClone(prevBoard);
    const u = board.units.find(x => x.id === unitId);
    if (u) u.switchedSides = true;
    board.finished = true;
    board.outcome = 'defected';
    board.log.push(`[DEFECTION] ${u?.name || 'PC'} switched sides! Combat ended.`);
    return { board, ok: true };
}

/**
 * What a skill costs this unit: a spell slot (the sheet's level wins over the registry's),
 * a per-ability use pool, or nothing for cantrips / at-will abilities.
 */
export function getSkillCost(unit, skill, skillId = skill?.id) {
    const meta = unit?.skillMeta?.[skillId] || {};
    if (meta.unlimited) return { slotLevel: null, uses: null };
    const slotLevel = meta.slotLevel ?? skill?.cost?.slotLevel ?? null;
    const uses = unit?.abilityUses?.[skillId] || null;
    return { slotLevel: slotLevel ? Number(slotLevel) : null, uses: slotLevel ? null : uses };
}

/** Remaining uses label for a unit's skill: 'at will', '2/3', or 'L1 slot 1/3'. */
export function describeSkillUses(unit, skill, skillId = skill?.id) {
    const cost = getSkillCost(unit, skill, skillId);
    if (cost.slotLevel) {
        const pool = unit?.spellSlots?.[cost.slotLevel];
        return `L${cost.slotLevel} slot ${pool ? `${pool.cur}/${pool.max}` : '0/0'}`;
    }
    if (cost.uses) return `${cost.uses.cur}/${cost.uses.max}`;
    return 'at will';
}

/**
 * Pure non-mutating Action Preview (hit %, crit %, save fail %, min/avg/max dmg, AOE cells).
 */
export function previewAction(board, actorId, action = {}) {
    const actor = board.units.find(u => u.id === actorId);
    if (!actor || actor.defeated) return { legal: false, reason: 'Actor unavailable' };

    if (action.type === 'attack' || action.type === 'multiattack') {
        const targetId = action.targetId || action.targets?.[0];
        const target = board.units.find(u => u.id === targetId && !u.defeated);
        if (!target) return { legal: false, reason: 'No valid target' };

        if (board.mode === 'tactical') {
            const dist = chebyshevDistance(actor, target);
            if (dist > actor.range) return { legal: false, reason: `Out of range (${dist} > ${actor.range})` };
            if (!hasLineOfSight(board.grid, actor, target)) return { legal: false, reason: 'No line of sight' };
        }

        const effAc = getEffectiveAc(board, target);
        const atkBonus = actor.iterativeBonuses[0] + getTerrainAtkBonus(board, actor);
        const needed = Math.max(2, Math.min(20, effAc - atkBonus));
        const hitPct = Math.round(((21 - needed) / 20) * 100);
        const dmg = estimateFormulaStats(actor.damage);
        const count = action.type === 'multiattack' ? actor.attacksPerRound : 1;

        return {
            legal: true,
            hitPct,
            critPct: 5,
            attacks: count,
            iterativeBonuses: actor.iterativeBonuses.slice(0, count),
            minDmg: dmg.min * count,
            avgDmg: Number((dmg.avg * count).toFixed(1)),
            maxDmg: dmg.max * count,
            effectiveAc: effAc,
            affectedUnitIds: [target.id],
        };
    }

    if (action.type === 'skill' || action.type === 'spell') {
        const skill = board.skills?.[action.skillId];
        if (!skill) return { legal: false, reason: 'Unknown skill' };
        const cost = getSkillCost(actor, skill, action.skillId);
        if (cost.slotLevel) {
            const pool = actor.spellSlots?.[cost.slotLevel];
            if (!pool || pool.cur <= 0) return { legal: false, reason: `No Level ${cost.slotLevel} spell slots left` };
        }
        if (cost.uses && cost.uses.cur <= 0) return { legal: false, reason: `${skill.name} has no uses left` };

        const origin = { x: actor.x, y: actor.y };
        const targetCell = action.targetCell || (() => {
            const t = board.units.find(u => u.id === action.targetId);
            return t ? { x: t.x, y: t.y } : origin;
        })();

        let affectedCells = [];
        let affectedUnits = [];
        if (board.mode === 'tactical' && skill.area) {
            affectedCells = getAoeCells({
                shape: skill.area.shape,
                origin,
                target: targetCell,
                radius: skill.area.radius,
                length: skill.area.length,
                width: skill.area.width,
                grid: board.grid,
            });
            const cellSet = new Set(affectedCells.map(c => `${c.x},${c.y}`));
            affectedUnits = board.units.filter(u => !u.defeated && u.id !== actor.id && cellSet.has(`${u.x},${u.y}`));
        } else {
            const t = board.units.find(u => u.id === action.targetId && !u.defeated);
            if (t) affectedUnits = [t];
        }

        const dmg = skill.damage ? estimateFormulaStats(skill.damage) : { min: 0, avg: 0, max: 0 };
        const wp = skill.willpowerDamage ? estimateFormulaStats(skill.willpowerDamage) : { min: 0, avg: 0, max: 0 };
        const heal = skill.heal ? estimateFormulaStats(skill.heal) : { min: 0, avg: 0, max: 0 };

        let saveFailPct = null;
        if (skill.save && affectedUnits[0]) {
            const dc = skill.save.dc || actor.spellDc || 13;
            const mod = affectedUnits[0].saves?.[skill.save.ability] || 0;
            const failRolls = Math.max(1, Math.min(19, dc - mod - 1));
            saveFailPct = Math.round((failRolls / 20) * 100);
        }

        return {
            legal: true,
            skillName: skill.name,
            saveDc: skill.save ? (skill.save.dc || actor.spellDc) : null,
            saveAbility: skill.save?.ability || null,
            saveFailPct,
            minDmg: dmg.min,
            avgDmg: dmg.avg,
            maxDmg: dmg.max,
            willpowerDmg: wp,
            minHeal: heal.min,
            maxHeal: heal.max,
            affectedCells,
            affectedUnitIds: affectedUnits.map(u => u.id),
        };
    }

    return { legal: true };
}

/**
 * Executes a deterministic combat action (Move, Attack, Multiattack/APR, Save-DC Skill/Spell, Defend, End Turn).
 */
export function executeAction(prevBoard, action = {}) {
    const board = deepClone(prevBoard);
    if (board.finished) return { board, ok: false, reason: 'Encounter already finished' };

    const actor = board.units.find(u => u.id === action.actorId);
    if (!actor || actor.defeated) return { board, ok: false, reason: 'Invalid actor' };
    if (hasBehavior(actor, 'stunned')) {
        if (typeof skill !== 'undefined' && skill && actor.id === 'pc' && (skill.sourceClassId || skill.type === 'class-feature')) {
            board.classSkillUses = (board.classSkillUses || 0) + 1;
        }
        actor.actedThisRound = true;
        board.log.push(`${actor.name} is stunned and cannot act!`);
        return { board, ok: false, reason: `${actor.name} is stunned` };
    }

    const rng = nextRng(board);

    if (action.type === 'move' && board.mode === 'tactical') {
        const blocked = new Set(board.units.filter(u => !u.defeated && u.id !== actor.id).map(u => `${u.x},${u.y}`));
        const pathRes = findPath(board.grid, { x: actor.x, y: actor.y }, action.targetCell, actor.move, blocked);
        if (!pathRes) return { board, ok: false, reason: 'Destination unreachable' };
        actor.x = action.targetCell.x;
        actor.y = action.targetCell.y;
        actor.movedThisRound = true;
        board.log.push(`${actor.name} moved to (${actor.x}, ${actor.y}).`);
        return { board, ok: true };
    }

    if (action.type === 'attack' || action.type === 'multiattack') {
        const maxHits = action.type === 'multiattack' ? actor.attacksPerRound : 1;
        const targetList = Array.isArray(action.targets) && action.targets.length
            ? action.targets.slice(0, maxHits)
            : Array.from({ length: maxHits }, () => action.targetId);

        for (let i = 0; i < targetList.length; i++) {
            const target = board.units.find(u => u.id === targetList[i] && !u.defeated);
            if (!target) continue;
            if (board.mode === 'tactical') {
                if (chebyshevDistance(actor, target) > actor.range || !hasLineOfSight(board.grid, actor, target)) {
                    board.log.push(`${actor.name}'s strike #${i + 1} skipped (out of range/LOS).`);
                    continue;
                }
            }

            const actorStatusMod = getStatusStatTotals(actor);
            const targetStatusMod = getStatusStatTotals(target);
            const bonus = (actor.iterativeBonuses[i] ?? actor.atkBonus) + getTerrainAtkBonus(board, actor) + actorStatusMod.attackBonus;
            const effAc = getEffectiveAc(board, target);
            const d20 = rng.nextInt(1, 20);
            const total = d20 + bonus;
            const isCrit = d20 === 20;
            const hit = isCrit || (d20 !== 1 && total >= effAc);

            triggerCompiledPassives(board, 'attacked', target, { target: actor }, rng);

            if (hit) {
                const dmgRoll = rollFormula(actor.damage, rng);
                let dmg = Math.max(1, dmgRoll.total + actorStatusMod.damageBonus);
                const hitPassives = evaluatePassives('hit', actor, { isMelee: actor.range <= 1 });
                for (const p of hitPassives) {
                    if (p.dmgBonus) dmg += p.dmgBonus;
                    if (p.bonusDice) dmg += rollFormula(p.bonusDice, rng).total;
                }
                if (isCrit) dmg *= 2;
                if (targetStatusMod.damageReduction > 0) {
                    dmg = Math.max(0, dmg - targetStatusMod.damageReduction);
                }
                target.hp -= dmg;
                board.log.push(`${actor.name} strike #${i + 1} (${d20}+${bonus}=${total} vs AC ${effAc}) ${isCrit ? 'CRIT ' : ''}hit ${target.name} for ${dmg} dmg!`);
                triggerCompiledPassives(board, 'hit', actor, { target }, rng);
                triggerCompiledPassives(board, 'damaged', target, { target: actor }, rng);
                checkDefeatAndWillpower(board, target, 'flee', actor);
            } else {
                board.log.push(`${actor.name} strike #${i + 1} (${d20}+${bonus}=${total} vs AC ${effAc}) missed ${target.name}.`);
            }
        }
        if (typeof skill !== 'undefined' && skill && actor.id === 'pc' && (skill.sourceClassId || skill.type === 'class-feature')) {
            board.classSkillUses = (board.classSkillUses || 0) + 1;
        }
        actor.actedThisRound = true;
        checkEncounterEnd(board);
        return { board, ok: true };
    }

    if (action.type === 'skill' || action.type === 'spell') {
        const prev = previewAction(board, actor.id, action);
        if (!prev.legal) return { board, ok: false, reason: prev.reason };
        const skill = board.skills[action.skillId];
        recordSkillUse(board, actor, skill, action.skillId);

        // Spend slot / ability use and record in Resource Ledger
        const cost = getSkillCost(actor, skill, action.skillId);
        if (cost.slotLevel) {
            actor.spellSlots[cost.slotLevel].cur -= 1;
            board.resourceLedger.spent.push({
                round: board.round,
                unitId: actor.id,
                type: 'spell_slot',
                level: cost.slotLevel,
                skill: skill.name,
            });
        } else if (cost.uses) {
            actor.abilityUses[action.skillId].cur -= 1;
            board.resourceLedger.spent.push({
                round: board.round,
                unitId: actor.id,
                type: 'ability_use',
                skillId: action.skillId,
                skill: skill.name,
            });
        }

        const targets = prev.affectedUnitIds
            .map(id => board.units.find(u => u.id === id))
            .filter(Boolean);

        const wpOutcome = skill.mechanics?.willpowerOutcome || 'flee';

        if (Array.isArray(skill.mechanics?.effectTemplate) && skill.mechanics.effectTemplate.length) {
            executeEffectTemplate(board, {
                caster: actor,
                target: targets[0] || null,
                targetCell: action.targetCell || (targets[0] ? { x: targets[0].x, y: targets[0].y } : { x: actor.x, y: actor.y }),
                areaCells: prev.affectedCells || [],
                primitives: skill.mechanics.effectTemplate,
                rng,
            });
            for (const u of board.units) {
                if (!u.defeated) checkDefeatAndWillpower(board, u, wpOutcome, actor);
            }
            if (typeof skill !== 'undefined' && skill && actor.id === 'pc' && (skill.sourceClassId || skill.type === 'class-feature')) {
            board.classSkillUses = (board.classSkillUses || 0) + 1;
        }
        actor.actedThisRound = true;
            checkEncounterEnd(board);
            return { board, ok: true };
        }

        const hasDirectEffect = Boolean(skill.heal || skill.damage || skill.willpowerDamage || skill.save?.conditionOnFail);
        const buff = skill.mechanics?.kind === 'buff'
            && (skill.mechanics.acBonus || skill.mechanics.attackBonus || skill.mechanics.damageBonus || skill.mechanics.damageReduction)
            ? skill.mechanics : null;
        if (buff) {
            const buffTargets = targets.length && skill.mechanics.target !== 'self' ? targets.filter(t => t.side === actor.side) : [actor];
            for (const t of (buffTargets.length ? buffTargets : [actor])) {
                t.statuses.push({
                    name: skill.name,
                    acBonus: Number(buff.acBonus || 0),
                    attackBonus: Number(buff.attackBonus || 0),
                    damageBonus: Number(buff.damageBonus || 0),
                    damageReduction: Number(buff.damageReduction || 0),
                    rounds: Number(buff.rounds || 2),
                });
                board.log.push(`${actor.name} used ${skill.name} on ${t.name}.`);
            }
        } else if (!hasDirectEffect) {
            board.log.push(`${actor.name} used ${skill.name}${skill.effectSummary ? ` (${skill.effectSummary})` : ''}.`);
        }

        for (const t of (hasDirectEffect ? targets : [])) {
            if (skill.heal) {
                const h = Math.max(1, rollFormula(skill.heal, rng).total);
                t.hp = Math.min(t.maxHp, t.hp + h);
                board.log.push(`${actor.name} cast ${skill.name} on ${t.name} (+${h} HP).`);
                continue;
            }

            let saved = false;
            if (skill.save) {
                const dc = skill.save.dc || actor.spellDc || 13;
                const saveMod = t.saves?.[skill.save.ability] || 0;
                const sr = rng.nextInt(1, 20);
                saved = (sr + saveMod) >= dc;
                if (!saved && tryUseLegendaryResistance(board, t)) {
                    saved = true;
                }
                board.log.push(`${t.name} ${skill.save.ability.toUpperCase()} save (${sr}+${saveMod}=${sr + saveMod} vs DC ${dc}): ${saved ? 'SAVED' : 'FAILED'}.`);
            }

            if (skill.damage) {
                let dmg = Math.max(1, rollFormula(skill.damage, rng).total);
                if (saved && skill.save?.halfOnSave) dmg = Math.floor(dmg / 2);
                else if (saved && !skill.save?.halfOnSave) dmg = 0;
                if (dmg > 0) {
                    t.hp -= dmg;
                    board.log.push(`${skill.name} dealt ${dmg} dmg to ${t.name}.`);
                    triggerCompiledPassives(board, 'damaged', t, { target: actor }, rng);
                }
            }

            if (skill.willpowerDamage) {
                let wp = Math.max(1, rollFormula(skill.willpowerDamage, rng).total);
                if (saved && skill.save?.halfOnSave) wp = Math.floor(wp / 2);
                t.willpower -= wp;
                board.log.push(`${skill.name} dealt ${wp} Willpower dmg to ${t.name}.`);
            }

            if (!saved && skill.save?.conditionOnFail && !t.statuses.includes(skill.save.conditionOnFail)) {
                t.statuses.push(skill.save.conditionOnFail);
                board.log.push(`${t.name} afflicted with ${skill.save.conditionOnFail}.`);
            }

            checkDefeatAndWillpower(board, t, wpOutcome, actor);
        }

        if (typeof skill !== 'undefined' && skill && actor.id === 'pc' && (skill.sourceClassId || skill.type === 'class-feature')) {
            board.classSkillUses = (board.classSkillUses || 0) + 1;
        }
        actor.actedThisRound = true;
        checkEncounterEnd(board);
        return { board, ok: true };
    }

    if (action.type === 'use_item') {
        const owned = action.itemId ? (actor.items || []).find(it => it.id === action.itemId) : null;
        if (action.itemId && !owned) return { board, ok: false, reason: 'Item not carried' };
        if (owned && owned.qty <= 0) return { board, ok: false, reason: `No ${owned.name} left` };
        const item = owned || action.item;
        if (!item) return { board, ok: false, reason: 'No item specified' };
        if (owned) owned.qty -= 1;
        const target = board.units.find(u => u.id === (action.targetId || actor.id) && !u.defeated) || actor;
        if (item.heal) {
            const h = Math.max(1, rollFormula(String(item.heal), rng).total);
            target.hp = Math.min(target.maxHp, target.hp + h);
            board.log.push(`${actor.name} used ${item.name} on ${target.name} (+${h} HP).`);
        }
        if (item.willpowerHeal) {
            const w = Math.max(1, rollFormula(String(item.willpowerHeal), rng).total);
            target.willpower = Math.min(target.maxWillpower, target.willpower + w);
            board.log.push(`${actor.name} used ${item.name} on ${target.name} (+${w} WP).`);
        }
        if (item.cureStatus) {
            const cureTarget = String(item.cureStatus).toLowerCase();
            target.statuses = (target.statuses || []).filter(s => {
                const n = (typeof s === 'string' ? s : s?.name || '').toLowerCase();
                return cureTarget === 'all' ? false : n !== cureTarget;
            });
            board.log.push(`${actor.name} used ${item.name} to cure ${item.cureStatus} on ${target.name}.`);
        }
        board.resourceLedger.spent.push({
            round: board.round,
            unitId: actor.id,
            type: 'item',
            itemId: item.id || item.name,
            itemName: item.name || 'Consumable',
        });
        if (typeof skill !== 'undefined' && skill && actor.id === 'pc' && (skill.sourceClassId || skill.type === 'class-feature')) {
            board.classSkillUses = (board.classSkillUses || 0) + 1;
        }
        actor.actedThisRound = true;
        return { board, ok: true };
    }

    if (action.type === 'defend') {
        if (!actor.statuses.includes('defending')) actor.statuses.push('defending');
        if (typeof skill !== 'undefined' && skill && actor.id === 'pc' && (skill.sourceClassId || skill.type === 'class-feature')) {
            board.classSkillUses = (board.classSkillUses || 0) + 1;
        }
        actor.actedThisRound = true;
        board.log.push(`${actor.name} took a defensive stance (+2 AC).`);
        return { board, ok: true };
    }

    return { board, ok: true };
}

/**
 * Deterministic Local Enemy AI fallback.
 */
export function chooseLocalAiAction(board, unitId) {
    const actor = board.units.find(u => u.id === unitId && !u.defeated);
    if (!actor) return null;
    if (hasBehavior(actor, 'stunned')) return null;
    if (hasBehavior(actor, 'charmed')) return { actorId: actor.id, type: 'defend' };

    const isChaotic = hasBehavior(actor, 'confused') || hasBehavior(actor, 'berserk');
    const foes = isChaotic
        ? board.units.filter(u => !u.defeated && !u.observing && u.id !== actor.id)
        : board.units.filter(u => !u.defeated && !u.observing && u.side !== actor.side);
    if (!foes.length) return null;

    foes.sort((a, b) => chebyshevDistance(actor, a) - chebyshevDistance(actor, b));
    const target = foes[0];

    if (hasBehavior(actor, 'frightened') && board.mode === 'tactical' && board.grid) {
        const dx = Math.sign(actor.x - target.x);
        const dy = Math.sign(actor.y - target.y);
        const nx = Math.max(0, Math.min(board.grid.width - 1, actor.x + dx));
        const ny = Math.max(0, Math.min(board.grid.height - 1, actor.y + dy));
        if (nx !== actor.x || ny !== actor.y) {
            return { actorId: actor.id, type: 'move', targetCell: { x: nx, y: ny } };
        }
        return { actorId: actor.id, type: 'defend' };
    }

    if (board.mode === 'tactical' && chebyshevDistance(actor, target) > actor.range) {
        const dx = Math.sign(target.x - actor.x);
        const dy = Math.sign(target.y - actor.y);
        return { actorId: actor.id, type: 'move', targetCell: { x: actor.x + dx, y: actor.y + dy } };
    }

    return {
        actorId: actor.id,
        type: actor.attacksPerRound > 1 ? 'multiattack' : 'attack',
        targetId: target.id,
    };
}

export function advanceRound(prevBoard) {
    const board = deepClone(prevBoard);
    board.round += 1;
    board.bossTelegraph = null;
    let rng = null;
    const getRng = () => {
        if (!rng) rng = nextRng(board);
        return rng;
    };

    for (const u of board.units) {
        u.actedThisRound = false;
        u.movedThisRound = false;

        // Tick structured statuses (DoT + duration countdown) and clear 'defending'
        const nextStatuses = [];
        for (const s of u.statuses || []) {
            if (s === 'defending') continue;
            if (s && typeof s === 'object') {
                if (!u.defeated && s.dotDice) {
                    const dot = Math.max(1, rollFormula(s.dotDice, getRng()).total);
                    u.hp -= dot;
                    board.log.push(`${u.name} took ${dot} DoT damage from ${s.name}.`);
                    checkDefeatAndWillpower(board, u);
                }
                const rem = (s.rounds != null ? Number(s.rounds) : 1) - 1;
                if (rem > 0) nextStatuses.push({ ...s, rounds: rem });
            } else {
                nextStatuses.push(s);
            }
        }
        u.statuses = nextStatuses;

        // Revert expired transform form
        if (u._activeForm && u._activeForm.roundsLeft != null) {
            u._activeForm.roundsLeft -= 1;
            if (u._activeForm.roundsLeft <= 0 && u._priorForm) {
                Object.assign(u, u._priorForm);
                delete u._priorForm;
                delete u._activeForm;
                board.log.push(`${u.name} reverted to their original form.`);
            }
        }

        if (!u.defeated) {
            // Hazard terrain ticking
            if (board.grid) {
                const terr = TERRAIN_MODIFIERS[getTerrainAt(board.grid, u.x, u.y)];
                if (terr?.hazardDice) {
                    const hdmg = Math.max(1, rollFormula(terr.hazardDice, getRng()).total);
                    u.hp -= hdmg;
                    board.log.push(`${u.name} took ${hdmg} hazard terrain damage.`);
                    checkDefeatAndWillpower(board, u);
                }
            }
            if (!u.defeated) {
                const regens = evaluatePassives('round-start', u, {});
                for (const r of regens) {
                    if (r.heal) {
                        u.hp = Math.min(u.maxHp, u.hp + r.heal);
                        board.log.push(`${u.name}: ${r.note}`);
                    }
                }
                triggerCompiledPassives(board, 'round-start', u, {}, null);
            }
        }
    }

    checkEncounterEnd(board);
    board.log.push(`--- Round ${board.round} ---`);
    return board;
}

export function finalizeEncounter(board, outcomeOverride = null) {
    const outcome = outcomeOverride || board.outcome || 'ended';
    const pcUnit = board.units.find(u => u.id === 'pc');
    const resolvedEnemyNames = board.units.filter(u => u.side === 'enemy' && u.defeated).map(u => u.name);
    const summary = `Combat ended (${outcome}) after ${board.round} round(s). ` +
        board.units.map(u => `${u.name}: ${u.hp}/${u.maxHp} HP, ${u.willpower}/${u.maxWillpower} WP${u.defeated ? ' [OUT]' : ''}`).join(' | ');

    return {
        outcome,
        rounds: board.round,
        pcObserving: Boolean(pcUnit?.observing),
        classSkillUses: board.classSkillUses || 0,
        skillUses: deepClone(board.skillUses || {}),
        enemies: board.units.filter(u => u.side === 'enemy').map(u => ({
            id: u.id,
            name: u.name,
            tier: u.tier || (u.isBoss || u.bossMeta ? 'boss' : 'soldier'),
            isBoss: Boolean(u.isBoss || u.bossMeta),
            defeated: Boolean(u.defeated),
        })),
        resolvedEnemyNames,
        resourceLedger: deepClone(board.resourceLedger),
        unitsFinal: board.units.map(u => {
            const statuses = [...u.statuses];
            if (u.hp <= 0 && outcome === 'defeat' && !statuses.includes('Defeated')) {
                statuses.push('Defeated');
            }
            return {
                id: u.id,
                name: u.name,
                side: u.side,
                hp: u.hp,
                maxHp: u.maxHp,
                willpower: u.willpower,
                maxWillpower: u.maxWillpower,
                spellSlots: deepClone(u.spellSlots),
                abilityUses: Object.fromEntries(Object.entries(u.abilityUses || {})
                    .filter(([, v]) => v && v.name && !v.encounterOnly)
                    .map(([, v]) => [v.name, Number(v.cur)])),
                itemsUsed: (u.items || [])
                    .filter(it => Number(it.startQty ?? it.qty) > Number(it.qty))
                    .map(it => ({ id: it.id, name: it.name, used: Number(it.startQty) - Number(it.qty), usesCharges: Boolean(it.usesCharges) })),
                statuses,
                defeated: u.defeated,
            };
        }),
        narratorSummary: summary,
    };
}

/**
 * Applies an Additive Aspect Form (`replaceSkills: false`) or Full-Shift Form (`replaceSkills: true`)
 * to a combatant, preserving original stats & skills for clean reversion.
 */
export function applyTransform(prevBoard, unitId, form) {
    const board = deepClone(prevBoard);
    const u = board.units?.find(x => x.id === unitId);
    if (!u || !form) return { board, ok: false };

    if (!u._priorForm) {
        u._priorForm = {
            ac: u.ac,
            atkBonus: u.atkBonus,
            damage: u.damage,
            speed: u.speed,
            skillIds: Array.isArray(u.skillIds) ? [...u.skillIds] : [],
        };
    }

    const formSkills = Array.isArray(form.skills) ? form.skills : [];
    const formSkillIds = [];
    board.skills = board.skills || {};
    for (const sk of formSkills) {
        const sid = typeof sk === 'string'
            ? sk.toLowerCase().replace(/[^a-z0-9]+/g, '_')
            : (sk.id || String(sk.name || 'form_skill').toLowerCase().replace(/[^a-z0-9]+/g, '_'));
        formSkillIds.push(sid);
        if (typeof sk === 'object' && sk.name && !board.skills[sid]) {
            board.skills[sid] = deepClone({ ...sk, id: sid });
        }
    }

    if (form.replaceSkills) {
        if (form.ac != null) u.ac = Number(form.ac);
        if (form.attackBonus != null) u.atkBonus = Number(form.attackBonus);
        if (form.damage) u.damage = String(form.damage);
        if (form.speed != null) u.speed = Number(form.speed);
        u.skillIds = [...new Set(formSkillIds)];
    } else {
        u.skillIds = [...new Set([...(u.skillIds || []), ...formSkillIds])];
    }

    u._activeForm = {
        id: form.id || form.name,
        name: form.name || 'Form',
        replaceSkills: Boolean(form.replaceSkills),
        roundsLeft: form.duration?.permanent ? null : (form.duration?.rounds ?? 3),
    };
    board.log = board.log || [];
    board.log.push(`${u.name} shifted into ${u._activeForm.name} (${form.replaceSkills ? 'Full-Shift' : 'Additive Aspect'}).`);
    return { board, ok: true };
}

export function revertTransform(prevBoard, unitId) {
    const board = deepClone(prevBoard);
    const u = board.units?.find(x => x.id === unitId);
    if (!u || !u._priorForm) return { board, ok: false };
    const prevName = u._activeForm?.name || 'form';
    Object.assign(u, u._priorForm);
    delete u._priorForm;
    delete u._activeForm;
    board.log = board.log || [];
    board.log.push(`${u.name} reverted from ${prevName}.`);
    return { board, ok: true };
}
