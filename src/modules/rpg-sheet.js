/**
 * Full Multihog-Aligned RPG Sheet (PC & Party), Benched Party, XP/Level-Up & Quests/Deadlines.
 * Dynamically shaped by active RpgSystemSchema (attributes, modifierMode, saves, derived formulas, toggleable sections).
 * Includes PR #35 hasFightingPlayer() defeat aftermath guard and deterministic Class Loadout auto-sync.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';
import { diffTimeHours } from '../core/time/clock.js';
import { createSeededRng } from '../core/dice/dice.js';
import { STARTER_CLASSES, applyClassProgression } from '../core/rulesets/classes.js';
import { getRuleset, computeDerivedSheetStats } from '../core/rulesets/rulesets.js';
import { NO_SKILL_STAT, keepSkillStats } from '../core/rulesets/skill-stats.js';
import { normalizeCardSectionsData, resolveSectionLayout, sectionPromptLines } from '../core/entities/card-sections.js';
import {
    resolveCardProfile,
    blockFlags,
    isBlockOn,
    aiBlockedFields,
    normalizeCardOverrides,
    applyPoolChange,
    formatPoolsLine,
    sheetHeaderParts,
} from '../core/entities/card-profiles.js';
import { applyPlayerCardDelta } from './player-card.js';
import {
    buildProgressionRules,
    isProgressionActive,
    ensureUnitProgression,
    grantLevelPoints,
    grantRetroactivePoints,
    grantPoints,
    spendPoints,
    respecUnit,
    unspentSummary,
    describeLedgerEntry,
    getPool,
} from '../core/rulesets/progression.js';
import { skillGrowthByUse } from '../core/rulesets/advancement.js';
import { totalSkillRanks } from '../core/rulesets/skill-growth.js';
import {
    resolveAdvancementRules,
    applyAdvancementSchema,
    applyXpAwards,
    applyLevelUpDelta,
    applyProposedLevelUps,
    applyCombatXp,
    applyQuestXp,
    benchXpAward,
    applySkillProgress,
    applyCombatSkillGrowth,
    applyImproveSkill,
    syncEffectiveLevels,
    initPartyMemberXp,
    levelTag,
    promptAdvancementExtra,
} from './rpg-sheet-advancement.js';

export { resolveAdvancementRules } from './rpg-sheet-advancement.js';

function slug(s) {
    return String(s || 'entry').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'entry';
}

const INCAPACITATING_STATUS_RE = /\b(defeated|dead|unconscious|dying|incapacitated|willpower\s+broken|fled|surrendered)\b/i;

/**
 * Normalizes a string or rich object entry (trait, ability, skill, spell, status, item)
 * into a consistent rich structure for tooltips and display while preserving backwards compatibility.
 */
export function normalizeRichEntry(entry, fallbackCategory = '') {
    if (typeof entry === 'string') {
        return {
            name: entry,
            category: fallbackCategory,
            description: '',
            effect: '',
            meta: '',
        };
    }
    if (!entry || typeof entry !== 'object') {
        return { name: '', category: fallbackCategory, description: '', effect: '', meta: '' };
    }
    const usesMeta = entry.maxUses ? `Uses: ${entry.uses ?? entry.maxUses}/${entry.maxUses}` : '';
    const durMeta = entry.duration ? `Duration: ${entry.duration}` : '';
    const statMeta = entry.statId && entry.statId !== NO_SKILL_STAT ? `Stat: ${entry.statId}` : '';
    const meta = [entry.meta, usesMeta, durMeta, statMeta].filter(Boolean).join(' • ');
    return {
        name: String(entry.name || entry.title || ''),
        category: String(entry.category || entry.type || fallbackCategory || ''),
        description: String(entry.description || entry.brief || ''),
        effect: String(entry.effect || ''),
        meta,
    };
}

export function createDefaultPc(name = 'Hero', classId = '', schema = null) {
    const sc = schema || getRuleset('dnd_lite');
    const attrs = {};
    for (const a of sc.attributes || []) {
        const id = typeof a === 'string' ? a : a.id;
        attrs[id] = typeof a === 'object' ? Number(a.default ?? 10) : 10;
    }
    const saves = {};
    for (const s of sc.saves || []) {
        const id = typeof s === 'string' ? s : s.id;
        saves[id] = 2;
    }

    const base = {
        name,
        species: '',
        age: '',
        sex: '',
        gender: '',
        orientation: '',
        appearance: '',
        personality: '',
        bio: '',
        voice: '',
        imageTags: '',
        portrait: '',
        libraryId: '',
        sections: {},
        customSections: [],
        classId,
        className: STARTER_CLASSES[classId]?.name || '',
        level: 1,
        xp: 0,
        xpToNext: 100,
        hp: 25,
        maxHp: 25,
        willpower: 20,
        maxWillpower: 20,
        customPools: {},
        hitDice: { die: 'd10', cur: 1, max: 1 },
        ac: 13,
        bab: 4,
        atkBonus: 4,
        damage: '1d8+3',
        attacksPerRound: 1,
        iterativeBonuses: [4],
        combat: {
            bab: 4,
            meleeAttacks: 1,
            meleeBonuses: [4],
            rangedAttacks: 1,
            rangedBonuses: [3],
            baseAc: 12,
            totalAc: 13,
        },
        gear: [],
        proficiencies: ['Simple Weapons', 'Light Armor'],
        spellDc: 13,
        saves,
        attributes: attrs,
        skills: (sc.skills || ['Athletics', 'Perception', 'Persuasion']).slice(0, 4).map(sk => ({
            name: sk,
            statId: '',
            bonus: 2,
            description: `Trained proficiency in ${sk} checks and related field tasks.`,
            effect: `Adds +2 base training bonus plus relevant attribute modifier to ${sk} rolls.`,
        })),
        traits: [{
            name: 'Determined',
            category: 'Trait',
            description: 'Steadfast willpower forged under pressure; refuses to yield easily.',
            effect: '+1 to saving throws against fear, intimidation, and despair.',
        }],
        abilities: [{
            id: 'second_wind',
            name: 'Second Wind',
            category: 'Active',
            uses: 1,
            maxUses: 1,
            description: 'Draw on a reserve of stamina in the heat of battle to steady your breathing.',
            effect: 'Bonus Action (1/encounter): Recover 1d8 + level HP.',
        }],
        cantrips: [{
            name: 'Spark',
            category: 'Cantrip',
            description: 'Snap a brief arc of elemental energy or light from your fingertips.',
            effect: 'At-will: Deal 1d6 elemental damage (range 30 ft) or ignite a small mundane flame.',
        }],
        features: [],
        passives: [],
        skillIds: [],
        spellSlots: {
            1: {
                cur: 3,
                max: 3,
                spells: [
                    { name: 'Frost Cone', category: 'L1 Spell', description: 'Unleash a biting fan of freezing sleet.', effect: '15 ft cone: 2d6 cold damage (Ref half) and -10 ft speed for 1 round.' },
                    { name: 'Mend Wounds', category: 'L1 Spell', description: 'Channel restorative energy to knit torn flesh.', effect: 'Touch: Restore 2d6 + 2 HP to self or an ally.' },
                ],
            },
            2: {
                cur: 2,
                max: 2,
                spells: [
                    { name: 'Lightning Bolt', category: 'L2 Spell', description: 'Hurl a crackling lance of high-voltage lightning.', effect: '30 ft line: 4d6 lightning damage (Ref half).' },
                ],
            },
        },
        statuses: [],
        classBonuses: { saves: {}, skills: {} },
        grantedMilestones: [],
        pendingLevelUp: false,
    };
    const cls = STARTER_CLASSES[classId];
    return cls ? applyClassProgression(base, cls, 1).character : base;
}

