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
import { generateProceduralTerrain, getReachableCells } from './procedural-terrain.js';
import {
    freshBudget,
    ensureBudget,
    getActionSlot,
    takesTurns,
    isAiControlled,
    isUnitsTurn,
    whyCannotAct,
} from './turns.js';

import {
    getPacingRules,
    getAttackMode,
    rollD20,
    hitChancePct,
    describeMode,
    inferDamageType,
    getSkillDamageType,
    normalizeDamageTraits,
    applyDamageTraits,
    knockDown,
    reviveUnit,
    isDowned,
    rollDeathSavesForRound,
    stabilizeCheck,
    evaluateMorale,
    isRouted,
    defaultRow,
    rowBlockReason,
} from './rules.js';

export { isAiControlled, isUnitsTurn, describeBudget, takesTurns } from './turns.js';
export { isDowned, isRouted, getPacingRules, PACING_PRESETS } from './rules.js';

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
        baseSkillIds: Array.isArray(u.baseSkillIds) ? [...u.baseSkillIds] : (Array.isArray(u.skillIds) ? [...u.skillIds] : []),
        basePassives: Array.isArray(u.basePassives) ? [...u.basePassives] : (Array.isArray(u.passives) ? [...u.passives] : []),
        formLoadouts: deepClone(u.formLoadouts || {}),
        activeFormId: u.activeFormId || null,
        fled: false,
        turnDone: false,
        budget: null,
        statuses: Array.isArray(u.statuses) ? deepClone(u.statuses) : [],
        level: Number(u.level ?? 1),
        init: Number(u.init ?? u.initiative ?? 0),
        isBoss: Boolean(u.isBoss),
        legendaryResistances: Math.max(0, Number(u.legendaryResistances || 0)),
        maxLegendaryResistances: Math.max(0, Number(u.maxLegendaryResistances ?? u.legendaryResistances ?? 0)),
        tier: u.tier ? String(u.tier) : (u.isBoss ? 'boss' : ''),
        leader: Boolean(u.leader),
        fearless: Boolean(u.fearless),
        morale: Number(u.morale || 0),
        damageType: String(u.damageType || '').toLowerCase(),
        ...normalizeDamageTraits(u),
        row: defaultRow(u),
        surprised: Boolean(u.surprised),
        bossPhase: u.bossPhase ? deepClone(u.bossPhase) : null,
        telegraph: u.telegraph === false ? false : (u.telegraph ? deepClone(u.telegraph) : null),
        downed: false,
        dead: false,
        stable: false,
        deathSaves: null,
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
    enforceTurns = true,
    pacing = 'standard',
    rules = null,
    deployment = false,
    surprise = null,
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
        enforceTurns: Boolean(enforceTurns),
        activeSide: 'ally',
        classSkillUses: 0,
        rules: getPacingRules(pacing, rules),
        morale: { startCount: normUnits.filter(u => u.side === 'enemy').length, leaderFell: false, halfLost: false },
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

    if (surprise === 'ally' || surprise === 'enemy') {
        for (const u of board.units) if (u.side === surprise) u.surprised = true;
        board.log.push(surprise === 'enemy' ? 'Ambush! The enemy is caught off guard and loses its first turn.' : 'Ambushed! The party is caught off guard and loses its first turn.');
    }
    if (deployment && board.mode === 'tactical') {
        board.phase = 'deployment';
        board.deploymentZone = { minX: 0, maxX: Math.min(2, (board.grid?.width || 10) - 1) };
        board.log.push('Deployment: position your allies in the highlighted lane, then start the battle.');
    }

    for (const u of board.units) {
        if (u.activeFormId && u.formLoadouts?.[u.activeFormId]) {
            applyFormLoadout(board, u, u.activeFormId, { silent: true });
            u.persistentFormId = u.activeFormId;
        }
        u.startFormId = u.activeFormId || null;
        u.budget = freshBudget(u);
    }
    if (board.enforceTurns) startFirstTurns(board);

    return board;
}