/**
 * Writes a finished combat unit back onto its sheet unit: HP, Willpower, statuses,
 * current spell-slot counts (the sheet keeps its own spell lists) and ability uses.
 */
function syncCombatResources(sheetUnit, u) {
    sheetUnit.hp = u.hp;
    sheetUnit.willpower = u.willpower;
    sheetUnit.statuses = [...(u.statuses || [])];
    for (const [lvl, pool] of Object.entries(u.spellSlots || {})) {
        const target = sheetUnit.spellSlots?.[lvl];
        if (target && pool && pool.cur != null) target.cur = Math.max(0, Math.min(Number(target.max ?? pool.max ?? pool.cur), Number(pool.cur)));
    }
    for (const [name, cur] of Object.entries(u.abilityUses || {})) {
        const ab = (sheetUnit.abilities || []).find(a => String(a?.name || '').toLowerCase() === String(name).toLowerCase());
        if (ab && ab.maxUses != null) ab.uses = Math.max(0, Math.min(Number(ab.maxUses), Number(cur)));
    }
}

/**
 * PR #35: Returns false when PC and all active Party members are <= 0 HP or incapacitated.
 */
export function hasFightingPlayer(rpgState) {
    if (!rpgState?.pc) return true;
    const units = [rpgState.pc, ...Object.values(rpgState.party || {})];
    return units.some(u => {
        if (!u || (Number(u.hp) || 0) <= 0) return false;
        const statuses = (u.statuses || []).map(s => typeof s === 'string' ? s : s.name);
        return !statuses.some(s => INCAPACITATING_STATUS_RE.test(String(s || '')));
    });
}

/**
 * Deterministically syncs active + permanent Capstone class skills (shelving inactive unmastered skills
 * without touching non-class abilities) and bounded save/skill bonuses onto PC's RPG Sheet.
 */
const loadoutKey = (s) => String(s?.id || s?.name || '').toLowerCase();

/**
 * Writes a class/race/form loadout onto one sheet unit (PC or party member):
 * class skills go to abilities, race traits to traits, active form skills to abilities.
 * Entries the loadout no longer grants (old race, ended form, shelved class) are removed;
 * hand-written traits and abilities (no source id) are always kept.
 */
export function applyLoadoutToUnit(unit, loadout, activeClassName = '') {
    if (!unit || !loadout) return unit;
    if (activeClassName) unit.className = activeClassName;
    unit.classBonuses = {
        saves: { ...(loadout.saveBonuses || {}) },
        skills: { ...(loadout.skillBonuses || {}) },
    };

    const shelvedIds = new Set((loadout.shelvedSkills || []).map(s => s.id));
    const racial = loadout.racialSkills || [];
    const forms = loadout.formSkills || [];
    const racialKeys = new Set(racial.map(loadoutKey));
    const formKeys = new Set(forms.map(loadoutKey));

    // Abilities: keep hand-written ones, drop shelved class skills and ended form skills.
    const abilities = (unit.abilities || []).filter(a => {
        if (a?.sourceFormId) return formKeys.has(loadoutKey(a));
        return !a?.sourceClassId || !shelvedIds.has(a.id);
    });
    const abilityKeys = new Set(abilities.map(loadoutKey));
    for (const s of [...(loadout.activeSkills || []), ...(loadout.capstoneSkills || []), ...forms]) {
        const k = loadoutKey(s);
        if (!k || abilityKeys.has(k)) continue;
        abilities.push({ ...s });
        abilityKeys.add(k);
    }
    unit.abilities = abilities;

    // Traits: keep hand-written ones, replace race traits with the current race's.
    const traits = (unit.traits || []).filter(t => !(t && typeof t === 'object' && t.sourceRaceId && !racialKeys.has(loadoutKey(t))));
    const traitKeys = new Set(traits.map(t => (typeof t === 'string' ? t.toLowerCase() : loadoutKey(t))));
    const traitNames = new Set(traits.map(t => String(typeof t === 'string' ? t : t?.name || '').toLowerCase()));
    for (const s of racial) {
        const k = loadoutKey(s);
        if (!k || traitKeys.has(k) || traitNames.has(String(s.name || '').toLowerCase())) continue;
        traits.push({ ...s, category: s.category || 'Racial' });
        traitKeys.add(k);
        traitNames.add(String(s.name || '').toLowerCase());
    }
    unit.traits = traits;
    return unit;
}

export function syncClassLoadoutToSheet(prevState, loadout, activeClassName = '') {
    const state = deepClone(prevState);
    if (!state?.pc || !loadout) return state;
    applyLoadoutToUnit(state.pc, loadout, activeClassName);
    return state;
}

/**
 * Initializes missing attributes/saves/pools when switching to a custom RpgSystemSchema without wiping existing values.
 */
export function applySchemaToSheet(prevState, schema) {
    const state = deepClone(prevState);
    if (!state?.pc || !schema) return state;
    state.rulesetId = schema.id;
    const applyToUnit = (u) => {
        u.attributes = u.attributes || {};
        for (const a of schema.attributes || []) {
            const id = typeof a === 'string' ? a : a.id;
            if (u.attributes[id] === undefined) u.attributes[id] = typeof a === 'object' ? Number(a.default ?? 10) : 10;
        }
        u.saves = u.saves || {};
        for (const s of schema.saves || []) {
            const id = typeof s === 'string' ? s : s.id;
            if (u.saves[id] === undefined) u.saves[id] = 2;
        }
    };
    applyToUnit(state.pc);
    for (const m of Object.values(state.party || {})) applyToUnit(m);
    state.progressionRules = buildProgressionRules(schema);
    if (isProgressionActive(state.progressionRules)) {
        ensureUnitProgression(state.pc, state.progressionRules);
        for (const m of Object.values(state.party || {})) ensureUnitProgression(m, state.progressionRules);
    }
    applyAdvancementSchema(state, schema);
    return state;
}

/**
 * Progression rules for a sheet: the snapshot taken by the last `applySchema` (deterministic on replay),
 * falling back to the live schema from the apply context.
 */
export function resolveProgressionRules(state, ctx = {}) {
    if (state?.progressionRules) return state.progressionRules;
    const schema = ctx.schema || (ctx.config ? getRuleset(ctx.config?.rpg?.rulesetId || state?.rulesetId, ctx.config?.rpg?.customSchemas) : null);
    return schema ? buildProgressionRules(schema) : null;
}

/**
 * True when the sheet's stored progression rules no longer match the live schema (allocation turned
 * on in another chat, pools edited, or the system switched from a dropdown). The host then records a
 * fresh `applySchema` so the change is journaled from that point on instead of rewriting past grants.
 */
export function progressionSnapshotOutdated(state, schema) {
    if (!state?.pc || !schema) return false;
    const live = buildProgressionRules(schema);
    const snap = state.progressionRules || null;
    if (!isProgressionActive(live) && !isProgressionActive(snap)) return false;
    return JSON.stringify(live) !== JSON.stringify(snap);
}

/**
 * Applies an AI-sent skill list without losing player purchases: a skill with bought ranks keeps its
 * bonus (the AI may still update its text), and is kept even if the AI's list leaves it out.
 */
export function protectBoughtSkillRanks(unit, incoming) {
    const next = Array.isArray(incoming) ? deepClone(incoming) : [];
    const nameOf = (s) => String(typeof s === 'string' ? s : s?.name || '');
    for (const old of unit?.skills || []) {
        const key = nameOf(old).toLowerCase();
        // Ranks bought with points or grown by use both belong to the player.
        if (!key || !(totalSkillRanks(unit, key) > 0)) continue;
        const idx = next.findIndex(s => nameOf(s).toLowerCase() === key);
        if (idx < 0) {
            next.push(deepClone(old));
        } else {
            const merged = typeof next[idx] === 'string' ? { name: next[idx], statId: '' } : next[idx];
            merged.bonus = typeof old === 'object' ? Number(old.bonus) || 0 : 0;
            if (!merged.statId && old?.statId) merged.statId = old.statId;
            next[idx] = merged;
        }
    }
    return next;
}

/** A companion's attributes and skills for the prompt, only what the sheet really holds. */
function unitStatParts(unit, schema, flags) {
    const derived = computeDerivedSheetStats(unit, schema, {}, unit.classBonuses || {});
    const signed = (n) => `${n >= 0 ? '+' : ''}${n}`;
    const attrs = flags.attributes
        ? Object.keys(derived.scores).filter(id => unit.attributes?.[id] !== undefined)
            .map(id => `${id} ${derived.scores[id]}${schema.modifierMode !== 'none' ? ` (${signed(derived.modifiers[id])})` : ''}`)
        : [];
    const skills = flags.skills ? derived.skills.map(s => `${s.name} ${signed(s.total)}`) : [];
    return `${attrs.length ? ` | Attr: ${attrs.join(', ')}` : ''}${skills.length ? ` | Skills: ${skills.join(', ')}` : ''}`;
}

/** Units holding progress (unspent points or bought upgrades) that a system switch would clear. */
export function unitsWithProgress(state, rules) {
    if (!isProgressionActive(rules)) return [];
    return sheetUnits(state || {})
        .filter(([, u]) => u.progression?.systemId === rules.systemId
            && ((u.progression.ledger || []).length || Object.values(u.progression.pools || {}).some(p => Number(p?.unspent) > 0)))
        .map(([key, u]) => ({ key, name: u.name || key, unspent: unspentSummary(u, rules), upgrades: (u.progression.ledger || []).length }));
}

function sheetUnits(state) {
    return [['pc', state.pc], ...Object.entries(state.party || {})].filter(([, u]) => u);
}

function sheetUnit(state, key) {
    if (!key || key === 'pc') return state.pc;
    return state.party?.[key] || null;
}

function asList(v) {
    if (Array.isArray(v)) return v;
    return v && typeof v === 'object' ? [v] : [];
}

/**
 * Point-allocation deltas (grant / award / spend / respec / retroactive grant).
 * `awardPoints` is the AI channel and only works when the system allows AI bonus awards;
 * spending, respec and manual grants are player/GM actions (user edits).
 */