function getStatusStatTotals(unit) {
    let acBonus = 0;
    let attackBonus = 0;
    let damageBonus = 0;
    let damageReduction = 0;
    for (const s of unit?.statuses || []) {
        if (s && typeof s === 'object') {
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

export function getEffectiveAc(board, unit) {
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
        } else if (unit.side === 'ally' && board.rules?.deathSaves && !unit.summoned) {
            knockDown(board, unit, Math.max(0, -unit.hp));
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
    if (board.finished) return;
    const alliesAlive = board.units.some(u => u.side === 'ally' && !u.defeated && !u.observing);
    const soloObserver = board.units.some(u => u.side === 'ally' && !u.defeated && u.observing);
    const enemiesAlive = board.units.some(u => u.side === 'enemy' && !u.defeated);
    if (!enemiesAlive) {
        board.finished = true;
        board.outcome = 'victory';
        board.log.push('Victory! All enemies resolved.');
    } else if (!alliesAlive && !soloObserver) {
        board.finished = true;
        const anyFled = board.units.some(u => u.side === 'ally' && u.fled);
        board.outcome = anyFled ? 'fled' : 'defeat';
        board.log.push(anyFled ? 'Retreat! The party escaped the fight.' : 'Defeat! All allies incapacitated.');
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

/** 'hostile' | 'friendly' | 'self' — who a skill may be aimed at. */
export function getSkillTargetRole(skill) {
    const m = skill?.mechanics || {};
    if (m.target === 'self') return 'self';
    if (skill?.heal || m.kind === 'heal' || m.kind === 'buff' || m.target === 'ally') {
        return skill?.damage || skill?.willpowerDamage ? 'hostile' : 'friendly';
    }
    if (skill?.damage || skill?.willpowerDamage || skill?.save || m.kind === 'attack') return 'hostile';
    if (m.utility || m.kind === 'special') return m.target === 'enemy' && (m.effectTemplate || []).length ? 'hostile' : 'self';
    return 'hostile';
}

export function getSkillRange(skill, actor) {
    const r = skill?.mechanics?.range ?? skill?.range;
    return Math.max(1, Number(r ?? actor?.range ?? 1));
}

/** Damage skills without a saving throw hit through an attack roll against AC. */
function usesAttackRoll(skill) {
    if (!skill?.damage && !skill?.willpowerDamage) return false;
    if (skill.save) return false;
    return !skill.check || skill.check.type === 'attack' || skill.check.type === 'none';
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
        const rowBlock = rowBlockReason(board, actor, target, actor.range);
        if (rowBlock) return { legal: false, reason: rowBlock };

        const effAc = getEffectiveAc(board, target);
        const atkBonus = actor.iterativeBonuses[0] + getTerrainAtkBonus(board, actor) + getStatusStatTotals(actor).attackBonus;
        const needed = Math.max(2, Math.min(20, effAc - atkBonus));
        const rollMode = getAttackMode(board, actor, target, { ranged: actor.range > 1 });
        const hitPct = hitChancePct(needed, rollMode.mode);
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
            rollMode: rollMode.mode,
            modeNote: describeMode(rollMode),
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
        const role = getSkillTargetRole(skill);
        const range = getSkillRange(skill, actor);
        // A dying ally can still be healed, so friendly skills may target downed units.
        const explicitTarget = action.targetId
            ? board.units.find(u => u.id === action.targetId && (!u.defeated || (role === 'friendly' && isDowned(u))))
            : null;
        const targetCell = action.targetCell || (explicitTarget ? { x: explicitTarget.x, y: explicitTarget.y } : origin);

        let affectedCells = [];
        let affectedUnits = [];
        if (board.mode === 'tactical' && skill.area) {
            const shape = skill.area.shape;
            const selfCentered = skill.area.origin === 'self' || role === 'self';
            if (!selfCentered && shape !== 'cone' && shape !== 'line' && chebyshevDistance(origin, targetCell) > range) {
                return { legal: false, reason: `Out of range (${chebyshevDistance(origin, targetCell)} > ${range})` };
            }
            affectedCells = getAoeCells({
                shape,
                origin,
                target: selfCentered ? origin : targetCell,
                radius: skill.area.radius,
                length: skill.area.length,
                width: skill.area.width,
                grid: board.grid,
            });
            const cellSet = new Set(affectedCells.map(c => `${c.x},${c.y}`));
            const friendlyFire = Boolean(skill.area.friendlyFire);
            affectedUnits = board.units.filter(u => !u.defeated && cellSet.has(`${u.x},${u.y}`) && (
                role === 'hostile'
                    ? (u.id !== actor.id && (friendlyFire || u.side !== actor.side))
                    : u.side === actor.side
            ));
            if (role !== 'hostile' && !affectedUnits.some(u => u.id === actor.id) && selfCentered) affectedUnits.unshift(actor);
        } else {
            let t = role === 'self' ? actor : explicitTarget;
            if (!t && role === 'friendly') t = actor;
            if (!t) return { legal: false, reason: 'Choose a target' };
            if (role === 'hostile' && t.side === actor.side && t.id !== actor.id && !hasBehavior(actor, 'confused')) {
                return { legal: false, reason: `${skill.name} targets enemies` };
            }
            if (role === 'hostile' && t.id === actor.id) return { legal: false, reason: `${skill.name} targets enemies` };
            if (role === 'friendly' && t.side !== actor.side) return { legal: false, reason: `${skill.name} targets allies` };
            if (board.mode === 'tactical' && t.id !== actor.id) {
                const dist = chebyshevDistance(actor, t);
                if (dist > range) return { legal: false, reason: `Out of range (${dist} > ${range})` };
                if (!hasLineOfSight(board.grid, actor, t)) return { legal: false, reason: 'No line of sight' };
            }
            if (role === 'hostile') {
                const rowBlock = rowBlockReason(board, actor, t, range);
                if (rowBlock) return { legal: false, reason: rowBlock };
            }
            if (isDowned(t) && !skill.heal) return { legal: false, reason: `${t.name} is down; only healing helps now` };
            affectedUnits = [t];
        }
        if (role === 'hostile' && skill.area && board.mode === 'tactical' && !affectedUnits.length) {
            return { legal: false, reason: 'No targets in the area' };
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

        let skillHitPct = null;
        let skillMode = null;
        if (usesAttackRoll(skill) && affectedUnits[0]) {
            const effAc = getEffectiveAc(board, affectedUnits[0]);
            const atk = actor.iterativeBonuses[0] + getTerrainAtkBonus(board, actor) + getStatusStatTotals(actor).attackBonus + Number(skill.atkBonus || skill.mechanics?.attackBonus || 0);
            const needed = Math.max(2, Math.min(20, effAc - atk));
            skillMode = getAttackMode(board, actor, affectedUnits[0], { ranged: range > 1 });
            skillHitPct = hitChancePct(needed, skillMode.mode);
        }

        return {
            legal: true,
            skillName: skill.name,
            hitPct: skillHitPct ?? undefined,
            rollMode: skillMode?.mode || null,
            modeNote: skillMode ? describeMode(skillMode) : '',
            damageType: skill.damage ? getSkillDamageType(skill) : '',
            targetRole: role,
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
/**
 * Executes one action for the acting unit, enforcing whose turn it is and the unit's
 * per-turn budget (movement cells, one action, one bonus action) unless the board
 * was created with `enforceTurns: false` (sandbox / legacy math tests).
 */
export function executeAction(prevBoard, action = {}) {
    if (prevBoard?.enforceTurns === false) return executeActionUnchecked(prevBoard, action);
    const actorPrev = prevBoard?.units?.find(u => u.id === action.actorId);
    const skill = (action.type === 'skill' || action.type === 'spell') ? prevBoard?.skills?.[action.skillId] : null;
    const slot = getActionSlot(action, skill);
    if (actorPrev) {
        const probe = { ...actorPrev, budget: actorPrev.budget ? { ...actorPrev.budget } : freshBudget(actorPrev) };
        const reason = whyCannotAct(prevBoard, probe, slot);
        if (reason) return { board: prevBoard, ok: false, reason };
    }
    if (action.type === 'wait') return endTurn(prevBoard, action.actorId);

    const res = executeActionUnchecked(prevBoard, action);
    if (!res.ok) return res;
    const actor = res.board.units.find(u => u.id === action.actorId);
    if (actor) {
        const budget = ensureBudget(actor);
        if (slot === 'move') budget.move = Math.max(0, budget.move - Number(res.moveCost || 0));
        else if (slot === 'action') budget.action = false;
        else if (slot === 'bonus') budget.bonus = false;
        if (action.type === 'dash') budget.move += Math.max(0, Number(actor.move || 0));
        if (action.type === 'flee' || actor.fled || actor.defeated) actor.turnDone = true;
    }
    if ((action.type === 'flee' || action.type === 'surrender') && !res.board.finished) return { ...endTurn(res.board, action.actorId), ok: true };
    return res;
}

/** Runs one action without turn checks, then the follow-ups it may trigger (boss phases, morale, end of fight). */
function executeActionUnchecked(prevBoard, action = {}) {
    const res = executeActionCore(prevBoard, action);
    if (res.ok && !res.board.finished) {
        afterResolution(res.board, nextRng(res.board));
        checkEncounterEnd(res.board);
    }
    return res;
}

/** Things that happen as a result of damage: a boss entering its bloodied phase, and enemy morale. */
function afterResolution(board, rng) {
    for (const u of board.units) {
        if (u.isBoss && !u.defeated && !u._bloodiedTriggered && u.hp <= Math.floor(u.maxHp / 2)) applyBloodiedPhase(board, u);
    }
    evaluateMorale(board, rng);
}

function applyBloodiedPhase(board, boss) {
    const cfg = boss.bossPhase || {};
    boss._bloodiedTriggered = true;
    const atk = Number(cfg.atkBonus ?? 2);
    if (atk) {
        boss.atkBonus += atk;
        boss.iterativeBonuses = boss.iterativeBonuses.map(b => b + atk);
    }
    if (cfg.acBonus) boss.ac += Number(cfg.acBonus);
    if (cfg.heal) boss.hp = Math.min(boss.maxHp, boss.hp + Number(cfg.heal));
    const extra = Boolean(cfg.extraAttack);
    if (extra) {
        boss.attacksPerRound += 1;
        boss.iterativeBonuses = [...boss.iterativeBonuses, boss.iterativeBonuses[boss.iterativeBonuses.length - 1] ?? boss.atkBonus];
    }
    boss.statuses.push({ name: cfg.name || 'Bloodied Fury', attackBonus: 0, rounds: 99 });
    board.log.push(`[BOSS PHASE] ${boss.name} is bloodied and enters ${cfg.name || 'a furious second phase'}: +${atk} to hit${extra ? ', one more attack' : ''}!`);
}

function executeActionCore(prevBoard, action = {}) {
    const board = deepClone(prevBoard);
    if (board.finished) return { board, ok: false, reason: 'Encounter already finished' };

    const actor = board.units.find(u => u.id === action.actorId);
    if (!actor || actor.defeated) return { board, ok: false, reason: 'Invalid actor' };
    if (hasBehavior(actor, 'stunned')) {
        actor.actedThisRound = true;
        board.log.push(`${actor.name} is stunned and cannot act!`);
        return { board, ok: false, reason: `${actor.name} is stunned` };
    }

    const rng = nextRng(board);

    if (action.type === 'move' && board.mode === 'tactical') {
        const blocked = new Set(board.units.filter(u => !u.defeated && u.id !== actor.id).map(u => `${u.x},${u.y}`));
        const maxMove = board.enforceTurns === false ? actor.move : (actor.budget?.move ?? actor.move);
        if (!action.targetCell) return { board, ok: false, reason: 'No destination' };
        const pathRes = findPath(board.grid, { x: actor.x, y: actor.y }, action.targetCell, maxMove, blocked);
        if (!pathRes || blocked.has(`${action.targetCell.x},${action.targetCell.y}`)) return { board, ok: false, reason: 'Destination unreachable' };
        actor.x = action.targetCell.x;
        actor.y = action.targetCell.y;
        actor.movedThisRound = true;
        board.log.push(`${actor.name} moved to (${actor.x}, ${actor.y}).`);
        return { board, ok: true, moveCost: pathRes.cost };
    }

    if (action.type === 'dash') {
        board.log.push(`${actor.name} dashes, doubling their movement this turn.`);
        return { board, ok: true };
    }

    if (action.type === 'flee') {
        actor.fled = true;
        actor.defeated = true;
        actor.brokenReason = 'fled';
        board.log.push(`${actor.name} fled the battle.`);
        checkEncounterEnd(board);
        return { board, ok: true };
    }

    if (action.type === 'transform' || action.type === 'revert_form') {
        const formId = action.type === 'revert_form' ? null : action.formId;
        if (formId && !actor.formLoadouts?.[formId]) return { board, ok: false, reason: 'Unknown form' };
        if ((formId || null) === (actor.activeFormId || null)) return { board, ok: false, reason: formId ? 'Already in that form' : 'Not transformed' };
        applyFormLoadout(board, actor, formId);
        return { board, ok: true };
    }

    if (action.type === 'attack' || action.type === 'multiattack') {
        // A single aimed target that can't be hit at all is rejected, so the action is not wasted.
        if (!(Array.isArray(action.targets) && action.targets.length)) {
            const pv = previewAction(board, actor.id, action);
            if (!pv.legal) return { board, ok: false, reason: pv.reason };
        }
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
            const rowBlock = rowBlockReason(board, actor, target, actor.range);
            if (rowBlock) {
                board.log.push(`${actor.name}'s strike #${i + 1} can't reach: ${rowBlock}.`);
                continue;
            }

            const actorStatusMod = getStatusStatTotals(actor);
            const targetStatusMod = getStatusStatTotals(target);
            const bonus = (actor.iterativeBonuses[i] ?? actor.atkBonus) + getTerrainAtkBonus(board, actor) + actorStatusMod.attackBonus;
            const effAc = getEffectiveAc(board, target);
            const mode = getAttackMode(board, actor, target, { ranged: actor.range > 1 });
            const { d20, rolls } = rollD20(rng, mode.mode);
            const modeTag = mode.mode === 'normal' ? '' : ` [${mode.mode === 'adv' ? 'ADV' : 'DIS'} ${rolls.join('/')}]`;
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
                const dmgType = actor.damageType || inferDamageType(actor.weaponName || '', '');
                const traited = applyDamageTraits(target, dmg, dmgType);
                dmg = traited.dmg;
                target.hp -= dmg;
                board.log.push(`${actor.name} strike #${i + 1} (${d20}+${bonus}=${total} vs AC ${effAc})${modeTag} ${isCrit ? 'CRIT ' : ''}hit ${target.name} for ${dmg}${dmgType ? ` ${dmgType}` : ''} dmg${traited.tag ? ` (${traited.tag})` : ''}!`);
                triggerCompiledPassives(board, 'hit', actor, { target }, rng);
                triggerCompiledPassives(board, 'damaged', target, { target: actor }, rng);
                checkDefeatAndWillpower(board, target, 'flee', actor);
            } else {
                board.log.push(`${actor.name} strike #${i + 1} (${d20}+${bonus}=${total} vs AC ${effAc})${modeTag} missed ${target.name}.`);
            }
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
        if (actor.id === 'pc' && (skill.sourceClassId || skill.type === 'class-feature' || actor.skillMeta?.[action.skillId]?.source === 'class')) {
            board.classSkillUses = (board.classSkillUses || 0) + 1;
        }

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
                if (isDowned(t)) {
                    board.log.push(`${actor.name} cast ${skill.name} on ${t.name} (+${h} HP).`);
                    reviveUnit(board, t, h);
                    continue;
                }
                t.hp = Math.min(t.maxHp, t.hp + h);
                board.log.push(`${actor.name} cast ${skill.name} on ${t.name} (+${h} HP).`);
                continue;
            }

            let critMult = 1;
            if (usesAttackRoll(skill)) {
                const bonus = actor.iterativeBonuses[0] + getTerrainAtkBonus(board, actor)
                    + getStatusStatTotals(actor).attackBonus + Number(skill.atkBonus || skill.mechanics?.attackBonus || 0);
                const effAc = getEffectiveAc(board, t);
                const mode = getAttackMode(board, actor, t, { ranged: getSkillRange(skill, actor) > 1 });
                const { d20, rolls } = rollD20(rng, mode.mode);
                const modeTag = mode.mode === 'normal' ? '' : ` [${mode.mode === 'adv' ? 'ADV' : 'DIS'} ${rolls.join('/')}]`;
                const hit = d20 === 20 || (d20 !== 1 && d20 + bonus >= effAc);
                triggerCompiledPassives(board, 'attacked', t, { target: actor }, rng);
                if (!hit) {
                    board.log.push(`${actor.name}'s ${skill.name} (${d20}+${bonus}=${d20 + bonus} vs AC ${effAc})${modeTag} missed ${t.name}.`);
                    continue;
                }
                if (d20 === 20) critMult = 2;
                board.log.push(`${actor.name}'s ${skill.name} (${d20}+${bonus}=${d20 + bonus} vs AC ${effAc})${modeTag} ${critMult > 1 ? 'CRIT ' : ''}hit ${t.name}.`);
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
                let dmg = Math.max(1, rollFormula(skill.damage, rng).total) * critMult;
                const reduction = getStatusStatTotals(t).damageReduction;
                if (reduction > 0) dmg = Math.max(0, dmg - reduction);
                if (saved && skill.save?.halfOnSave) dmg = Math.floor(dmg / 2);
                else if (saved && !skill.save?.halfOnSave) dmg = 0;
                const dmgType = getSkillDamageType(skill);
                const traited = applyDamageTraits(t, dmg, dmgType);
                dmg = traited.dmg;
                if (traited.tag === 'immune') board.log.push(`${t.name} is immune to ${dmgType}.`);
                if (dmg > 0) {
                    t.hp -= dmg;
                    board.log.push(`${skill.name} dealt ${dmg}${dmgType ? ` ${dmgType}` : ''} dmg to ${t.name}${traited.tag ? ` (${traited.tag})` : ''}.`);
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
        const target = board.units.find(u => u.id === (action.targetId || actor.id) && (!u.defeated || isDowned(u))) || actor;
        if (board.mode === 'tactical' && target.id !== actor.id && chebyshevDistance(actor, target) > 1) {
            if (owned) owned.qty += 1;
            return { board, ok: false, reason: `${target.name} is too far away to hand them an item` };
        }
        if (item.heal) {
            const h = Math.max(1, rollFormula(String(item.heal), rng).total);
            board.log.push(`${actor.name} used ${item.name} on ${target.name} (+${h} HP).`);
            if (isDowned(target)) reviveUnit(board, target, h);
            else target.hp = Math.min(target.maxHp, target.hp + h);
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
        actor.actedThisRound = true;
        return { board, ok: true };
    }

    if (action.type === 'stabilize') {
        const target = board.units.find(u => u.id === action.targetId);
        if (!target || !isDowned(target)) return { board, ok: false, reason: 'Stabilize needs a downed ally' };
        if (target.side !== actor.side) return { board, ok: false, reason: 'Stabilize targets allies' };
        if (target.stable) return { board, ok: false, reason: `${target.name} is already stable` };
        if (board.mode === 'tactical' && chebyshevDistance(actor, target) > 1) return { board, ok: false, reason: `Move next to ${target.name} first` };
        stabilizeCheck(board, actor, target, rng);
        actor.actedThisRound = true;
        return { board, ok: true };
    }

    if (action.type === 'surrender') {
        actor.defeated = true;
        actor.brokenReason = 'surrender';
        if (!actor.statuses.includes('Surrendered')) actor.statuses.push('Surrendered');
        board.log.push(`${actor.name} throws down their weapons and surrenders.`);
        checkEncounterEnd(board);
        return { board, ok: true };
    }

    if (action.type === 'defend') {
        if (!actor.statuses.includes('defending')) actor.statuses.push('defending');
        actor.actedThisRound = true;
        board.log.push(`${actor.name} took a defensive stance (attacks against them have disadvantage).`);
        return { board, ok: true };
    }

    return { board, ok: true };
}

/**
 * Deterministic local AI: picks the next action for a unit given what is left of its turn.
 * Call repeatedly (see runAiUnitTurn) until it returns null.
 */
export function chooseLocalAiAction(board, unitId) {
    const actor = board.units.find(u => u.id === unitId && !u.defeated);
    if (!actor) return null;
    if (hasBehavior(actor, 'stunned')) return null;
    const budget = actor.budget || freshBudget(actor);
    const enforce = board.enforceTurns !== false;
    const canAct = !enforce || budget.action;
    const canMove = board.mode === 'tactical' && board.grid && (!enforce || budget.move > 0);
    if (hasBehavior(actor, 'charmed')) return canAct ? { actorId: actor.id, type: 'defend' } : null;

    // A routed unit gives up if cornered, otherwise runs.
    if (isRouted(actor)) {
        if (!canAct) return null;
        const cornered = board.mode === 'tactical'
            && board.units.some(u => !u.defeated && u.side !== actor.side && chebyshevDistance(actor, u) <= 1);
        return { actorId: actor.id, type: cornered ? 'surrender' : 'flee' };
    }

    const isChaotic = hasBehavior(actor, 'confused') || hasBehavior(actor, 'berserk');
    const foes = (isChaotic
        ? board.units.filter(u => !u.defeated && !u.observing && u.id !== actor.id)
        : board.units.filter(u => !u.defeated && !u.observing && u.side !== actor.side))
        .sort((a, b) => chebyshevDistance(actor, a) - chebyshevDistance(actor, b));
    if (!foes.length) return null;
    const target = foes[0];

    // Step out of a boss's telegraphed area first, ending as close to the target as possible.
    const tele = board.bossTelegraph;
    if (canMove && tele?.cells?.length && tele.bossId !== actor.id) {
        const boss = board.units.find(u => u.id === tele.bossId);
        const danger = new Set(tele.cells.map(c => `${c.x},${c.y}`));
        if (boss && boss.side !== actor.side && danger.has(`${actor.x},${actor.y}`)) {
            const safe = getReachableCells(board, actor)
                .filter(c => !danger.has(`${c.x},${c.y}`))
                .sort((a, b) => chebyshevDistance(a, target) - chebyshevDistance(b, target) || a.cost - b.cost)[0];
            if (safe) return { actorId: actor.id, type: 'move', targetCell: { x: safe.x, y: safe.y } };
        }
    }

    if (hasBehavior(actor, 'frightened') && board.mode === 'tactical' && board.grid) {
        if (canMove) {
            const away = getReachableCells(board, actor)
                .sort((a, b) => chebyshevDistance(b, target) - chebyshevDistance(a, target))[0];
            if (away && chebyshevDistance(away, target) > chebyshevDistance(actor, target)) {
                return { actorId: actor.id, type: 'move', targetCell: { x: away.x, y: away.y } };
            }
        }
        return canAct ? { actorId: actor.id, type: 'defend' } : null;
    }

    if (canAct) {
        const allies = board.units.filter(u => (!u.defeated || isDowned(u)) && u.side === actor.side);
        const usable = (actor.skillIds || [])
            .map(id => ({ id, skill: board.skills?.[id] }))
            .filter(({ skill }) => skill && !skill.mechanics?.passive);
        // 1. Heal a dying ally first, then a badly hurt one.
        const hurtList = allies
            .filter(u => isDowned(u) || u.hp < u.maxHp * 0.5)
            .sort((a, b) => (isDowned(b) - isDowned(a)) || (a.hp / a.maxHp - b.hp / b.maxHp));
        for (const hurt of hurtList) {
            for (const { id, skill } of usable) {
                if (!skill.heal || getSkillTargetRole(skill) !== 'friendly') continue;
                const act = { actorId: actor.id, type: 'skill', skillId: id, targetId: hurt.id, targetCell: { x: hurt.x, y: hurt.y } };
                if (previewAction(board, actor.id, act).legal) return act;
            }
        }
        // 1b. No heal: stabilize a dying ally within reach.
        const dying = allies.find(u => isDowned(u) && !u.stable
            && (board.mode !== 'tactical' || chebyshevDistance(actor, u) <= 1));
        if (dying) return { actorId: actor.id, type: 'stabilize', targetId: dying.id };
        // 2. Best damaging skill that is legal right now.
        let best = null;
        for (const { id, skill } of usable) {
            if (getSkillTargetRole(skill) !== 'hostile' || !skill.damage) continue;
            for (const foe of foes) {
                const act = { actorId: actor.id, type: 'skill', skillId: id, targetId: foe.id, targetCell: { x: foe.x, y: foe.y } };
                const pv = previewAction(board, actor.id, act);
                if (!pv.legal) continue;
                const score = (pv.avgDmg || 0) * Math.max(1, (pv.affectedUnitIds || []).length) * ((pv.hitPct ?? 100) / 100);
                if (!best || score > best.score) best = { act, score };
            }
        }
        const basicAvg = estimateFormulaStats(actor.damage).avg * (actor.attacksPerRound || 1);
        // Prefer the weakest foe the basic attack can actually hit (range, line of sight, Traditional rows).
        const inReach = foes
            .filter(f => previewAction(board, actor.id, { type: 'attack', targetId: f.id }).legal)
            .sort((a, b) => (a.hp / a.maxHp) - (b.hp / b.maxHp) || chebyshevDistance(actor, a) - chebyshevDistance(actor, b))[0];
        if (best && (!inReach || best.score >= basicAvg * 0.6)) return best.act;
        // 3. Basic attack on the nearest foe in reach.
        if (inReach) {
            return { actorId: actor.id, type: actor.attacksPerRound > 1 ? 'multiattack' : 'attack', targetId: inReach.id };
        }
    }

    // 4. Close the distance with the movement left.
    if (canMove) {
        const reach = getReachableCells(board, actor);
        const scored = reach
            .map(c => ({ c, d: chebyshevDistance(c, target), los: hasLineOfSight(board.grid, c, target) }))
            .sort((a, b) => {
                const aIn = a.d <= actor.range && a.los ? 0 : 1;
                const bIn = b.d <= actor.range && b.los ? 0 : 1;
                return aIn - bIn || a.d - b.d || a.c.cost - b.c.cost;
            });
        const pick = scored[0];
        if (pick && pick.d < chebyshevDistance(actor, target)) {
            return { actorId: actor.id, type: 'move', targetCell: { x: pick.c.x, y: pick.c.y } };
        }
    }

    if (canAct && enforce) return { actorId: actor.id, type: 'defend' };
    return null;
}

/**
 * Plays out one AI unit's whole turn with the local AI (optionally asking `pick` first for each step),
 * then ends that unit's turn. `pick(board, unitId)` may return an action or null.
 */
export async function runAiUnitTurn(prevBoard, unitId, pick = null) {
    let board = prevBoard;
    for (let step = 0; step < 6 && !board.finished; step++) {
        const unit = board.units.find(u => u.id === unitId);
        if (!unit || !isUnitsTurn(board, unit)) break;
        let act = pick ? await Promise.resolve(pick(board, unitId)).catch(() => null) : null;
        let res = act ? executeAction(board, { ...act, actorId: unitId }) : null;
        if (!res?.ok) {
            act = chooseLocalAiAction(board, unitId);
            if (!act) break;
            res = executeAction(board, act);
            if (!res.ok) break;
        }
        board = res.board;
    }
    const unit = board.units.find(u => u.id === unitId);
    if (!board.finished && unit && isUnitsTurn(board, unit)) board = endTurn(board, unitId).board;
    return board;
}

/** Runs every pending AI turn until a player-controlled unit is up or the fight ends. */
export async function runPendingAiTurns(prevBoard, pick = null, { maxUnits = 64 } = {}) {
    let board = prevBoard;
    for (let i = 0; i < maxUnits && !board.finished; i++) {
        const pending = getPendingAiUnitIds(board);
        if (!pending.length) break;
        board = await runAiUnitTurn(board, pending[0], pick);
    }
    return board;
}

/** Start-of-turn upkeep for one unit: status durations and DoT, form timers, hazards, regeneration. */
function tickUnitUpkeep(board, u, getRng) {
    u.actedThisRound = false;
    u.movedThisRound = false;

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

    if (u.activeFormId && u.formRoundsLeft != null) {
        u.formRoundsLeft -= 1;
        if (u.formRoundsLeft <= 0) {
            const name = u.formLoadouts?.[u.activeFormId]?.name || 'their form';
            const back = u.persistentFormId && u.persistentFormId !== u.activeFormId && u.formLoadouts?.[u.persistentFormId] ? u.persistentFormId : null;
            applyFormLoadout(board, u, back, { silent: true });
            if (back) u.persistentFormId = back;
            board.log.push(`${u.name}'s ${name} wore off.`);
        }
    }

    if (u._activeForm && u._activeForm.roundsLeft != null) {
        u._activeForm.roundsLeft -= 1;
        if (u._activeForm.roundsLeft <= 0 && u._priorForm) {
            Object.assign(u, u._priorForm);
            delete u._priorForm;
            delete u._activeForm;
            board.log.push(`${u.name} reverted to their original form.`);
        }
    }

    if (u.defeated) return;
    if (board.grid) {
        const terr = TERRAIN_MODIFIERS[getTerrainAt(board.grid, u.x, u.y)];
        if (terr?.hazardDice) {
            const hdmg = Math.max(1, rollFormula(terr.hazardDice, getRng()).total);
            u.hp -= hdmg;
            board.log.push(`${u.name} took ${hdmg} hazard terrain damage.`);
            checkDefeatAndWillpower(board, u);
        }
    }
    if (u.defeated) return;
    for (const r of evaluatePassives('round-start', u, {})) {
        if (r.heal) {
            u.hp = Math.min(u.maxHp, u.hp + r.heal);
            board.log.push(`${u.name}: ${r.note}`);
        }
    }
    triggerCompiledPassives(board, 'round-start', u, {}, null);
}

function lazyRng(board) {
    let rng = null;
    return () => {
        if (!rng) rng = nextRng(board);
        return rng;
    };
}

/** Begins one unit's turn: fresh budget, upkeep, and an automatic skip when stunned. */
function beginUnitTurn(board, u, getRng = lazyRng(board), { upkeep = true } = {}) {
    u.turnDone = false;
    u.budget = freshBudget(u);
    // A unit's first turn has no upkeep, so nobody takes hazard or status damage before acting once.
    if (upkeep && u._hadTurn) {
        tickUnitUpkeep(board, u, getRng);
        afterResolution(board, getRng());
    }
    u._hadTurn = true;
    if (!takesTurns(u)) {
        u.turnDone = true;
        return;
    }
    if (u.surprised) {
        u.surprised = false;
        u.turnDone = true;
        board.log.push(`${u.name} is surprised and loses their first turn.`);
        return;
    }
    if (u.isBoss && u.telegraph !== false && board.mode) {
        if (board.bossTelegraph?.bossId === u.id) resolveBossTelegraph(board, u, getRng());
        else if (!board.bossTelegraph && board.round >= 2 && (board.round - 2) % 3 === 0) declareTelegraphFor(board, u);
        if (u.defeated) return;
    }
    if (hasBehavior(u, 'stunned')) {
        board.log.push(`${u.name} is stunned and loses their turn.`);
        u.turnDone = true;
    }
}

function beginSide(board, side, opts = {}) {
    board.activeSide = side;
    const getRng = lazyRng(board);
    for (const u of board.units) {
        if (u.side === side && takesTurns(u)) beginUnitTurn(board, u, getRng, opts);
        else if (u.side === side) u.turnDone = true;
    }
}

function startNewRound(board) {
    board.round += 1;
    board.log.push(`--- Round ${board.round} ---`);
    if (board.units.some(u => isDowned(u) && !u.stable)) rollDeathSavesForRound(board, nextRng(board));
}

/** The boss marks an area it will hit at the start of its next turn, so the party can get clear. */
function declareTelegraphFor(board, boss) {
    const foes = board.units.filter(u => !u.defeated && u.side !== boss.side);
    if (!foes.length) return;
    const cfg = boss.telegraph || {};
    const name = String(cfg.name || 'Devastating Strike');
    const damage = String(cfg.damage || `${2 + Math.floor(Number(boss.level || 1) / 4)}d8`);
    const save = { ability: 'ref', dc: Number(cfg.dc || boss.spellDc || 13), halfOnSave: true };
    let cells = [];
    let targetCell = null;
    if (board.mode === 'tactical' && board.grid) {
        // Aim where the most foes stand within one cell of each other.
        let best = null;
        for (const f of foes) {
            const area = getAoeCells({ shape: 'burst', origin: f, target: f, radius: 1, grid: board.grid, requireLos: false });
            const keys = new Set(area.map(c => `${c.x},${c.y}`));
            const hits = foes.filter(o => keys.has(`${o.x},${o.y}`)).length;
            if (!best || hits > best.hits) best = { hits, area, cell: { x: f.x, y: f.y } };
        }
        cells = best.area;
        targetCell = best.cell;
    }
    board.bossTelegraph = {
        bossId: boss.id,
        bossName: boss.name,
        name,
        area: board.mode === 'tactical' ? { shape: 'burst', radius: 1 } : null,
        targetCell,
        cells,
        damage,
        save,
        warning: board.mode === 'tactical'
            ? `${boss.name} winds up ${name}! Get out of the marked area before its next turn.`
            : `${boss.name} winds up ${name}! It will hit the whole front line on its next turn. Defend or move to the back row.`,
        round: board.round,
    };
    board.log.push(`[TELEGRAPH] ${board.bossTelegraph.warning}`);
}

function resolveBossTelegraph(board, boss, rng) {
    const t = board.bossTelegraph;
    board.bossTelegraph = null;
    if (!t) return;
    const keys = new Set((t.cells || []).map(c => `${c.x},${c.y}`));
    const victims = board.units.filter(u => !u.defeated && u.side !== boss.side && (
        board.mode === 'tactical' ? keys.has(`${u.x},${u.y}`) : defaultRow(u) === 'front'
    ));
    board.log.push(`${boss.name} unleashes ${t.name}!${victims.length ? '' : ' It hits nothing.'}`);
    const type = inferDamageType(t.name, '');
    for (const v of victims) {
        const mod = v.saves?.[t.save.ability] || 0;
        const sr = rng.nextInt(1, 20);
        const defending = (v.statuses || []).includes('defending');
        const saved = sr + mod + (defending ? 2 : 0) >= t.save.dc;
        let dmg = Math.max(1, rollFormula(t.damage, rng).total);
        if (saved) dmg = Math.floor(dmg / 2);
        const traited = applyDamageTraits(v, dmg, type);
        v.hp -= traited.dmg;
        board.log.push(`${v.name} ${saved ? 'dodges partly' : 'is caught'} (${sr}+${mod}${defending ? '+2' : ''} vs DC ${t.save.dc}) and takes ${traited.dmg} dmg${traited.tag ? ` (${traited.tag})` : ''}.`);
        checkDefeatAndWillpower(board, v, 'flee', boss);
    }
    checkEncounterEnd(board);
}

function startFirstTurns(board) {
    if (board.turnStyle === 'initiative' && board.initiativeOrder?.length) {
        board.turnIndex = -1;
        board.activeUnitId = null;
        advanceInitiative(board, { upkeep: false });
    } else {
        beginSide(board, 'ally', { upkeep: false });
        if (board.units.every(u => u.side !== 'ally' || u.turnDone)) advancePhased(board);
    }
}

function advanceInitiative(board, opts = {}) {
    const order = board.initiativeOrder || [];
    for (let guard = 0; guard < order.length * 3 + 2 && !board.finished; guard++) {
        board.turnIndex = (Number(board.turnIndex ?? -1)) + 1;
        if (board.turnIndex >= order.length) {
            board.turnIndex = 0;
            startNewRound(board);
        }
        const unit = board.units.find(u => u.id === order[board.turnIndex]?.unitId);
        if (!unit || !takesTurns(unit)) continue;
        board.activeUnitId = unit.id;
        beginUnitTurn(board, unit, lazyRng(board), opts);
        checkEncounterEnd(board);
        if (!unit.turnDone) return;
    }
    board.activeUnitId = null;
}

function advancePhased(board) {
    for (let guard = 0; guard < 6 && !board.finished; guard++) {
        const side = board.activeSide || 'ally';
        const pending = board.units.some(u => u.side === side && takesTurns(u) && !u.turnDone);
        if (pending) return;
        if (side === 'ally') {
            beginSide(board, 'enemy');
        } else {
            startNewRound(board);
            beginSide(board, 'ally');
        }
        checkEncounterEnd(board);
    }
}

/**
 * Ends a unit's turn and hands play to the next unit (initiative) or, once every unit
 * of the acting side is done, to the other side (phased). Rounds advance automatically.
 */
export function endTurn(prevBoard, unitId) {
    const board = deepClone(prevBoard);
    if (board.finished) return { board, ok: false, reason: 'Encounter already finished' };
    const unit = board.units.find(u => u.id === unitId);
    if (!unit) return { board, ok: false, reason: 'Invalid unit' };
    if (board.turnStyle === 'initiative') {
        if (board.activeUnitId && board.activeUnitId !== unit.id) return { board, ok: false, reason: `It is not ${unit.name}'s turn` };
        unit.turnDone = true;
        advanceInitiative(board);
    } else {
        unit.turnDone = true;
        advancePhased(board);
    }
    checkEncounterEnd(board);
    return { board, ok: true };
}

/** Phased mode: ends the turn of every remaining unit on the acting side that the player controls. */
export function endPlayerPhase(prevBoard) {
    let board = deepClone(prevBoard);
    for (const u of board.units) {
        if (u.side === (board.activeSide || 'ally') && takesTurns(u) && !isAiControlled(board, u)) u.turnDone = true;
    }
    advancePhased(board);
    checkEncounterEnd(board);
    return { board, ok: true };
}

/** Units the AI should act for right now, in order. */
export function getPendingAiUnitIds(board) {
    if (!board || board.finished || board.phase === 'deployment') return [];
    if (board.turnStyle === 'initiative') {
        const u = board.units.find(x => x.id === board.activeUnitId);
        return u && isAiControlled(board, u) && isUnitsTurn(board, u) ? [u.id] : [];
    }
    return board.units.filter(u => isAiControlled(board, u) && isUnitsTurn(board, u)).map(u => u.id);
}

/** Legacy whole-round upkeep (every unit at once). The turn flow uses endTurn / endPlayerPhase instead. */
export function advanceRound(prevBoard) {
    const board = deepClone(prevBoard);
    board.round += 1;
    const getRng = lazyRng(board);
    for (const u of board.units) {
        tickUnitUpkeep(board, u, getRng);
        u.budget = freshBudget(u);
        u.turnDone = false;
    }
    board.activeSide = 'ally';
    checkEncounterEnd(board);
    board.log.push(`--- Round ${board.round} ---`);
    return board;
}

/**
 * Swaps a unit into a registered form (or back to its base loadout when formId is null).
 * Full-shift forms replace the skill list; additive aspects add to it. Use counters persist.
 */
function applyFormLoadout(board, u, formId, { silent = false } = {}) {
    const base = { skillIds: u.baseSkillIds || [], passives: u.basePassives || [] };
    const prevName = u.activeFormId ? (u.formLoadouts?.[u.activeFormId]?.name || 'form') : '';
    if (u._formBaseStats) {
        Object.assign(u, u._formBaseStats);
        delete u._formBaseStats;
    }
    u.formRoundsLeft = null;
    if (!formId) {
        u.skillIds = [...base.skillIds];
        u.passives = [...base.passives];
        u.activeFormId = null;
        if (!silent) u.persistentFormId = null;
        if (!silent) board.log.push(`${u.name} returned to their normal form${prevName ? ` from ${prevName}` : ''}.`);
        return;
    }
    const lo = u.formLoadouts[formId];
    u.skillIds = lo.replaceSkills ? [...(lo.skillIds || [])] : [...new Set([...base.skillIds, ...(lo.skillIds || [])])];
    u.passives = lo.replaceSkills ? [...(lo.passives || [])] : [...new Set([...base.passives, ...(lo.passives || [])])];
    u.abilityUses = { ...(lo.abilityUses || {}), ...(u.abilityUses || {}) };
    if (lo.stats && typeof lo.stats === 'object') {
        u._formBaseStats = { ac: u.ac, atkBonus: u.atkBonus, iterativeBonuses: [...(u.iterativeBonuses || [])], damage: u.damage, move: u.move };
        if (lo.stats.ac != null) u.ac = Number(lo.stats.ac);
        if (lo.stats.attackBonus != null) {
            const delta = Number(lo.stats.attackBonus) - u.atkBonus;
            u.atkBonus = Number(lo.stats.attackBonus);
            u.iterativeBonuses = (u.iterativeBonuses || [u.atkBonus]).map(b => b + delta);
        }
        if (lo.stats.damage) u.damage = String(lo.stats.damage);
        if (lo.stats.speed != null) u.move = Math.max(1, Number(lo.stats.speed));
    }
    u.activeFormId = formId;
    const mode = lo.duration?.mode || 'toggle';
    if (mode === 'rounds') u.formRoundsLeft = Math.max(1, Number(lo.duration.rounds) || 3);
    // Only at-will forms carry over after the fight; combat / timed forms end with it.
    if (mode === 'toggle') u.persistentFormId = formId;
    if (!silent) {
        const lasts = mode === 'rounds' ? `, ${u.formRoundsLeft} rounds` : mode === 'combat' ? ', until the fight ends' : '';
        board.log.push(`${u.name} shifted into ${lo.name} (${lo.replaceSkills ? 'Full-Shift' : 'Additive Aspect'}${lasts}).`);
    }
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
            fled: Boolean(u.fled),
            surrendered: u.brokenReason === 'surrender',
        })),
        resolvedEnemyNames,
        resourceLedger: deepClone(board.resourceLedger),
        unitsFinal: board.units.map(u => {
            const statuses = u.statuses.filter(s => s !== 'defending' && s !== 'Routed');
            if (u.dead) statuses.push('Dead');
            else if (u.downed) statuses.push(u.stable ? 'Unconscious (stable)' : 'Dying');
            else if (u.hp <= 0 && outcome === 'defeat' && !statuses.includes('Defeated')) {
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
                fled: Boolean(u.fled),
                downed: Boolean(u.downed),
                stable: Boolean(u.stable),
                dead: Boolean(u.dead),
                activeFormId: u.activeFormId || null,
                startFormId: u.startFormId || null,
                persistentFormId: u.persistentFormId || null,
                persistentFormName: u.persistentFormId ? (u.formLoadouts?.[u.persistentFormId]?.name || u.persistentFormId) : null,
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
        roundsLeft: (form.duration?.mode === 'rounds' || (!form.duration?.mode && !form.duration?.permanent)) ? Number(form.duration?.rounds ?? 3) : null,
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