function applyProgressionDeltas(state, delta, rules, ctx, applied, notes) {
    const fromPlayer = !ctx?.source || ctx.source === 'user';
    const nameOf = (key, u) => (key === 'pc' ? (u.name || 'PC') : (u.name || key));

    for (const r of asList(delta.restoreProgression)) {
        if (!fromPlayer) continue;
        const key = r.unit || 'pc';
        const u = sheetUnit(state, key);
        if (!u || !r.progression || r.progression.systemId !== rules.systemId) continue;
        u.progression = deepClone(r.progression);
        ensureUnitProgression(u, rules);
        applied.push(`${nameOf(key, u)}: restored saved point allocation`);
    }

    for (const g of asList(delta.grantRetroactive)) {
        if (!fromPlayer) continue;
        const key = g.unit || 'pc';
        const u = sheetUnit(state, key);
        if (!u) continue;
        if (g.reset) delete u.progression;
        const res = grantRetroactivePoints(u, rules);
        if (res.length) applied.push(`${nameOf(key, u)}: ${res.join(', ')}`);
    }

    const grants = [
        ...asList(delta.grantPoints).map(g => ({ ...g, ai: false })),
        ...asList(delta.awardPoints).map(g => ({ ...g, ai: true })),
    ];
    for (const g of grants) {
        if (g.ai ? !(rules.aiBonusAwards || fromPlayer) : !fromPlayer) {
            if (g.ai) notes.push('AI point award ignored (AI bonus awards are off for this system).');
            continue;
        }
        const amount = Math.floor(Number(g.amount) || 0);
        if (g.ai && amount <= 0) continue;
        const key = g.unit || 'pc';
        const u = sheetUnit(state, key);
        if (!u) continue;
        const poolId = g.pool || rules.pools[0]?.id;
        const res = grantPoints(u, rules, poolId, amount);
        if (res.ok) {
            applied.push(`${nameOf(key, u)}: ${res.amount > 0 ? '+' : ''}${res.amount} ${res.pool.label}${g.reason ? ` (${String(g.reason).slice(0, 80)})` : ''}`);
        } else if (res.error) {
            notes.push(res.error);
        }
    }

    for (const sp of asList(delta.spendPoints)) {
        if (!fromPlayer) { notes.push('Only the player can spend points.'); continue; }
        const key = sp.unit || 'pc';
        const u = sheetUnit(state, key);
        if (!u) continue;
        const res = spendPoints(u, rules, sp.pool, sp.changes || {});
        if (res.ok) applied.push(`${nameOf(key, u)}: ${res.summary}`);
        else notes.push(...res.errors);
    }

    for (const r of asList(delta.respec)) {
        if (!fromPlayer) continue;
        const key = r.unit || 'pc';
        const u = sheetUnit(state, key);
        if (!u) continue;
        const res = respecUnit(u, rules);
        if (res.ok) applied.push(`${nameOf(key, u)}: respec refunded ${res.refunded} point(s)`);
        else notes.push(res.error);
    }
}

/**
 * Decrements timed out-of-combat statuses on PC and Party by `elapsedHours` and removes expired ones.
 */
export function decayTimedStatuses(prevState, elapsedHours = 0) {
    const state = deepClone(prevState || rpgSheetModule.empty());
    const hrs = Math.max(0, Number(elapsedHours) || 0);
    const expired = [];
    if (hrs <= 0) return { state, expired };

    const decayUnit = (unit, unitId) => {
        if (!unit || !Array.isArray(unit.statuses)) return;
        const kept = [];
        for (const s of unit.statuses) {
            if (s && typeof s === 'object' && (s.remainingHours != null || s.durationHours != null)) {
                const cur = Number(s.remainingHours ?? s.durationHours);
                const next = Number((cur - hrs).toFixed(2));
                if (next <= 0) {
                    expired.push({ unitId, name: String(s.name || 'Status') });
                } else {
                    kept.push({ ...s, remainingHours: next });
                }
            } else {
                kept.push(s);
            }
        }
        unit.statuses = kept;
    };

    decayUnit(state.pc, 'pc');
    for (const [key, member] of Object.entries(state.party || {})) {
        decayUnit(member, key);
    }

    return { state, expired };
}

/**
 * Continuous quest frustration curve in [-1.0 .. +inf).
 * Negative when ahead of deadline, 0 at deadline, positive and unbounded when overdue.
 */
export function computeQuestFrustration(quest, currentWorldTime) {
    if (!quest || !quest.deadline || !currentWorldTime) return 0;
    const overdue = diffTimeHours(quest.deadline, currentWorldTime);
    if (overdue === null) return 0;
    if (overdue < 0) {
        const windowHrs = Math.max(1, Number(quest.graceHours || 24));
        return Math.max(-1.0, Number((overdue / windowHrs).toFixed(4)));
    }
    const escalationHrs = Math.max(1, Number(quest.escalationHours || 12));
    return Number((overdue / escalationHrs).toFixed(4));
}

/**
 * Dispatches a benched party member on an off-screen mission.
 */
export function dispatchBenchMission(prevState, benchKey, {
    title = 'Scouting Mission',
    durationHours = 4,
    difficulty = 12,
    startedAt = '',
} = {}) {
    const state = deepClone(prevState || rpgSheetModule.empty());
    const member = state.benchedParty?.[benchKey];
    if (!member) return { state, ok: false, mission: null };
    const dur = Math.max(1, Number(durationHours) || 4);
    const mission = {
        id: `bm_${benchKey}_${Date.now()}`,
        title: String(title || 'Scouting Mission'),
        durationHours: dur,
        remainingHours: dur,
        difficulty: Math.max(5, Number(difficulty) || 12),
        startedAt: String(startedAt || ''),
        status: 'in_progress',
    };
    member.mission = mission;
    return { state, ok: true, mission };
}

/**
 * Resolves completed bench missions at `currentWorldTime` (clock string or elapsed hours number).
 */
export function resolveBenchMissions(prevState, currentWorldTime = null, rng = null, { award = null } = {}) {
    const state = deepClone(prevState || rpgSheetModule.empty());
    const completed = [];
    const prng = rng || createSeededRng(`bench_${String(currentWorldTime || 'now')}`);

    for (const [benchKey, member] of Object.entries(state.benchedParty || {})) {
        const m = member?.mission;
        if (!m || m.status !== 'in_progress') continue;

        let ready = false;
        if (typeof currentWorldTime === 'number') {
            m.remainingHours = Math.max(0, (m.remainingHours ?? m.durationHours) - currentWorldTime);
            ready = m.remainingHours <= 0;
        } else if (currentWorldTime && m.startedAt) {
            const elapsed = diffTimeHours(m.startedAt, currentWorldTime);
            if (elapsed !== null && elapsed >= m.durationHours) ready = true;
        } else {
            ready = true;
        }

        if (!ready) continue;

        const d20 = typeof prng.nextInt === 'function' ? prng.nextInt(1, 20) : Math.floor(prng() * 20) + 1;
        const bonus = Number(member.level || 1) + 2;
        const roll = d20 + bonus;
        const success = roll >= m.difficulty;
        const rewardXp = success ? Math.round(m.difficulty * 5) : Math.round(m.difficulty * 2);

        m.status = success ? 'completed' : 'failed';
        m.remainingHours = 0;
        m.result = { success, roll, difficulty: m.difficulty, rewardXp };
        if (typeof award === 'function') award(rewardXp, state);
        else state.pc.xp = (state.pc.xp || 0) + rewardXp;
        completed.push({
            benchKey,
            memberName: member.name,
            title: m.title,
            success,
            roll,
            difficulty: m.difficulty,
            rewardXp,
        });
    }

    return { state, completed };
}

export const rpgSheetModule = {
    id: 'rpgSheet',
    label: 'RPG Sheet, Party & Quests',

    empty() {
        return {
            rulesetId: 'dnd_lite',
            pc: createDefaultPc(),
            party: {},
            benchedParty: {},
            quests: [],
        };
    },

    checkQuestDeadlines(prevState, currentWorldTime) {
        const state = deepClone(prevState || this.empty());
        const expired = [];
        if (!currentWorldTime) return { state, expired };
        for (const q of state.quests || []) {
            if (q.status !== 'active' || !q.deadline) continue;
            const hrs = diffTimeHours(q.deadline, currentWorldTime);
            if (hrs !== null && hrs > 0) {
                q.status = 'failed';
                q.frustration = (q.frustration || 0) + 1;
                q.giverMood = 'Frustrated';
                expired.push(q.title);
            }
        }
        return { state, expired };
    },

    apply(prevState, delta, ctx = {}) {
        let state = deepClone(prevState || this.empty());
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        if (delta.applySchema) {
            state = applySchemaToSheet(state, delta.applySchema);
            applied.push(`Applied schema ${delta.applySchema.name}`);
        }

        // Point allocation: make sure every unit has a progression block *before* any level change
        // in this delta, so the levels crossed below are granted exactly once.
        const progRules = resolveProgressionRules(state, ctx);
        const progActive = isProgressionActive(progRules);
        const adv = resolveAdvancementRules(state, ctx);
        const advOpts = { ctx, statRules: progRules, progRules, applied, notes };
        if (progActive) {
            for (const [, u] of sheetUnits(state)) ensureUnitProgression(u, progRules);
        }
        const finishProgression = () => {
            if (!progActive) return;
            for (const [key, u] of sheetUnits(state)) {
                ensureUnitProgression(u, progRules);
                const res = grantLevelPoints(u, progRules);
                if (res.length) {
                    applied.push(`${key === 'pc' ? (u.name || 'PC') : (u.name || key)}: ${res.join(', ')}`);
                    notes.push('Unspent points available.');
                }
            }
            applyProgressionDeltas(state, delta, progRules, ctx, applied, notes);
        };
        const finishAdvancement = () => {
            syncEffectiveLevels(state, adv, progRules);
        };

        if (delta.syncClassLoadout) {
            state = syncClassLoadoutToSheet(state, delta.syncClassLoadout.loadout, delta.syncClassLoadout.activeClassName);
            applied.push(`Synced class loadout (${delta.syncClassLoadout.activeClassName || 'Class'})`);
        }

        if (Array.isArray(delta.syncPartyLoadouts)) {
            for (const entry of delta.syncPartyLoadouts) {
                const member = state.party?.[entry?.key];
                if (!member || !entry.loadout) continue;
                applyLoadoutToUnit(member, entry.loadout, entry.activeClassName || '');
                applied.push(`Synced ${member.name} loadout`);
            }
        }

        // With point allocation on, base stats belong to the player: AI turns can't overwrite them,
        // and an AI-sent skill list can't wipe ranks the player bought. (A story modifier layer for
        // curses/transformations can be added on top later without touching base stats.)
        const guardBaseStats = progActive && Boolean(ctx?.source) && ctx.source !== 'user';
        const guardSkills = guardBaseStats || (skillGrowthByUse(adv) && Boolean(ctx?.source) && ctx.source !== 'user');
        // Card profile: blocks switched to "AI can't update" are ignored on Clerk / AI turns.
        const fromAi = Boolean(ctx?.source) && ctx.source !== 'user';
        const cardSchema = ctx.schema || (ctx.config ? getRuleset(ctx.config?.rpg?.rulesetId || state.rulesetId, ctx.config?.rpg?.customSchemas) : null);
        const cardProfileOf = (u) => (cardSchema ? resolveCardProfile(cardSchema, u) : null);
        const aiBlocked = (u) => (fromAi ? aiBlockedFields(cardProfileOf(u)) : new Set());
        const pcCardProfile = fromAi ? cardProfileOf(state.pc) : null;
        const pcAiBlocked = fromAi ? aiBlockedFields(pcCardProfile) : new Set();
        if (delta.pc && typeof delta.pc === 'object') {
            if (guardBaseStats && delta.pc.attributes !== undefined) {
                notes.push('Ignored AI change to base attributes (point allocation is on).');
            }
            for (const f of [
                'name', 'species', 'age', 'sex', 'gender', 'orientation', 'appearance', 'personality', 'bio', 'voice', 'imageTags', 'portrait', 'libraryId',
                'sections', 'customSections',
                'classId', 'className', 'level', 'hp', 'maxHp', 'willpower', 'maxWillpower',
                'ac', 'bab', 'atkBonus', 'damage', 'attacksPerRound', 'spellDc',
                'hitDice', 'combat', 'gear', 'proficiencies', 'attributes', 'saves', 'skills',
                'traits', 'abilities', 'cantrips', 'spellSlots', 'statuses', 'customPools',
            ]) {
                if (delta.pc[f] !== undefined) {
                    if (guardBaseStats && f === 'attributes') continue;
                    if (pcAiBlocked.has(f)) continue;
                    if (guardSkills && f === 'skills') {
                        state.pc.skills = protectBoughtSkillRanks(state.pc, delta.pc.skills);
                        applied.push('PC.skills');
                        continue;
                    }
                    if (f === 'sections' && fromAi && pcCardProfile && !pcCardProfile.legacy) {
                        // Profile-driven Clerk updates send only the changed section keys.
                        state.pc.sections = normalizeCardSectionsData({ sections: { ...(state.pc.sections || {}), ...normalizeCardSectionsData({ sections: delta.pc.sections }).sections } }).sections;
                        applied.push('PC.sections');
                        continue;
                    }
                    if (fromAi && f === 'skills') {
                        state.pc.skills = keepSkillStats(state.pc.skills, deepClone(delta.pc.skills));
                        applied.push('PC.skills');
                        continue;
                    }
                    state.pc[f] = f === 'sections' || f === 'customSections'
                        ? normalizeCardSectionsData({ [f]: delta.pc[f] })[f]
                        : deepClone(delta.pc[f]);
                    applied.push(`PC.${f}`);
                }
            }
            if (delta.pc.cardOverrides !== undefined && !fromAi) {
                const ov = normalizeCardOverrides(delta.pc.cardOverrides);
                if (ov) state.pc.cardOverrides = ov;
                else delete state.pc.cardOverrides;
                applied.push('PC.cardOverrides');
            }
        }

        // Custom resource pools (cur/max), e.g. { unit: 'pc', pool: 'stress', delta: 1 }.
        for (const pd of Array.isArray(delta.poolDeltas) ? delta.poolDeltas : []) {
            const key = pd?.unit || 'pc';
            const u = sheetUnit(state, key);
            if (!u) continue;
            const prof = cardProfileOf(u);
            if (fromAi && prof && !prof.legacy && !isBlockOn(prof, 'resources', 'aiUpdate')) {
                notes.push('Ignored AI resource change (resources are not AI-updatable).');
                continue;
            }
            const res = applyPoolChange(u, prof || resolveCardProfile(null, u), pd);
            if (res.ok) applied.push(`${key === 'pc' ? (u.name || 'PC') : (u.name || key)}: ${res.pool} ${res.from}→${res.to}/${res.max}`);
            else notes.push(res.error);
        }

        // Automatic narrative card (RPG Sheet module off) updates.
        if (delta.playerCard && typeof delta.playerCard === 'object') {
            applyPlayerCardDelta(state, delta.playerCard, ctx, applied, notes);
        }

        // XP / levels / skill growth follow the system's advancement profile (advancement.js).
        // Card profile: blocks switched to "AI can't update" are skipped on Clerk / AI turns.
        const aiSkips = (blockId) => Boolean(pcCardProfile && !pcCardProfile.legacy && !isBlockOn(pcCardProfile, blockId, 'aiUpdate'));
        if (aiSkips('levelXp') && (delta.awardXp !== undefined || delta.proposeLevelUp)) notes.push('Ignored AI XP award (Level & XP is not AI-updatable).');
        if (aiSkips('skills') && delta.skillProgress) notes.push('Ignored AI skill progress (Skills are not AI-updatable).');
        if (delta.awardXp !== undefined && delta.awardXp !== null && !aiSkips('levelXp')) applyXpAwards(state, adv, delta.awardXp, advOpts);
        if (delta.proposeLevelUp && !aiSkips('levelXp')) applyProposedLevelUps(state, adv, delta.proposeLevelUp, advOpts);
        if (delta.levelUp) applyLevelUpDelta(state, adv, delta.levelUp, advOpts);
        if (delta.skillProgress && !aiSkips('skills')) applySkillProgress(state, adv, delta.skillProgress, advOpts);
        if (delta.improveSkill) applyImproveSkill(state, adv, delta.improveSkill, advOpts);

        if (Array.isArray(delta.partyAdd)) {
            for (const m of delta.partyAdd) {
                const key = slug(m.id || m.name);
                state.party[key] = {
                    id: key,
                    name: String(m.name || 'Ally'),
                    species: String(m.species || ''),
                    age: String(m.age || ''),
                    sex: String(m.sex || ''),
                    gender: String(m.gender || ''),
                    orientation: String(m.orientation || ''),
                    appearance: String(m.appearance || ''),
                    personality: String(m.personality || ''),
                    bio: String(m.bio || ''),
                    voice: String(m.voice || ''),
                    imageTags: String(m.imageTags || ''),
                    portrait: String(m.portrait || ''),
                    libraryId: String(m.libraryId || ''),
                    ...normalizeCardSectionsData(m),
                    className: String(m.className || 'Companion'),
                    level: Number(m.level || 1),
                    hp: Number(m.hp ?? m.maxHp ?? 20),
                    maxHp: Number(m.maxHp ?? m.hp ?? 20),
                    willpower: Number(m.willpower ?? 15),
                    maxWillpower: Number(m.maxWillpower ?? 15),
                    ac: Number(m.ac ?? 12),
                    atkBonus: Number(m.atkBonus ?? 3),
                    damage: String(m.damage || '1d6+2'),
                    attributes: deepClone(m.attributes || {}),
                    saves: deepClone(m.saves || {}),
                    skills: deepClone(m.skills || []),
                    traits: deepClone(m.traits || []),
                    abilities: deepClone(m.abilities || []),
                    cantrips: deepClone(m.cantrips || []),
                    spellSlots: deepClone(m.spellSlots || {}),
                    statuses: Array.isArray(m.statuses) ? deepClone(m.statuses) : [],
                    ...(m.customPools && typeof m.customPools === 'object' ? { customPools: deepClone(m.customPools) } : {}),
                    ...(normalizeCardOverrides(m.cardOverrides) && !fromAi ? { cardOverrides: normalizeCardOverrides(m.cardOverrides) } : {}),
                };
                initPartyMemberXp(state.party[key], adv);
                applied.push(`+Party ${m.name}`);
            }
        }

        if (delta.partyUpdate && delta.partyUpdate.key && state.party[delta.partyUpdate.key]) {
            const target = state.party[delta.partyUpdate.key];
            const memberAiBlocked = aiBlocked(target);
            for (const [k, v] of Object.entries(delta.partyUpdate.patch || {})) {
                if (v === undefined) continue;
                if (memberAiBlocked.has(k) || (fromAi && k === 'cardOverrides')) continue;
                if (guardBaseStats && k === 'progression') continue;
                if (guardBaseStats && k === 'attributes') {
                    notes.push(`Ignored AI change to ${target.name}'s base attributes (point allocation is on).`);
                    continue;
                }
                if (guardSkills && k === 'skills') {
                    target.skills = protectBoughtSkillRanks(target, v);
                    continue;
                }
                target[k] = fromAi && k === 'skills' ? keepSkillStats(target.skills, deepClone(v)) : deepClone(v);
            }
            applied.push(`Updated Party ${target.name}`);
        }

        if (delta.benchKey && state.party[delta.benchKey]) {
            const member = state.party[delta.benchKey];
            member.benchReason = String(delta.benchReason || 'Separated');
            state.benchedParty[delta.benchKey] = member;
            delete state.party[delta.benchKey];
            applied.push(`Benched ${member.name}`);
        }
        if (delta.unbenchKey && state.benchedParty[delta.unbenchKey]) {
            const member = state.benchedParty[delta.unbenchKey];
            delete member.benchReason;
            state.party[delta.unbenchKey] = member;
            delete state.benchedParty[delta.unbenchKey];
            applied.push(`Unbenched ${member.name}`);
        }

        if (delta.combatWriteback && Array.isArray(delta.combatWriteback.unitsFinal)) {
            for (const u of delta.combatWriteback.unitsFinal) {
                if (u.id === 'pc' || u.name === state.pc.name) {
                    syncCombatResources(state.pc, u);
                    applied.push(`Combat sync PC (${u.hp}/${u.maxHp} HP)`);
                } else if (state.party[u.id]) {
                    syncCombatResources(state.party[u.id], u);
                    applied.push(`Combat sync ${u.name}`);
                }
            }
            // skipAdvancement: the fight ran with the RPG Sheet off, so it earns no XP or skill growth.
            if (!delta.combatWriteback.skipAdvancement) {
                applyCombatXp(state, adv, delta.combatWriteback, advOpts);
                applyCombatSkillGrowth(state, adv, delta.combatWriteback, advOpts);
            }
        }

        if (aiSkips('quests') && (delta.questsAdd || delta.questsUpdate)) notes.push('Ignored AI quest changes (Quests are not AI-updatable).');
        if (Array.isArray(delta.questsAdd) && !aiSkips('quests')) {
            for (const q of delta.questsAdd) {
                if (!q?.title) continue;
                const id = q.id || `q_${Date.now()}_${state.quests.length}`;
                if (state.quests.some(x => x.title.toLowerCase() === q.title.toLowerCase())) continue;
                state.quests.push({
                    id,
                    title: String(q.title),
                    giver: String(q.giver || ''),
                    status: 'active',
                    deadline: String(q.deadline || ''),
                    reward: String(q.reward || ''),
                    objectives: Array.isArray(q.objectives) ? q.objectives.map(String) : [],
                    frustration: 0,
                    giverMood: 'Neutral',
                    ...(q.xpReward !== undefined && q.xpReward !== null && q.xpReward !== '' ? { xpReward: deepClone(q.xpReward) } : {}),
                });
                applied.push(`+Quest ${q.title}`);
            }
        }
        if (Array.isArray(delta.questsUpdate) && !aiSkips('quests')) {
            for (const u of delta.questsUpdate) {
                const q = state.quests.find(x => x.id === u.id || x.title.toLowerCase() === String(u.title || '').toLowerCase());
                if (!q) continue;
                const wasCompleted = q.status === 'completed';
                if (u.status) q.status = u.status;
                if (Array.isArray(u.objectives)) q.objectives = u.objectives.map(String);
                if (q.status === 'completed' && !wasCompleted) applyQuestXp(state, adv, q, advOpts);
                applied.push(`Quest ${q.title}: ${q.status}`);
            }
        }

        if (typeof delta.decayStatusesHours === 'number' && delta.decayStatusesHours > 0) {
            const res = decayTimedStatuses(state, delta.decayStatusesHours);
            state = res.state;
            if (res.expired.length) {
                applied.push(`Expired statuses: ${res.expired.map(e => e.name).join(', ')}`);
            }
        }

        if (delta.dispatchBenchMission && delta.dispatchBenchMission.benchKey) {
            const { benchKey, ...opts } = delta.dispatchBenchMission;
            const res = dispatchBenchMission(state, benchKey, opts);
            if (res.ok) {
                state = res.state;
                applied.push(`Dispatched ${benchKey}: ${res.mission.title}`);
            }
        }

        if (delta.resolveBenchMissions !== undefined) {
            const arg = delta.resolveBenchMissions;
            const timeVal = typeof arg === 'object' && arg !== null ? arg.currentWorldTime : arg;
            const rngVal = typeof arg === 'object' && arg !== null ? arg.rng : null;
            const res = resolveBenchMissions(state, timeVal, rngVal, { award: benchXpAward(adv, advOpts) });
            state = res.state;
            if (res.completed.length) {
                applied.push(`Resolved bench missions: ${res.completed.map(c => `${c.memberName} (${c.success ? 'Success' : 'Fail'})`).join(', ')}`);
            }
        }

        if (delta.checkDeadlinesAt) {
            const res = this.checkQuestDeadlines(state, delta.checkDeadlinesAt);
            if (res.expired.length) {
                applied.push(`Expired quests: ${res.expired.join(', ')}`);
                state = res.state;
            }
        }

        finishAdvancement();
        finishProgression();
        if (progActive) finishAdvancement();
        return { state, applied, notes };
    },

    projectForPrompt(state, ctx = {}) {
        if (!state?.pc) return null;
        const pc = state.pc;
        const schema = ctx.schema || getRuleset(ctx.config?.rpg?.rulesetId || state.rulesetId, ctx.config?.rpg?.customSchemas);
        // Card profile (legacy schemas: the full profile derived from schema.sections).
        const profile = resolveCardProfile(schema, pc);
        const sec = blockFlags(profile, 'inject');
        const derived = computeDerivedSheetStats(pc, schema, ctx.equipBonuses || {}, pc.classBonuses || {});

        const lines = [];
        const speciesTag = pc.species ? `${pc.species} ` : '';
        const progRules = resolveProgressionRules(state, { ...ctx, schema: state.progressionRules ? null : schema });
        const pcUnspent = unspentSummary(pc, progRules);
        const adv = resolveAdvancementRules(state, { ...ctx, schema });
        const head = sheetHeaderParts(pc, profile, sec, { defense: `${schema.defenseLabel || 'AC'} ${derived.totalAc}`, levelText: levelTag(pc, adv) });
        lines.push(`${pc.name}${head.paren ? ` (${head.paren})` : ''}${head.stats ? `: ${head.stats}` : ''}${sec.levelXp && pc.pendingLevelUp ? ' [LEVEL UP READY]' : ''}${sec.levelXp ? promptAdvancementExtra(pc, adv, progRules) : ''}${pcUnspent ? ` | Unspent: ${pcUnspent}` : ''}`);
        const pcPools = sec.resources ? formatPoolsLine(pc, profile) : '';
        if (pcPools) lines.push(`Resources: ${pcPools}`);
        const idParts = sec.identity ? [
            pc.gender ? `Gender: ${String(pc.gender).slice(0, 40)}` : '',
            pc.appearance ? `Appearance: ${String(pc.appearance).slice(0, 180)}` : '',
            pc.personality ? `Personality: ${String(pc.personality).slice(0, 140)}` : '',
            pc.bio ? `Bio: ${String(pc.bio).slice(0, 220)}` : '',
        ].filter(Boolean) : [];
        if (idParts.length) lines.push(`Identity: ${idParts.join(' | ')}`);
        // Card sections (Goals, Likes, Flaws, custom ...) — the player is always in the scene.
        if (sec.sections) lines.push(...sectionPromptLines(pc, resolveSectionLayout(ctx.config, pc), { present: true, maxChars: 240 }));

        const attrStr = !sec.attributes ? '' : (schema.attributes || []).map(a => {
            const id = typeof a === 'string' ? a : a.id;
            const mod = derived.modifiers[id] ?? 0;
            return `${id} ${derived.scores[id]}${schema.modifierMode !== 'none' ? ` (${mod >= 0 ? '+' : ''}${mod})` : ''}`;
        }).join(', ');
        if (attrStr) lines.push(`Attr: ${attrStr}`);

        if (sec.saves && Object.keys(derived.saves).length) {
            lines.push(`Saves: ${Object.entries(derived.saves).map(([k, v]) => `${k} ${v >= 0 ? '+' : ''}${v}`).join(' | ')}`);
        }
        if (sec.skills && derived.skills.length) {
            lines.push(`Skills: ${derived.skills.map(s => `${s.name} ${s.total >= 0 ? '+' : ''}${s.total}`).join(', ')}`);
        }
        if (sec.traits && pc.traits?.length) {
            lines.push(`Traits: ${pc.traits.map(t => typeof t === 'string' ? t : `${t.name}${t.effect ? ` (${t.effect})` : ''}`).join(', ')}`);
        }
        if (sec.abilities && pc.abilities?.length) {
            lines.push(`Abilities: ${pc.abilities.map(a => `${a.category ? `${a.category}: ` : ''}${a.name}`).join('; ')}`);
        }
        if (sec.spells) {
            const nameOf = (x) => typeof x === 'string' ? x : (x?.name || '');
            const slots = Object.entries(pc.spellSlots || {})
                .map(([lvl, p]) => `L${lvl} (${p.cur}/${p.max})${p.spells?.length ? `: ${p.spells.map(nameOf).filter(Boolean).join(', ')}` : ''}`)
                .join(' | ');
            if (pc.cantrips?.length || slots) {
                lines.push(`Spells: ${pc.cantrips?.length ? `Cantrips: ${pc.cantrips.map(nameOf).filter(Boolean).join(', ')} | ` : ''}${slots}`);
            }
        }
        const lastGrowth = isProgressionActive(progRules) && pc.progression?.systemId === progRules.systemId
            ? pc.progression.ledger?.[pc.progression.ledger.length - 1]
            : null;
        if (lastGrowth) {
            lines.push(`Last growth (Lv.${lastGrowth.level}, chosen by player): ${describeLedgerEntry(lastGrowth, getPool(progRules, lastGrowth.pool))}`);
        }
        if (sec.hitDice && pc.hitDice) {
            lines.push(`HD: ${pc.hitDice.die} (${pc.hitDice.cur}/${pc.hitDice.max})`);
        }
        if (sec.statuses && pc.statuses?.length) {
            lines.push(`Status: ${pc.statuses.map(s => typeof s === 'string' ? s : `${s.name}${s.duration ? ` (${s.duration})` : ''}`).join(', ')}`);
        }

        const partyLines = Object.values(state.party || {}).map(m => {
            const un = unspentSummary(m, progRules);
            const mLvl = adv.classic ? '' : levelTag(m, adv);
            const mAdv = adv.classic ? '' : `${m.pendingLevelUp ? ' [LEVEL UP READY]' : ''}${promptAdvancementExtra(m, adv, progRules)}`;
            const mp = resolveCardProfile(schema, m);
            const mf = blockFlags(mp, 'inject');
            const mh = sheetHeaderParts(m, mp, { ...mf, levelXp: false }, { defense: `AC ${m.ac}` });
            const showLvl = Boolean(mf.levelXp && mLvl);
            const mParen = mf.identity || mf.classInfo || showLvl ? ` (${showLvl ? `${mLvl} ` : ''}${mf.identity && m.species ? `${m.species} ` : ''}${mf.classInfo ? m.className : ''})` : '';
            const mPools = mf.resources ? formatPoolsLine(m, mp) : '';
            const mStats = unitStatParts(m, schema, mf);
            return `- Ally ${m.name}${mParen}${mh.stats ? `: ${mh.stats}` : ''}${mf.levelXp ? mAdv : ''}${mPools ? ` | ${mPools}` : ''}${un ? ` | Unspent: ${un}` : ''}${mStats}`;
        });
        if (partyLines.length) lines.push('Party:', ...partyLines);

        const activeQuests = sec.quests ? (state.quests || []).filter(q => q.status === 'active') : [];
        if (activeQuests.length) {
            lines.push('Active Quests:', ...activeQuests.map(q => `- [${q.title}]${q.deadline ? ` (Due: ${q.deadline})` : ''}`));
        }

        return {
            fullText: `<RPG_Sheet>\n${lines.join('\n')}\n</RPG_Sheet>`,
            compactText: `<RPG_Sheet>${lines[0]}\n${attrStr}</RPG_Sheet>`,
        };
    },
};
