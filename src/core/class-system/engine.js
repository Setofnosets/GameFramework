/**
 * Pure Dynamic Class System Engine (ported from Combat-Multihog PRs #30-#35).
 * - Mastery 0-100 across 5 tiers + optional Capstone Gate (99/100)
 * - Dual-track mastery ticks (narrative, combat tier + skill uses, level-up)
 * - Permanent Mastered Capstones + Shelved Inactive Skills + Bounded Accuracy (+2 save / +3 skill)
 * - Forced Class Arcs (prior trait suppression + escape-hybrid exception)
 * - Living Roster (promotions / hybrids / discoverables) + Pinned Ambition Checklists + Transition Gating
 * - Schema-aware 6-archetype Fallback Class Card Compiler
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import {
    CLASS_SYSTEM_VERSION,
    CLASS_MASTERY_TIERS,
    CLASS_MASTERY_TICK_AMOUNTS,
    CLASS_MAX_CUMULATIVE_SAVE_BONUS,
    CLASS_MAX_CUMULATIVE_SKILL_BONUS,
    CLASS_SYSTEM_MAX_COMPANIONS,
    CLASS_RACE_DEFAULT_AWAKEN_LEVEL,
    LEWD_DISCOVERY_RE,
    FORCED_SUPPRESS_RE,
} from './constants.js';
import {
    MASTERY_TICK_SIZES,
    resolveTickAmount,
    capNarrativeTick,
    scaleTick,
    encounterUseTicks,
    pushRecentEvent,
    tickToastText,
} from '../rulesets/mastery-tick.js';
import {
    createEmptyLineageFields,
    ensureLineageFields,
    normalizeAmbitionHook,
    normalizeAmbitionHookList,
    recordAmbitionHookForField,
    closeAmbitionHookForField,
    removeAmbitionHookForField,
    advanceAmbitionStepForField,
    resolveStepActiveHooks,
    setCharacterRace,
    awakenCharacterBloodline,
    evolveCharacterRace,
    applyForcedRaceChange,
    unlockReclaimRace,
    reclaimCharacterRace,
    upsertEvolutionOption,
    upsertTransformationOption,
    setActiveTransformationForm,
    clearActiveTransformationForm,
    setLineageAmbition,
    clearLineageAmbition,
    evaluateLineageAmbitionStatus,
    advanceLineageAmbitionStep,
    recordLineageHook,
    closeLineageHook,
    removeLineageHook,
    slugifyRace,
} from './races.js';

export { normalizeAmbitionHook, normalizeAmbitionHookList };

export function slugifyClass(name) {
    return String(name || 'adventurer')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || 'adventurer';
}

export function tierForMastery(mastery = 0) {
    const m = Math.max(0, Math.min(100, Math.round(Number(mastery) || 0)));
    for (const t of CLASS_MASTERY_TIERS) {
        if (m >= t.min && m <= t.max) return t.id;
    }
    return 'novice';
}

export function tierIndex(tierId) {
    const idx = CLASS_MASTERY_TIERS.findIndex(t => t.id === tierId);
    return idx === -1 ? 0 : idx;
}

export function clampMastery(value, { requireCapstone = false, capstoneCompleted = false } = {}) {
    const raw = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    if (requireCapstone && !capstoneCompleted && raw >= 100) {
        return { mastery: 99, tier: 'expert', capstonePending: true };
    }
    return { mastery: raw, tier: tierForMastery(raw), capstonePending: false };
}

/**
 * A character's class state. With no class name the character starts classless: nothing is active
 * and nothing is unlocked until a class is seeded from the sheet, the creator or the story.
 */
export function createEmptyClassState(initialClassName = '', { initialRaceName = '' } = {}) {
    const name = String(initialClassName || '').trim();
    const id = name ? slugifyClass(name) : '';
    return {
        version: CLASS_SYSTEM_VERSION,
        activeClassId: id,
        activeClassName: name,
        mastery: 0,
        tier: 'novice',
        capstonePending: false,
        history: id ? {
            [id]: {
                classId: id,
                name,
                mastery: 0,
                mastered: false,
                capstoneUnlocked: false,
                suppressed: false,
                suppressedBy: null,
                reclaimLocked: false,
                reclaimUnlocked: false,
                kind: 'base',
            },
        } : {},
        roster: {
            promotions: [],
            hybrids: [],
            discoverables: [],
        },
        ambition: null,
        forcedArc: null,
        recentEvents: [],
        ...createEmptyLineageFields(initialRaceName),
        companions: {},
    };
}

/** True when the character has an active class. */
export function hasActiveClass(state) {
    return Boolean(state?.activeClassId);
}

/**
 * True when the active class is a starting class nobody has used yet: base kind, no mastery,
 * nothing mastered, no ambition or forced arc, and no other class in the history.
 */
export function isUnusedStarterClass(state) {
    if (!state?.activeClassId) return false;
    const hist = state.history?.[state.activeClassId];
    if (hist && (hist.kind || 'base') !== 'base') return false;
    if (Number(state.mastery || 0) > 0 || hist?.mastered || hist?.capstoneUnlocked) return false;
    if (state.forcedArc || state.ambition) return false;
    return Object.keys(state.history || {}).every(k => k === state.activeClassId);
}

/**
 * Old chats were created with a placeholder Warrior that stayed behind as an unlocked past class
 * once the real class was set. Drops past base classes with zero mastery that were never used.
 */
export function pruneUnusedPastStarterClasses(state) {
    if (!state?.history) return { state, removed: [] };
    const removed = [];
    for (const [cid, h] of Object.entries(state.history)) {
        if (cid === state.activeClassId) continue;
        if ((h?.kind || 'base') !== 'base') continue;
        if (Number(h?.mastery || 0) > 0 || h?.mastered || h?.capstoneUnlocked || h?.reclaimLocked || h?.reclaimUnlocked) continue;
        if (cid !== 'warrior') continue; // only the old placeholder; other zero-mastery history is the player's own
        delete state.history[cid];
        removed.push(cid);
    }
    if (removed.length && state.roster?.promotions) {
        state.roster.promotions = state.roster.promotions.filter(p => !removed.includes(p.fromClassId));
    }
    return { state, removed };
}

/** Placeholder class labels that mean "no class yet" rather than a real class. */
const PLACEHOLDER_CLASS_NAMES = new Set([
    '', 'companion', 'adventurer', 'ally', 'npc',
    // "No class yet" markers people write on a sheet (e.g. an isekai PC who picks a class in-story).
    'n/a', 'na', 'n.a.', 'none', 'no class', 'classless', 'unclassed', 'unassigned', 'not chosen', 'not yet chosen',
    'undecided', 'tbd', 'tba', 'pending', 'unknown', '?', '-', '--', '—', '–',
]);

export function isPlaceholderClassName(name) {
    return PLACEHOLDER_CLASS_NAMES.has(String(name || '').trim().toLowerCase());
}

/** The class a class_change / forced_class_change event moves to (Clerks often say className). */
export function classChangeTarget(ev) {
    for (const v of [ev?.newClass, ev?.className, ev?.name, ev?.targetName, ev?.toClass, ev?.to]) {
        const s = String(v ?? '').trim();
        if (s && !isPlaceholderClassName(s)) return s;
    }
    return '';
}

/** True when the character holds no real class: none, or an unused placeholder such as "N/A". */
export function isClasslessState(state) {
    if (!state?.activeClassId) return true;
    return isPlaceholderClassName(state.activeClassName) && isUnusedStarterClass(state);
}

/** Clears an unused placeholder class ("N/A", "None", ...) so the character reads as classless. */
export function clearPlaceholderClass(state) {
    if (!state?.activeClassId || !isPlaceholderClassName(state.activeClassName) || !isUnusedStarterClass(state)) return false;
    delete state.history?.[state.activeClassId];
    state.activeClassId = '';
    state.activeClassName = '';
    state.mastery = 0;
    state.tier = 'novice';
    state.capstonePending = false;
    return true;
}

export function createEmptyCompanionClassState(name = 'Companion', { className = '', raceName = '', role = 'npc', now = Date.now() } = {}) {
    const cleanName = String(name || 'Companion').trim().slice(0, 80);
    const id = slugifyClass(cleanName);
    const base = createEmptyClassState(isPlaceholderClassName(className) ? '' : className);
    const cName = base.activeClassName;
    const cid = base.activeClassId;
    return {
        id,
        name: cleanName,
        role: ['party', 'benched', 'npc'].includes(role) ? role : 'npc',
        paused: false,
        activeClassId: cid,
        activeClassName: cName,
        mastery: 0,
        tier: 'novice',
        capstonePending: false,
        history: base.history,
        roster: { promotions: [], hybrids: [], discoverables: [] },
        ambition: null,
        forcedArc: null,
        recentEvents: [],
        ...createEmptyLineageFields(raceName),
        lastSeenAt: now,
        updatedAt: now,
    };
}

/**
 * Schema-aware 6-archetype offline fallback Class Card compiler.
 * Dynamically maps primaryStats, favoredSaves, and tier bonuses to the active RpgSystemSchema!
 */
export function buildFallbackClassCard(className = 'Warrior', schema = null) {
    const name = String(className || 'Warrior').trim();
    const id = slugifyClass(name);
    const lower = name.toLowerCase();
    const attrs = (schema?.attributes || [{ id: 'STR' }, { id: 'DEX' }, { id: 'INT' }]).map(a => typeof a === 'string' ? a : a.id);
    const saves = (schema?.saves || [{ id: 'fort' }, { id: 'ref' }, { id: 'will' }]).map(s => typeof s === 'string' ? s : s.id);
    const skillPool = Array.isArray(schema?.skills) && schema.skills.length ? schema.skills : ['Athletics', 'Perception', 'Persuasion'];

    let archetype = 'general';
    if (/\b(mage|wizard|arcanist|sorcerer|warlock|necromancer|sage|netrunner)\b/.test(lower)) archetype = 'caster';
    else if (/\b(rogue|assassin|thief|ranger|scout|ninja|shadow)\b/.test(lower)) archetype = 'skirmisher';
    else if (/\b(cleric|priest|healer|bard|paladin|druid|shaman)\b/.test(lower)) archetype = 'support';
    else if (LEWD_DISCOVERY_RE.test(lower)) archetype = 'lewd';
    else if (/\b(warrior|knight|fighter|barbarian|berserker|samurai|swordsman|cultivator)\b/.test(lower)) archetype = 'martial';

    const primaryStats = archetype === 'caster'
        ? [schema?.roles?.casterStat || attrs[0], attrs[1] || attrs[0]].filter(Boolean)
        : archetype === 'skirmisher'
            ? [schema?.roles?.rangedStat || attrs[1] || attrs[0], attrs[0]].filter(Boolean)
            : [schema?.roles?.meleeStat || attrs[0], schema?.roles?.hpStat || attrs[1] || attrs[0]].filter(Boolean);

    const favoredSaves = [saves[0], saves[1] || saves[0]].filter(Boolean);
    const sigSkill = skillPool[0] || 'Athletics';
    const secSkill = skillPool[1] || sigSkill;
    const pStat = primaryStats[0] || 'STR';
    const fSave = favoredSaves[0] || 'fort';

    const templates = {
        martial: {
            novice: {
                name: `${name}'s Stance`, category: 'Passive',
                description: `Disciplined battlefield posture honed through relentless drill as a ${name}.`,
                effect: `Passive: +1 to melee attack rolls and ${pStat}-based combat maneuvers while standing ground.`,
            },
            apprentice: {
                name: `${name}'s Cleave`, category: 'Active', uses: 2, maxUses: 2,
                description: `A sweeping martial strike that punishes clustered foes and breaks enemy guards.`,
                effect: `Action (2/encounter): Deal +1d6 weapon damage and push target 5 ft or cleave an adjacent foe.`,
            },
            adept: {
                name: `${name}'s War Surge`, category: 'Active', uses: 1, maxUses: 1,
                description: `Channel adrenaline and sheer grit to press the offensive through pain.`,
                effect: `Bonus Action (1/encounter): Gain temporary HP equal to 1d8 + ${pStat} mod and +2 to next attack.`,
            },
            expert: {
                name: `${name}'s Bulwark`, category: 'Utility', uses: 1, maxUses: 1,
                description: `Read incoming blows a heartbeat before they land and turn lethal force aside.`,
                effect: `Reaction (1/encounter): Reduce incoming damage by half and gain +2 AC until your next turn.`,
            },
            mastered: {
                name: `${name} Paragon [Capstone]`, category: 'Capstone',
                description: `Permanent martial supremacy forged by mastering every facet of ${name}.`,
                effect: `Permanent Capstone: Once per encounter, turn a missed attack into a hit or auto-succeed a ${fSave.toUpperCase()} save.`,
                trial: `Defeat a worthy champion or hold the line against overwhelming odds as a ${name}.`,
            },
        },
        caster: {
            novice: {
                name: `${name}'s Attunement`, category: 'Passive',
                description: `Keen sensitivity to ambient mana, ley currents, and subtle weaves of power.`,
                effect: `Passive: +1 to ${pStat}-based spellcasting checks and detect active magic within 30 ft.`,
            },
            apprentice: {
                name: `${name}'s Bolt`, category: 'Active', uses: 2, maxUses: 2,
                description: `Condense raw energy into a focused arcane discharge tailored to your school.`,
                effect: `Action (2/encounter): Ranged spell attack dealing 2d6 + ${pStat} mod damage (ignores cover).`,
            },
            adept: {
                name: `${name}'s Overchannel`, category: 'Active', uses: 1, maxUses: 1,
                description: `Push a spell beyond its safe weave to maximize its destructive or controlling impact.`,
                effect: `Free Action (1/encounter): Empower your next spell (+2 Spell DC or +2d6 bonus damage).`,
            },
            expert: {
                name: `${name}'s Ward`, category: 'Utility', uses: 1, maxUses: 1,
                description: `Snap a shimmering geometric barrier into existence to unravel hostile magic.`,
                effect: `Reaction (1/encounter): Grant +3 to a saving throw or absorb 15 points of magical damage.`,
            },
            mastered: {
                name: `${name} Archon [Capstone]`, category: 'Capstone',
                description: `Permanent arcane transcendence retained even when walking other paths.`,
                effect: `Permanent Capstone: Recover 1 spent spell slot (up to L2) on short rest and +1 Spell DC.`,
                trial: `Weave a defining ritual or outduel a rival arcanist to prove mastery of ${name}.`,
            },
        },
        skirmisher: {
            novice: {
                name: `${name}'s Footwork`, category: 'Passive',
                description: `Fluid, deceptive movement that slips past guards and exploits blind spots.`,
                effect: `Passive: +1 to initiative and ${pStat}-based evasion or stealth checks.`,
            },
            apprentice: {
                name: `${name}'s Ambush`, category: 'Active', uses: 2, maxUses: 2,
                description: `Exploit a momentary opening to drive a precision strike into a vital point.`,
                effect: `Action (2/encounter): Deal +2d6 precision damage against flanked, surprised, or debuffed foes.`,
            },
            adept: {
                name: `${name}'s Shadowstep`, category: 'Active', uses: 1, maxUses: 1,
                description: `Vanish from the enemy's sightline and reappear in an advantageous firing or flanking lane.`,
                effect: `Bonus Action (1/encounter): Reposition between front/back rows without provoking and gain advantage on next attack.`,
            },
            expert: {
                name: `${name}'s Evasion`, category: 'Utility', uses: 1, maxUses: 1,
                description: `Twist away from area blasts and lethal traps with uncanny reflexes.`,
                effect: `Reaction (1/encounter): Negate damage from an AoE or trap on a successful ${fSave.toUpperCase()} save (half on fail).`,
            },
            mastered: {
                name: `${name} Phantom [Capstone]`, category: 'Capstone',
                description: `Permanent lethal precision and untraceable poise carried across all classes.`,
                effect: `Permanent Capstone: Critical hit range expands by 1 (19-20) and +2 to first strike each encounter.`,
                trial: `Execute a high-stakes infiltration or felled-target contract without faltering as a ${name}.`,
            },
        },
        support: {
            novice: {
                name: `${name}'s Grace`, category: 'Passive',
                description: `A steadying presence that bolsters allies' resolve and mends minor wounds.`,
                effect: `Passive: +1 to healing/buff potency and ${pStat}-based social or restorative checks.`,
            },
            apprentice: {
                name: `${name}'s Benediction`, category: 'Active', uses: 2, maxUses: 2,
                description: `Invoke soothing light, song, or oath-bound vitality to restore an ally.`,
                effect: `Action (2/encounter): Restore 2d6 + ${pStat} mod HP or Willpower to an ally and clear 1 minor debuff.`,
            },
            adept: {
                name: `${name}'s Rallying Aura`, category: 'Active', uses: 1, maxUses: 1,
                description: `Project a wave of courage that steadies the entire party under pressure.`,
                effect: `Bonus Action (1/encounter): All allies gain +2 to attacks and saving throws for 2 rounds.`,
            },
            expert: {
                name: `${name}'s Aegis`, category: 'Utility', uses: 1, maxUses: 1,
                description: `Interpose a protective blessing at the exact instant an ally would fall.`,
                effect: `Reaction (1/encounter): Prevent an ally from dropping below 1 HP and grant them +2 AC for 1 round.`,
            },
            mastered: {
                name: `${name} Luminary [Capstone]`, category: 'Capstone',
                description: `Permanent beacon of resilience and devotion retained across all future classes.`,
                effect: `Permanent Capstone: Allies within your party gain +1 to all saving throws against fear and despair.`,
                trial: `Save an ally or community from ruin through sacrifice and steadfast grace as a ${name}.`,
            },
        },
        lewd: {
            novice: {
                name: `${name}'s Allure`, category: 'Passive',
                description: `Magnetic poise and sensual awareness that unsettles guarded opponents.`,
                effect: `Passive: +1 to seduction, composure, and Willpower-targeting checks.`,
            },
            apprentice: {
                name: `${name}'s Tease`, category: 'Active', uses: 2, maxUses: 2,
                description: `A calculated display of charm or provocation that saps an opponent's focus.`,
                effect: `Action (2/encounter): Inflict 1d8 + ${pStat} mod Willpower pressure and impose -2 to target's next save.`,
            },
            adept: {
                name: `${name}'s Entrancement`, category: 'Active', uses: 1, maxUses: 1,
                description: `Draw an opponent's undivided attention, leaving them vulnerable to suggestion.`,
                effect: `Bonus Action (1/encounter): Target must pass a ${fSave.toUpperCase()} save or become Distracted (-2 AC/attacks) for 2 rounds.`,
            },
            expert: {
                name: `${name}'s Velvet Reversal`, category: 'Utility', uses: 1, maxUses: 1,
                description: `Turn an opponent's aggression or restraint attempt smoothly back against them.`,
                effect: `Reaction (1/encounter): Reverse a grapple or Willpower attack, restoring 1d8 Willpower to yourself.`,
            },
            mastered: {
                name: `${name} Sovereign [Capstone]`, category: 'Capstone',
                description: `Permanent mastery of desire, composure, and intimate dominance.`,
                effect: `Permanent Capstone: +2 Willpower defense and once per encounter impose disadvantage on a foe's Willpower save.`,
                trial: `Overcome a rival in a battle of will and allure to claim the title of ${name}.`,
            },
        },
        general: {
            novice: {
                name: `${name}'s Instinct`, category: 'Passive',
                description: `Core practical discipline and situational awareness honed as a ${name}.`,
                effect: `Passive: +1 to ${sigSkill} checks and ${pStat}-based class actions.`,
            },
            apprentice: {
                name: `${name}'s Technique`, category: 'Active', uses: 2, maxUses: 2,
                description: `Signature active maneuver defining the everyday craft of a ${name}.`,
                effect: `Action (2/encounter): Gain +2 to an attack or skill check and deal +1d6 bonus impact on success.`,
            },
            adept: {
                name: `${name}'s Surge`, category: 'Active', uses: 1, maxUses: 1,
                description: `Tap into deep reserves of training to seize momentum at a pivotal moment.`,
                effect: `Bonus Action (1/encounter): Gain advantage on your next roll and recover 1d6 HP or Willpower.`,
            },
            expert: {
                name: `${name}'s Mastery Art`, category: 'Utility', uses: 1, maxUses: 1,
                description: `High-tier tactical art that bends the flow of an encounter in your favor.`,
                effect: `Reaction (1/encounter): Reroll a failed ${fSave.toUpperCase()} save or grant an ally +2 to their next roll.`,
            },
            mastered: {
                name: `${name} Paragon [Capstone]`, category: 'Capstone',
                description: `Permanent mastered capstone trait of ${name}, retained even after changing classes.`,
                effect: `Permanent Capstone: Once per encounter, add +3 to any ${sigSkill}, ${secSkill}, or ${fSave.toUpperCase()} roll.`,
                trial: `Prove ultimate mastery of ${name} in a defining trial.`,
            },
        },
    };

    const t = templates[archetype] || templates.general;

    const promotionTemplates = {
        martial: [
            { name: `Vanguard`, condition: `Master ${name} (100/100) and hold the line in a decisive battle.`, brief: `Armored frontline juggernaut who shields allies and breaks enemy formations.` },
            { name: `Blademaster`, condition: `Master ${name} (100/100) and defeat a skilled rival in single combat.`, brief: `Peerless weapon virtuoso with lethal precision and counter-stances.` },
            { name: `Warlord`, condition: `Master ${name} (100/100) and lead allies to victory against superior numbers.`, brief: `Commanding battlefield tactician whose presence rallies and empowers the party.` },
        ],
        caster: [
            { name: `Archmage`, condition: `Master ${name} (100/100) and complete a grand arcane ritual.`, brief: `Supreme master of high-tier spellcraft and mana manipulation.` },
            { name: `Spellweaver`, condition: `Master ${name} (100/100) and weave dual-aspect magic in battle.`, brief: `Fluid arcane specialist who bends spell geometry and countermagic.` },
        ],
        skirmisher: [
            { name: `Shadowblade`, condition: `Master ${name} (100/100) and eliminate a high-value target unseen.`, brief: `Lethal ambusher who strikes from darkness and vanishes before retaliation.` },
            { name: `Phantom`, condition: `Master ${name} (100/100) and complete a perilous infiltration unscathed.`, brief: `Untouchable infiltrator with uncanny reflexes and misdirection.` },
        ],
        support: [
            { name: `High Cleric`, condition: `Master ${name} (100/100) and save an ally or sanctuary from ruin.`, brief: `Radiant miracle-worker capable of turning the tide through restoration and wards.` },
            { name: `Templar`, condition: `Master ${name} (100/100) and uphold your oath in a trial of faith.`, brief: `Armored champion blending protective blessings with resolute martial strikes.` },
        ],
        lewd: [
            { name: `Sovereign`, condition: `Master ${name} (100/100) and claim dominance over a worthy rival.`, brief: `Commanding apex of allure, composure, and intimate authority.` },
            { name: `Enchantress`, condition: `Master ${name} (100/100) and captivate an entire room with effortless grace.`, brief: `Beguiling virtuoso who disarms foes with charm and subtle suggestion.` },
        ],
        general: [
            { name: `High ${name}`, condition: `Master ${name} (100/100) and overcome a worthy trial.`, brief: `Ascended evolution of ${name} with amplified ${archetype} arts.` },
            { name: `${name} Master`, condition: `Master ${name} (100/100) and prove unmatched craft in the field.`, brief: `Peerless paragon who elevates ${name} techniques to legendary heights.` },
        ],
    };

    const promoSeeds = (promotionTemplates[archetype] || promotionTemplates.general)
        .filter(p => slugifyClass(p.name) !== id);

    return {
        id,
        name,
        brief: `${name} (${archetype} archetype) — primary ${primaryStats[0] || 'STR'}, favored ${fSave.toUpperCase()}.`,
        kind: 'base',
        parents: [],
        lewdCompatible: archetype === 'lewd',
        compiled: true,
        locked: false,
        source: 'fallback',
        progression: {
            combatTier: archetype === 'martial' ? 'high' : archetype === 'caster' ? 'low' : 'medium',
            hitDie: archetype === 'martial' ? 'd10' : archetype === 'caster' ? 'd6' : 'd8',
            favoredSaves,
            preferredRow: archetype === 'caster' ? 'back' : 'front',
            primaryStats: [...new Set(primaryStats)].slice(0, 2),
        },
        unlocks: {
            novice: {
                skill: { id: `${id}_novice`, ...t.novice, sourceClassId: id },
            },
            apprentice: {
                skill: { id: `${id}_apprentice`, ...t.apprentice, sourceClassId: id },
                bonus: { type: 'skill', target: sigSkill, value: 1 },
            },
            adept: {
                skill: { id: `${id}_adept`, ...t.adept, sourceClassId: id },
            },
            expert: {
                skill: { id: `${id}_expert`, ...t.expert, sourceClassId: id },
                bonus: { type: 'save', target: fSave, value: 1 },
            },
            mastered: {
                skill: { id: `${id}_capstone`, name: t.mastered.name, category: t.mastered.category, description: t.mastered.description, effect: t.mastered.effect, sourceClassId: id },
                bonus: { type: 'skill', target: secSkill, value: 1 },
                capstoneTrial: t.mastered.trial,
            },
        },
        promotionSeeds: promoSeeds,
    };
}

/**
 * Validates and normalizes an AI-compiled or edited Class Card:
 * - Enforces all 5 mastery tiers have name, description, and concrete effect
 * - Strictly clamps every tier bonus.value to 1 (Bounded Accuracy)
 * - Strips lewdCompatible when allowLewdClasses is false
 */
export function validateCompiledClassCard(rawCard, { className = '', schema = null, allowLewdClasses = false } = {}) {
    const name = String(rawCard?.name || className || 'Adventurer').trim();
    const fallback = buildFallbackClassCard(name, schema);
    const id = slugifyClass(rawCard?.id || name);
    const errors = [];

    if (!rawCard || typeof rawCard !== 'object') {
        return { ok: false, errors: ['Card must be a JSON object'], card: fallback };
    }
    if (!rawCard.unlocks || typeof rawCard.unlocks !== 'object') {
        errors.push('Missing unlocks object');
    }

    const rawProg = rawCard.progression || {};
    const progression = {
        combatTier: ['low', 'medium', 'high'].includes(rawProg.combatTier) ? rawProg.combatTier : fallback.progression.combatTier,
        hitDie: ['d6', 'd8', 'd10', 'd12'].includes(rawProg.hitDie) ? rawProg.hitDie : fallback.progression.hitDie,
        favoredSaves: Array.isArray(rawProg.favoredSaves) && rawProg.favoredSaves.length
            ? rawProg.favoredSaves.map(String).slice(0, 2)
            : fallback.progression.favoredSaves,
        preferredRow: ['front', 'back'].includes(rawProg.preferredRow) ? rawProg.preferredRow : fallback.progression.preferredRow,
        primaryStats: Array.isArray(rawProg.primaryStats) && rawProg.primaryStats.length
            ? rawProg.primaryStats.map(String).slice(0, 2)
            : fallback.progression.primaryStats,
    };

    const unlocks = {};
    for (const t of CLASS_MASTERY_TIERS) {
        const inc = rawCard.unlocks?.[t.id];
        const fb = fallback.unlocks[t.id];
        const sk = inc?.skill || fb.skill;
        if (!inc?.skill?.name) errors.push(`Missing skill for tier ${t.id}`);
        const normSkill = {
            id: sk.id || `${id}_${t.id}`,
            name: String(sk.name || fb.skill.name).trim(),
            category: String(sk.category || fb.skill.category || 'Active'),
            description: String(sk.description || fb.skill.description).trim(),
            effect: String(sk.effect || fb.skill.effect).trim(),
            ...(sk.maxUses ? { uses: Number(sk.uses ?? sk.maxUses), maxUses: Number(sk.maxUses) } : {}),
            sourceClassId: id,
        };
        const tierEntry = { skill: normSkill };
        const incBonus = inc?.bonus || fb.bonus;
        if (incBonus && incBonus.target) {
            tierEntry.bonus = {
                type: incBonus.type === 'save' ? 'save' : 'skill',
                target: String(incBonus.target),
                value: 1, // Strict Bounded Accuracy clamp (+1 max per tier)
            };
        }
        if (t.id === 'mastered') {
            tierEntry.capstoneTrial = String(inc?.capstoneTrial || fb.capstoneTrial || '');
        }
        unlocks[t.id] = tierEntry;
    }

    const promotionSeeds = (Array.isArray(rawCard.promotionSeeds) && rawCard.promotionSeeds.length
        ? rawCard.promotionSeeds
        : fallback.promotionSeeds
    ).slice(0, 4).map(p => ({
        name: String(p?.name || `High ${name}`).trim(),
        condition: String(p?.condition || `Master ${name} (100/100).`).trim(),
        brief: String(p?.brief || '').trim(),
    }));

    const card = {
        id,
        name,
        brief: String(rawCard.brief || fallback.brief).trim().slice(0, 400),
        kind: ['base', 'promotion', 'hybrid', 'discoverable', 'forced'].includes(rawCard.kind) ? rawCard.kind : 'base',
        parents: Array.isArray(rawCard.parents) ? rawCard.parents.map(String).slice(0, 6) : [],
        lewdCompatible: allowLewdClasses ? Boolean(rawCard.lewdCompatible) : false,
        compiled: true,
        locked: Boolean(rawCard.locked),
        source: String(rawCard.source || 'compiler'),
        progression,
        unlocks,
        promotionSeeds,
        owners: Array.isArray(rawCard.owners) ? deepClone(rawCard.owners) : [],
        updatedAt: Date.now(),
    };

    return { ok: errors.length === 0, errors, card };
}

/**
 * Merges an incoming Class Card without downgrading a compiled or locked card unless force=true.
 */
export function mergeClassCardData(existing, incoming, { force = false } = {}) {
    if (!existing) return deepClone(incoming);
    if (!force && existing.locked) return deepClone(existing);
    if (!force && existing.compiled && !incoming?.compiled) return deepClone(existing);
    return {
        ...deepClone(existing),
        ...deepClone(incoming),
        id: existing.id || incoming.id || slugifyClass(incoming.name || existing.name),
        locked: force ? Boolean(incoming?.locked ?? existing.locked) : Boolean(existing.locked),
        updatedAt: Date.now(),
    };
}

/**
 * Builds deterministic fallback Ambition checklist steps (mechanical + narrative).
 */
export function buildFallbackAmbitionSteps(targetName, kind = 'discoverable', condition = '') {
    const steps = [];
    if (kind === 'promotion') {
        steps.push({ id: 'm1', label: `Reach 100/100 mastery in your current class`, type: 'mechanical', rule: { kind: 'mastery', min: 100 }, done: false });
    } else if (kind === 'hybrid') {
        steps.push({ id: 'm1', label: `Reach Adept (50/100) mastery in a parent class`, type: 'mechanical', rule: { kind: 'mastery', min: 50 }, done: false });
    } else {
        steps.push({ id: 'm1', label: `Demonstrate foundational discipline toward ${targetName}`, type: 'mechanical', rule: { kind: 'mastery', min: 25 }, done: false });
    }
    steps.push({
        id: 'n1',
        label: condition || `Find a mentor, catalyst, or defining trial for ${targetName}`,
        type: 'narrative',
        done: false,
    });
    return steps;
}

const ENEMY_TIER_RANK = { minion: 0, soldier: 1, elite: 2, boss: 3, legendary: 4 };

export function resolveHighestEnemyTier(outcomeSummary = {}) {
    const direct = String(outcomeSummary?.highestEnemyTier || outcomeSummary?.tier || '').trim().toLowerCase();
    if (direct in ENEMY_TIER_RANK && !Array.isArray(outcomeSummary?.enemies)) return direct;

    let best = '';
    const consider = (rawTier, isBoss = false) => {
        const tok = String(rawTier || '').trim().toLowerCase();
        const res = tok in ENEMY_TIER_RANK ? tok : (isBoss ? 'boss' : '');
        if (!res) return;
        if (!best || ENEMY_TIER_RANK[res] > ENEMY_TIER_RANK[best]) best = res;
    };

    if (Array.isArray(outcomeSummary?.enemyTiers)) {
        for (const t of outcomeSummary.enemyTiers) consider(t);
    }
    if (Array.isArray(outcomeSummary?.enemies)) {
        for (const e of outcomeSummary.enemies) {
            consider(e?.tier || e?.bossMeta?.tier, Boolean(e?.isBoss || e?.bossMeta));
        }
    }
    return best || (direct in ENEMY_TIER_RANK ? direct : 'soldier');
}

export function evaluateAmbitionStatus(state, { level = 1 } = {}) {
    if (!state?.ambition || !Array.isArray(state.ambition.steps)) return state?.ambition || null;
    const masteredCount = Object.values(state.history || {}).filter(h => h.mastered).length;
    for (const step of state.ambition.steps) {
        if (step.type !== 'mechanical' || !step.rule) continue;
        const r = step.rule;
        if (r.kind === 'mastery') {
            const cid = r.classId ? slugifyClass(r.classId) : state.activeClassId;
            const cur = cid === state.activeClassId ? (state.mastery || 0) : (state.history?.[cid]?.mastery || 0);
            step.done = cur >= (Number(r.min) || 100);
        } else if (r.kind === 'level') {
            step.done = (Number(level) || 1) >= (Number(r.min) || 1);
        } else if (r.kind === 'mastered_count') {
            step.done = masteredCount >= (Number(r.min) || 1);
        } else if (r.kind === 'has_class') {
            const cid = slugifyClass(r.classId || '');
            step.done = cid === state.activeClassId || Boolean(state.history?.[cid]);
        }
    }
    if (state.ambition.steps.length && state.ambition.steps.every(s => s.done)) {
        state.ambition.status = 'ready';
    }
    return state.ambition;
}

function resolveMasteryAmount(amount) {
    return resolveTickAmount(amount, MASTERY_TICK_SIZES);
}

export function applyMasteryTick(prevState, amount = 5, {
    requireCapstone = false,
    reason = '',
    masterySpeed = 1,
    narrativeCap = false,
    level = 1,
    codex = null,
} = {}) {
    const state = deepClone(prevState);
    // No class yet: there is nothing to master.
    if (!state.activeClassId) return { state, toasts: [], delta: 0 };
    const hist = state.history[state.activeClassId];
    const alreadyMastered = Boolean(hist?.mastered || hist?.capstoneUnlocked);
    const oldTier = state.tier;
    const oldTierIdx = tierIndex(oldTier);

    const rawDelta = capNarrativeTick(resolveMasteryAmount(amount), narrativeCap);
    const scaledDelta = scaleTick(rawDelta, masterySpeed);

    const clamped = clampMastery((state.mastery || 0) + scaledDelta, {
        requireCapstone,
        capstoneCompleted: alreadyMastered,
    });

    const actualDelta = clamped.mastery - (state.mastery || 0);
    state.mastery = clamped.mastery;
    state.tier = clamped.tier;
    state.capstonePending = clamped.capstonePending;

    if (hist) {
        hist.mastery = state.mastery;
        if (state.mastery >= 100) hist.mastered = true;
    }

    if (actualDelta !== 0 || scaledDelta !== 0) {
        state.recentEvents = pushRecentEvent(state.recentEvents, {
            type: state.mastery >= 100 && !alreadyMastered ? 'mastery_achieved' : 'mastery_tick',
            classId: state.activeClassId,
            className: state.activeClassName,
            delta: actualDelta,
            mastery: state.mastery,
            tier: state.tier,
            reason: String(reason || '').slice(0, 200),
            at: Date.now(),
        }, 20);
    }

    evaluateAmbitionStatus(state, { level });

    const toasts = [];
    if (scaledDelta > 0) toasts.push({ level: 'info', text: tickToastText(`${state.activeClassName} Mastery`, scaledDelta, state.mastery, 100, reason) });
    const newTierIdx = tierIndex(state.tier);
    if (newTierIdx > oldTierIdx) {
        const card = codex?.[state.activeClassId];
        const unlockedSkill = card?.unlocks?.[state.tier]?.skill?.name;
        toasts.push({ level: 'success', text: `${state.activeClassName} reached ${state.tier.toUpperCase()} tier!${unlockedSkill ? ` Unlocked: ${unlockedSkill}` : ''}` });
    }
    if (state.capstonePending) toasts.push({ level: 'warning', text: `${state.activeClassName} at 99/100 — Capstone Trial pending!` });

    return { state, toasts, delta: actualDelta };
}

export function completeCapstoneTrial(prevState) {
    const state = deepClone(prevState);
    state.mastery = 100;
    state.tier = 'mastered';
    state.capstonePending = false;
    if (state.history[state.activeClassId]) {
        state.history[state.activeClassId].mastery = 100;
        state.history[state.activeClassId].mastered = true;
        state.history[state.activeClassId].capstoneUnlocked = true;
    }
    return {
        state,
        toasts: [{ level: 'success', text: `Capstone Trial complete! ${state.activeClassName} MASTERED (100/100)!` }],
    };
}

export function applyCombatMasteryTick(prevState, {
    tier = '',
    highestEnemyTier = '',
    enemies = null,
    enemyTiers = null,
    outcome = 'victory',
    skillUses = 0,
    classSkillUses = null,
    observing = false,
    defected = false,
    requireCapstone = false,
    masterySpeed = 1,
    level = 1,
    codex = null,
} = {}) {
    if (!prevState?.activeClassId || observing || defected || outcome === 'defected' || outcome === 'cancelled' || outcome === 'aborted') {
        return { state: deepClone(prevState), awarded: 0, toasts: [] };
    }
    const baseMap = {
        minion: CLASS_MASTERY_TICK_AMOUNTS.combatMinion,
        soldier: CLASS_MASTERY_TICK_AMOUNTS.combatSoldier,
        elite: CLASS_MASTERY_TICK_AMOUNTS.combatElite,
        boss: CLASS_MASTERY_TICK_AMOUNTS.combatBoss,
        legendary: CLASS_MASTERY_TICK_AMOUNTS.combatLegendary,
    };
    const resolvedTier = resolveHighestEnemyTier({ tier, highestEnemyTier, enemies, enemyTiers });
    let base = baseMap[resolvedTier] || CLASS_MASTERY_TICK_AMOUNTS.combatSoldier;
    const isVictory = outcome === 'victory' || outcome === 'won' || outcome === 'win';
    if (!isVictory) base = Math.max(2, Math.floor(base * 0.5));
    const uses = Math.max(0, Number(classSkillUses ?? skillUses) || 0);
    const skillBonus = encounterUseTicks(uses, CLASS_MASTERY_TICK_AMOUNTS.skillUse, CLASS_MASTERY_TICK_AMOUNTS.skillUseEncounterCap);
    const total = base + skillBonus;
    const reason = `Combat ${outcome} (${resolvedTier}) +${base}${skillBonus > 0 ? `, class skills +${skillBonus}` : ''}`;
    const res = applyMasteryTick(prevState, total, { requireCapstone, reason, masterySpeed, level, codex });
    return { ...res, awarded: Math.round(total * (Number(masterySpeed) || 1)), enemyTier: resolvedTier, combatTick: base, skillUseTick: skillBonus };
}

export function evaluateClassTransitionEligibility(state, item = {}, { inCombat = false, sandboxBypass = false } = {}) {
    if (sandboxBypass) return { allowed: true, softWarning: '', reason: '', bypassActive: true };
    if (inCombat) return { allowed: false, reason: 'Cannot change classes during active combat.' };
    if (item.status === 'lost') return { allowed: false, reason: 'This class option was lost.' };

    const kind = item.kind || 'discoverable';

    // Forced Arc lock (allows escape hybrid combining forcedArc + prior class)
    if (state.forcedArc) {
        const parents = (item.parents || []).map(slugifyClass);
        const isEscapeHybrid = kind === 'hybrid'
            && parents.includes(state.forcedArc.classId)
            && (parents.includes(state.forcedArc.priorClassId) || parents.some(p => p !== state.forcedArc.classId && state.history[p]));
        if (!isEscapeHybrid) {
            return { allowed: false, reason: `Locked by Forced Arc (${state.forcedArc.className}). Form an escape hybrid or resolve in story.` };
        }
        return { allowed: true, softWarning: '', reason: '' };
    }

    if (kind === 'reequip') return { allowed: true, softWarning: '', reason: '' };

    const isPinned = state.ambition && slugifyClass(state.ambition.targetName) === slugifyClass(item.name);
    const ambitionReady = isPinned && state.ambition.status === 'ready';

    if (kind === 'promotion') {
        if ((state.mastery || 0) < 100) {
            return { allowed: false, reason: `Requires ${state.activeClassName} Mastery 100/100 (currently ${state.mastery}/100).` };
        }
        if (isPinned && !ambitionReady && item.status !== 'ready') {
            return { allowed: false, reason: 'Pinned Ambition milestones are not yet complete.' };
        }
        if (item.condition && item.status !== 'ready' && !ambitionReady) {
            return { allowed: true, softWarning: `Condition not yet marked ready: ${item.condition}`, reason: '' };
        }
        return { allowed: true, softWarning: '', reason: '' };
    }

    if (kind === 'hybrid') {
        if (item.status !== 'ready' && !ambitionReady) {
            const parents = (item.parents || []).map(slugifyClass);
            const hasAdeptParent = parents.some(p => (p === state.activeClassId ? state.mastery : (state.history[p]?.mastery || 0)) >= 50);
            if (!hasAdeptParent) {
                return { allowed: false, reason: 'Hybrid requires Adept (50/100) mastery in at least one parent class.' };
            }
            if (item.condition) {
                return { allowed: true, softWarning: `Condition not yet marked ready: ${item.condition}`, reason: '' };
            }
        }
        return { allowed: true, softWarning: '', reason: '' };
    }

    // Discoverable / change
    if (item.condition && item.status !== 'ready' && !ambitionReady) {
        return { allowed: false, reason: isPinned ? 'Ambition incomplete' : 'Pin Ambition or unlock in story first.' };
    }
    return { allowed: true, softWarning: '', reason: '' };
}

export function transitionClass(prevState, {
    targetName,
    targetClassId,
    kind = 'discoverable',
    forced = false,
    cause = '',
    suppressPriorTraits = false,
    codex = {},
} = {}) {
    const state = deepClone(prevState);
    state.history = state.history || {};
    state.roster = state.roster || { promotions: [], hybrids: [], discoverables: [] };
    const oldId = state.activeClassId;
    const oldName = state.activeClassName;
    const newId = targetClassId || slugifyClass(targetName);
    const newName = String(targetName || newId);

    // Save outgoing class into history. Replacing a starting class that was never used
    // (seeding the real class over a placeholder) drops it instead of leaving it unlocked.
    if (oldId && oldId !== newId) {
        if (kind === 'base' && isUnusedStarterClass(state)) {
            delete state.history[oldId];
        } else {
            state.history[oldId] = {
                ...(state.history[oldId] || { classId: oldId, name: oldName }),
                mastery: state.mastery,
                mastered: Boolean(state.history[oldId]?.mastered || state.mastery >= 100),
            };
        }
    }

    // Handle Forced Arc suppression / unsuppression
    if (forced) {
        const shouldSuppress = Boolean(suppressPriorTraits || FORCED_SUPPRESS_RE.test(cause));
        state.forcedArc = {
            classId: newId,
            className: newName,
            priorClassId: oldId,
            priorClassName: oldName,
            cause: String(cause || 'Forced transformation'),
            suppressPriorTraits: shouldSuppress,
            startedAt: Date.now(),
        };
        if (shouldSuppress) {
            for (const [k, h] of Object.entries(state.history)) {
                if (k !== newId) {
                    h.suppressed = true;
                    h.suppressedBy = newId;
                }
            }
        }
    } else if (state.forcedArc) {
        state.forcedArc = null;
        for (const h of Object.values(state.history)) {
            h.suppressed = false;
            h.suppressedBy = null;
        }
    }

    // Restore or initialize incoming class
    const prevEntry = state.history[newId];
    state.activeClassId = newId;
    state.activeClassName = newName;
    state.mastery = prevEntry ? prevEntry.mastery : 0;
    state.tier = tierForMastery(state.mastery);
    state.capstonePending = false;
    state.history[newId] = {
        ...(prevEntry || { classId: newId, name: newName, mastered: false, capstoneUnlocked: false }),
        name: newName,
        mastery: state.mastery,
        suppressed: false,
        suppressedBy: null,
        kind,
    };

    // Re-evaluate roster: drop old promotions, remove new class from discoverables, seed new promotionSeeds
    state.roster.promotions = (state.roster.promotions || []).filter(p => p.fromClassId !== oldId);
    state.roster.discoverables = (state.roster.discoverables || []).filter(d => slugifyClass(d.name) !== newId);

    const card = codex?.[newId];
    if (card?.promotionSeeds?.length) {
        for (const seed of card.promotionSeeds) {
            const sid = slugifyClass(seed.name);
            if (!state.roster.promotions.some(p => slugifyClass(p.name) === sid)) {
                state.roster.promotions.push({
                    id: `prom_${sid}`,
                    name: seed.name,
                    classId: sid,
                    kind: 'promotion',
                    condition: seed.condition || '',
                    status: 'available',
                    fromClassId: newId,
                });
            }
        }
    }

    // Clear fulfilled Ambition
    if (state.ambition && slugifyClass(state.ambition.targetName) === newId) {
        state.ambition = null;
    }

    return {
        state,
        toasts: [{
            level: forced ? 'warning' : 'success',
            text: !oldId
                ? `Class set: ${newName}`
                : (forced ? `Forced class change: ${oldName} → ${newName}!` : `Class changed: ${oldName} → ${newName}`),
        }],
    };
}

export function recordAmbitionHook(state, summary, opts = {}) {
    return recordAmbitionHookForField(state, summary, { ...opts, targetField: 'ambition' });
}

export function closeAmbitionHook(state, queryOrId, opts = {}) {
    return closeAmbitionHookForField(state, queryOrId, { ...opts, targetField: 'ambition' });
}

export function removeAmbitionHook(state, hookId, stepId = '') {
    return removeAmbitionHookForField(state, hookId, stepId, { targetField: 'ambition' });
}

export function advanceAmbitionStep(state, milestoneText, opts = {}) {
    return advanceAmbitionStepForField(state, milestoneText, { ...opts, targetField: 'ambition' });
}

export function unlockReclaimClass(prevState, className) {
    const state = deepClone(prevState);
    const cid = slugifyClass(className);
    if (state.history?.[cid]) {
        state.history[cid].reclaimLocked = false;
        state.history[cid].reclaimUnlocked = true;
        state.history[cid].suppressed = false;
        state.history[cid].suppressedBy = null;
    }
    if (state.ambition && slugifyClass(state.ambition.targetName) === cid) {
        for (const s of state.ambition.steps || []) {
            if (s.type !== 'mechanical') {
                s.done = true;
                resolveStepActiveHooks(s);
            }
        }
        if (state.ambition.steps?.every(s => s.done)) state.ambition.status = 'ready';
    }
    return { state, toasts: [] };
}

export function findCompanionEntry(state, nameOrId) {
    const comps = state?.companions;
    if (!comps || typeof comps !== 'object') return null;
    const raw = String(nameOrId || '').trim();
    if (!raw) return null;
    const slug = slugifyClass(raw);
    if (comps[slug]) return comps[slug];
    const lower = raw.toLowerCase();
    const exact = Object.values(comps).find(c => c && String(c.name || '').toLowerCase() === lower);
    if (exact) return exact;
    const firstMatches = Object.values(comps).filter(c => {
        const first = String(c?.name || '').trim().split(/\s+/)[0]?.toLowerCase();
        return first && first === lower;
    });
    return firstMatches.length === 1 ? firstMatches[0] : null;
}

export function ensureCompanionEntry(prevState, name, { className = '', raceName = '', role = 'npc', now = Date.now() } = {}) {
    const state = deepClone(prevState);
    state.companions = state.companions || {};
    const existing = findCompanionEntry(state, name);
    if (existing) {
        existing.lastSeenAt = now;
        existing.updatedAt = now;
        if (role === 'party') existing.role = 'party';
        if (!existing.raceName && raceName) {
            existing.raceName = raceName;
            existing.raceId = slugifyRace(raceName);
        }
        return { state, companion: existing, created: false };
    }
    const keys = Object.keys(state.companions);
    if (keys.length >= CLASS_SYSTEM_MAX_COMPANIONS) {
        const evictable = keys
            .map(k => state.companions[k])
            .filter(c => c && c.role !== 'party')
            .sort((a, b) => (a.lastSeenAt || 0) - (b.lastSeenAt || 0));
        if (!evictable.length) return { state, companion: null, created: false };
        delete state.companions[evictable[0].id];
    }
    const entry = createEmptyCompanionClassState(name, { className, raceName, role, now });
    state.companions[entry.id] = entry;
    return { state, companion: entry, created: true };
}

export function syncPartyCompanionsIntoState(prevState, partyUnits = [], { now = Date.now() } = {}) {
    let state = deepClone(prevState);
    state.companions = state.companions || {};
    const list = Array.isArray(partyUnits) ? partyUnits : Object.values(partyUnits || {});
    const activeIds = new Set();

    for (const u of list) {
        const name = String(u?.name || '').trim();
        if (!name) continue;
        const existing = findCompanionEntry(state, name);
        if (existing) {
            existing.role = 'party';
            existing.lastSeenAt = now;
            existing.updatedAt = now;
            // Seed the sheet's class when the companion has none yet (or only an unused placeholder).
            const sheetClass = String(u.className || '').trim();
            if (!isPlaceholderClassName(sheetClass) && slugifyClass(sheetClass) !== existing.activeClassId
                && (!existing.activeClassId || isUnusedStarterClass(existing))) {
                const seeded = transitionClass(existing, { targetName: sheetClass, kind: 'base' }).state;
                Object.assign(existing, seeded);
            }
            if (!existing.raceName && (u.species || u.raceName)) {
                const rn = String(u.species || u.raceName).trim();
                existing.raceName = rn;
                existing.raceId = slugifyRace(rn);
            }
            activeIds.add(existing.id);
        } else {
            const res = ensureCompanionEntry(state, name, {
                className: u.className || '',
                raceName: u.species || u.raceName || '',
                role: 'party',
                now,
            });
            state = res.state;
            if (res.companion) activeIds.add(res.companion.id);
        }
    }

    for (const comp of Object.values(state.companions)) {
        if (comp && comp.role === 'party' && !activeIds.has(comp.id)) {
            comp.role = 'benched';
            comp.updatedAt = now;
        }
    }
    return state;
}

export function applyPartyCombatMasteryTicks(prevState, outcomeSummary = {}, { masterySpeed = 1, level = 1, codex = null } = {}) {
    const state = deepClone(prevState);
    state.companions = state.companions || {};
    const toasts = [];
    const filterNames = Array.isArray(outcomeSummary?.partyNames)
        ? outcomeSummary.partyNames.map(n => String(n || '').toLowerCase().trim())
        : null;
    if (filterNames && filterNames.length === 0) return { state, toasts };

    for (const [cid, comp] of Object.entries(state.companions)) {
        if (!comp || comp.role !== 'party' || comp.paused) continue;
        if (filterNames && !filterNames.includes(String(comp.name || '').toLowerCase().trim())) continue;
        const res = applyCombatMasteryTick(comp, {
            ...outcomeSummary,
            requireCapstone: false,
            masterySpeed,
            level,
            codex,
        });
        state.companions[cid] = res.state;
        for (const t of res.toasts || []) toasts.push({ ...t, text: `${comp.name} — ${t.text}` });
    }
    return { state, toasts };
}

export function applyPartyLevelUpMasteryTicks(prevState, newLevel = 1, { masterySpeed = 1, codex = null } = {}) {
    const state = deepClone(prevState);
    state.companions = state.companions || {};
    const toasts = [];
    for (const [cid, comp] of Object.entries(state.companions)) {
        if (!comp || comp.role !== 'party' || comp.paused) continue;
        const res = applyMasteryTick(comp, CLASS_MASTERY_TICK_AMOUNTS.levelUp, {
            requireCapstone: false,
            masterySpeed,
            level: newLevel,
            codex,
            reason: 'Level Up',
        });
        state.companions[cid] = res.state;
        for (const t of res.toasts || []) toasts.push({ ...t, text: `${comp.name} — ${t.text}` });
    }
    return { state, toasts };
}

/**
 * Computes unlocked active skills, permanent Mastered Capstones, racial & form skills,
 * shelved inactive skills, and Bounded Accuracy save (+2 cap) / skill (+3 cap) bonuses.
 */
export function computeActiveClassLoadout(state, codex = {}, { level = 1, racesEnabled = false, races = {}, forms = {} } = {}) {
    const activeSkills = [];
    const capstoneSkills = [];
    const racialSkills = [];
    const formSkills = [];
    const shelvedSkills = [];
    const rawSaveBonuses = {};
    const rawSkillBonuses = {};

    const activeIdx = tierIndex(state.tier);
    const activeCard = codex?.[state.activeClassId];

    if (activeCard?.unlocks) {
        CLASS_MASTERY_TIERS.forEach((t, idx) => {
            const u = activeCard.unlocks[t.id];
            if (!u) return;
            if (idx <= activeIdx) {
                if (u.skill) activeSkills.push({ ...u.skill, sourceClassId: state.activeClassId });
                if (u.bonus?.type === 'save') {
                    rawSaveBonuses[u.bonus.target] = (rawSaveBonuses[u.bonus.target] || 0) + Math.min(1, Number(u.bonus.value) || 1);
                } else if (u.bonus?.type === 'skill') {
                    const sk = String(u.bonus.target || '').toLowerCase();
                    rawSkillBonuses[sk] = (rawSkillBonuses[sk] || 0) + Math.min(1, Number(u.bonus.value) || 1);
                }
            }
        });
    }

    // Past classes in history: retain permanent Mastered Capstone if non-suppressed; shelve unmastered skills
    for (const [cid, hist] of Object.entries(state.history || {})) {
        if (cid === state.activeClassId) continue;
        const card = codex?.[cid];
        if (!card?.unlocks) continue;
        for (const t of CLASS_MASTERY_TIERS) {
            const u = card.unlocks[t.id];
            if (!u) continue;
            if (t.id === 'mastered' && hist.mastered && !hist.suppressed) {
                if (u.skill) capstoneSkills.push({ ...u.skill, sourceClassId: cid });
                if (u.bonus?.type === 'save') {
                    rawSaveBonuses[u.bonus.target] = (rawSaveBonuses[u.bonus.target] || 0) + Math.min(1, Number(u.bonus.value) || 1);
                } else if (u.bonus?.type === 'skill') {
                    const sk = String(u.bonus.target || '').toLowerCase();
                    rawSkillBonuses[sk] = (rawSkillBonuses[sk] || 0) + Math.min(1, Number(u.bonus.value) || 1);
                }
            } else if (u.skill) {
                shelvedSkills.push({ ...u.skill, sourceClassId: cid });
            }
        }
    }

    // Active Race Card innate + awakened bloodline skills (and shelve prior evolved races)
    if (racesEnabled && state.raceId) {
        const raceCard = races?.[state.raceId];
        if (raceCard) {
            for (const sk of raceCard.innateSkills || []) {
                racialSkills.push({ ...sk, sourceRaceId: state.raceId });
            }
            const minLvl = raceCard.awakened?.minLevel || CLASS_RACE_DEFAULT_AWAKEN_LEVEL;
            if (raceCard.awakened?.skill && (state.bloodlineAwakened || (Number(level) || 1) >= minLvl)) {
                racialSkills.push({ ...raceCard.awakened.skill, sourceRaceId: state.raceId, awakened: true });
            }
            if (raceCard.bonus?.target) {
                if (raceCard.bonus.type === 'save') {
                    rawSaveBonuses[raceCard.bonus.target] = (rawSaveBonuses[raceCard.bonus.target] || 0) + 1;
                } else {
                    const sk = String(raceCard.bonus.target).toLowerCase();
                    rawSkillBonuses[sk] = (rawSkillBonuses[sk] || 0) + 1;
                }
            }
        }
        for (const [rid] of Object.entries(state.raceHistory || {})) {
            if (rid === state.raceId) continue;
            const pastRace = races?.[rid];
            if (!pastRace) continue;
            for (const sk of pastRace.innateSkills || []) shelvedSkills.push({ ...sk, sourceRaceId: rid });
            if (pastRace.awakened?.skill) shelvedSkills.push({ ...pastRace.awakened.skill, sourceRaceId: rid });
        }
    }

    // Active Transformation Form (Full-Shift vs Additive Aspect)
    let allSkills = [...activeSkills, ...capstoneSkills, ...racialSkills];
    if (state.activeFormId && forms?.[state.activeFormId]) {
        const form = forms[state.activeFormId];
        for (const sk of form.skills || []) {
            const norm = typeof sk === 'string'
                ? { id: `${form.id}_${slugifyClass(sk)}`, name: sk, category: 'Active', sourceFormId: form.id }
                : { ...sk, id: sk.id || `${form.id}_${slugifyClass(sk.name)}`, sourceFormId: form.id };
            formSkills.push(norm);
        }
        if (form.replaceSkills) {
            shelvedSkills.push(...activeSkills, ...capstoneSkills, ...racialSkills);
            allSkills = [...formSkills];
        } else {
            allSkills = [...allSkills, ...formSkills];
        }
    }

    const saveBonuses = {};
    for (const [k, v] of Object.entries(rawSaveBonuses)) {
        saveBonuses[k] = Math.min(CLASS_MAX_CUMULATIVE_SAVE_BONUS, v);
    }
    const skillBonuses = {};
    for (const [k, v] of Object.entries(rawSkillBonuses)) {
        skillBonuses[k] = Math.min(CLASS_MAX_CUMULATIVE_SKILL_BONUS, v);
    }

    return {
        activeSkills,
        capstoneSkills,
        racialSkills,
        formSkills,
        allSkills,
        shelvedSkills,
        saveBonuses,
        skillBonuses,
        rawSaveBonuses,
        rawSkillBonuses,
    };
}

export function mergeDiscoveredOptions(prevState, { promotions = [], discoverables = [], hybrids = [], allowLewdClasses = false } = {}) {
    const state = deepClone(prevState);
    let added = 0;

    const isBlocked = (name) => !allowLewdClasses && LEWD_DISCOVERY_RE.test(String(name || ''));

    state.roster.promotions = state.roster.promotions || [];
    for (const p of promotions || []) {
        if (!p?.name || isBlocked(p.name)) continue;
        const cid = slugifyClass(p.name);
        if (cid === state.activeClassId || state.roster.promotions.some(x => slugifyClass(x.name) === cid)) continue;
        state.roster.promotions.push({
            id: `prom_${cid}`,
            name: String(p.name).trim(),
            classId: cid,
            kind: 'promotion',
            condition: String(p.condition || `Master ${state.activeClassName} (100/100).`),
            brief: String(p.brief || ''),
            status: 'available',
            fromClassId: state.activeClassId,
        });
        added++;
    }

    for (const d of discoverables || []) {
        if (!d?.name || isBlocked(d.name)) continue;
        const cid = slugifyClass(d.name);
        if (cid === state.activeClassId || state.roster.discoverables.some(x => slugifyClass(x.name) === cid)) continue;
        state.roster.discoverables.push({
            id: `disc_${cid}`,
            name: String(d.name).trim(),
            classId: cid,
            kind: 'discoverable',
            condition: String(d.condition || ''),
            status: 'available',
        });
        added++;
    }

    for (const h of hybrids || []) {
        if (!h?.name || isBlocked(h.name)) continue;
        const cid = slugifyClass(h.name);
        if (cid === state.activeClassId || state.roster.hybrids.some(x => slugifyClass(x.name) === cid)) continue;
        state.roster.hybrids.push({
            id: `hyb_${cid}`,
            name: String(h.name).trim(),
            classId: cid,
            kind: 'hybrid',
            parents: Array.isArray(h.parents) ? h.parents.map(String) : [state.activeClassName],
            condition: String(h.condition || ''),
            status: 'available',
        });
        added++;
    }

    return { state, added };
}

function applySingleCharacterClassEvent(prevState, ev, {
    requireCapstone = false,
    allowLewdClasses = false,
    masterySpeed = 1,
    level = 1,
    codex = {},
    racesEnabled = false,
    evolutionsEnabled = false,
    transformationsEnabled = false,
    races = {},
    forms = {},
} = {}) {
    if (!ev || !ev.type) return { state: prevState, toasts: [] };
    let state = ensureLineageFields(deepClone(prevState));
    const toasts = [];

    // A classless character whose event names its class gets that class first.
    if ((ev.type === 'mastery_progress' || ev.type === 'mastery_achieved') && isClasslessState(state)
        && ev.className && !isPlaceholderClassName(ev.className)) {
        state = transitionClass(state, { targetName: ev.className, kind: 'base', codex }).state;
    }

    if (ev.type === 'mastery_progress') {
        return applyMasteryTick(state, ev.amount || CLASS_MASTERY_TICK_AMOUNTS.minor, {
            requireCapstone,
            reason: ev.reason,
            masterySpeed,
            narrativeCap: true,
            level,
            codex,
        });
    }
    if (ev.type === 'mastery_achieved') {
        return completeCapstoneTrial(state);
    }
    if (ev.type === 'forced_class_change' || ev.type === 'class_change') {
        const target = classChangeTarget(ev);
        if (!target) return { state, toasts };
        if (slugifyClass(target) === state.activeClassId) return { state, toasts };
        // A classless character (or one holding an unused "N/A") taking a class gets it as their base class.
        const first = isClasslessState(state);
        if (first) clearPlaceholderClass(state);
        const forced = ev.type === 'forced_class_change' && !first;
        return transitionClass(state, {
            targetName: target,
            kind: first ? 'base' : (forced ? 'forced' : 'discoverable'),
            forced,
            cause: ev.cause,
            codex,
        });
    }
    if (ev.type === 'class_reclaimed') {
        const unlocked = unlockReclaimClass(state, ev.className || ev.name);
        return transitionClass(unlocked.state, { targetName: ev.className || ev.name, kind: 'reequip', forced: false, codex });
    }
    if (ev.type === 'hybrid_formed') {
        return transitionClass(state, { targetName: ev.name, kind: 'hybrid', forced: false, codex });
    }
    if (ev.type === 'potential_hybrid') {
        const m = mergeDiscoveredOptions(state, { hybrids: [{ name: ev.name, parents: ev.parents, condition: ev.condition }], allowLewdClasses });
        if (m.added) toasts.push({ level: 'info', text: `Potential Hybrid discovered: ${ev.name}` });
        return { state: m.state, toasts };
    }
    if (ev.type === 'option_revealed') {
        if (!allowLewdClasses && LEWD_DISCOVERY_RE.test(ev.name || '')) return { state, toasts };
        const bucket = ev.kind === 'promotion' ? 'promotions' : ev.kind === 'hybrid' ? 'hybrids' : 'discoverables';
        const cid = slugifyClass(ev.name);
        if (!state.roster[bucket].some(x => slugifyClass(x.name) === cid)) {
            state.roster[bucket].push({ id: `${bucket}_${cid}`, name: ev.name, classId: cid, kind: ev.kind || 'discoverable', condition: ev.condition || '', status: 'available', fromClassId: state.activeClassId });
            toasts.push({ level: 'info', text: `Class option revealed: ${ev.name}` });
        }
        return { state, toasts };
    }
    if (ev.type === 'option_ready') {
        const cid = slugifyClass(ev.name);
        for (const bucket of ['promotions', 'hybrids', 'discoverables']) {
            const item = state.roster[bucket].find(x => slugifyClass(x.name) === cid);
            if (item) { item.status = 'ready'; item.gmReady = true; }
        }
        if (state.ambition && slugifyClass(state.ambition.targetName) === cid) {
            state.ambition.steps.forEach(s => {
                if (s.type === 'narrative') {
                    s.done = true;
                    resolveStepActiveHooks(s);
                }
            });
            state.ambition.status = 'ready';
        }
        toasts.push({ level: 'success', text: `Class option READY: ${ev.name}!` });
        return { state, toasts };
    }
    if (ev.type === 'option_lost') {
        const cid = slugifyClass(ev.name);
        for (const bucket of ['promotions', 'hybrids', 'discoverables']) {
            const item = state.roster[bucket].find(x => slugifyClass(x.name) === cid);
            if (item) { item.status = 'lost'; item.reason = ev.reason || ''; }
        }
        return { state, toasts };
    }
    if (ev.type === 'option_updated') {
        const cid = slugifyClass(ev.name);
        for (const bucket of ['promotions', 'hybrids', 'discoverables']) {
            const item = state.roster[bucket].find(x => slugifyClass(x.name) === cid);
            if (item && ev.condition) item.condition = ev.condition;
        }
        return { state, toasts };
    }
    if (ev.type === 'ambition_set') {
        state.ambition = {
            targetName: ev.targetName,
            targetClassId: slugifyClass(ev.targetName),
            kind: 'custom',
            steps: [
                { id: 's1', label: `Reach mastery milestone for ${ev.targetName}`, type: 'mechanical', done: false, hooks: [] },
                { id: 's2', label: `Fulfill the narrative trial for ${ev.targetName}`, type: 'narrative', done: false, hooks: [] },
            ],
            hooks: [],
            status: 'active',
        };
        toasts.push({ level: 'info', text: `Pinned Ambition: ${ev.targetName}` });
        return { state, toasts };
    }
    if (ev.type === 'ambition_cleared') {
        state.ambition = null;
        return { state, toasts };
    }
    if (ev.type === 'ambition_progress') {
        const res = advanceAmbitionStep(state, ev.milestone || '', { className: ev.targetName || '', stepId: ev.stepId || '' });
        if (res.ok) {
            toasts.push({ level: 'success', text: `Ambition progress: ${res.state.ambition?.targetName || ev.targetName}` });
        }
        return { state: res.state, toasts, ...res };
    }
    if (ev.type === 'ambition_hook') {
        const res = recordAmbitionHook(state, ev.summary || '', { className: ev.className || '', stepId: ev.stepId || '' });
        return { state: res.state, toasts: [], ...res };
    }
    if (ev.type === 'ambition_hook_closed') {
        const res = closeAmbitionHook(state, ev.summary || '', { className: ev.className || '', stepId: ev.stepId || '', reason: ev.reason || 'Closed' });
        return { state: res.state, toasts: [], ...res };
    }

    // ── Race / Evolution / Transformation / Lineage Events ──────────────────
    if (racesEnabled) {
        if (ev.type === 'race_set') return setCharacterRace(state, ev.raceName, { codexRaces: races });
        if (ev.type === 'bloodline_awakened') return awakenCharacterBloodline(state, { raceName: ev.raceName, reason: ev.reason });
        if (evolutionsEnabled && ev.type === 'race_evolution') return evolveCharacterRace(state, { newRace: ev.newRace, reason: ev.reason, codexRaces: races });
        if (transformationsEnabled && ev.type === 'forced_race_change') return applyForcedRaceChange(state, { newRace: ev.newRace, cause: ev.cause });
        if (transformationsEnabled && ev.type === 'race_reclaimed') return reclaimCharacterRace(state, ev.raceName, { reason: ev.reason });
        if (evolutionsEnabled && ev.type.startsWith('evolution_')) {
            const sub = ev.type.replace('evolution_', '');
            const status = sub === 'ready' ? 'ready' : sub === 'lost' ? 'lost' : 'available';
            const res = upsertEvolutionOption(state, { name: ev.name, condition: ev.condition, reason: ev.reason, status, gmReady: sub === 'ready' }, { allowLewdClasses });
            if (sub === 'revealed' && res.added) toasts.push({ level: 'info', text: `Evolution revealed: ${ev.name}` });
            if (sub === 'ready') toasts.push({ level: 'success', text: `Evolution READY: ${ev.name}!` });
            return { state: res.state, toasts };
        }
        if (transformationsEnabled && (ev.type === 'transformation_discovered' || ev.type === 'transformation_unlocked' || ev.type === 'transformation_lost')) {
            const sub = ev.type.replace('transformation_', '');
            const status = sub === 'unlocked' ? 'unlocked' : sub === 'lost' ? 'lost' : 'available';
            const res = upsertTransformationOption(state, { name: ev.name, condition: ev.condition, reason: ev.reason, status, gmReady: sub === 'unlocked' }, { allowLewdClasses });
            if (sub === 'discovered' && res.added) toasts.push({ level: 'info', text: `Transformation discovered: ${ev.name}` });
            if (sub === 'unlocked') toasts.push({ level: 'success', text: `Transformation unlocked: ${ev.name}!` });
            return { state: res.state, toasts };
        }
        if (transformationsEnabled && ev.type === 'transformation_active') return setActiveTransformationForm(state, ev.name, { forms });
        if (transformationsEnabled && ev.type === 'transformation_ended') return clearActiveTransformationForm(state);
        if (ev.type === 'lineage_ambition_set') return setLineageAmbition(state, { targetName: ev.targetName });
        if (ev.type === 'lineage_ambition_cleared') return clearLineageAmbition(state);
        if (ev.type === 'lineage_ambition_progress') {
            const res = advanceLineageAmbitionStep(state, ev.milestone || '', { className: ev.targetName || '', stepId: ev.stepId || '' });
            if (res.ok) toasts.push({ level: 'success', text: `Lineage Ambition progress: ${res.state.raceAmbition?.targetName || ev.targetName}` });
            return { state: res.state, toasts, ...res };
        }
        if (ev.type === 'lineage_hook') {
            const res = recordLineageHook(state, ev.summary || '', { className: ev.className || '', stepId: ev.stepId || '' });
            return { state: res.state, toasts: [], ...res };
        }
        if (ev.type === 'lineage_hook_closed') {
            const res = closeLineageHook(state, ev.summary || '', { className: ev.className || '', stepId: ev.stepId || '', reason: ev.reason || 'Closed' });
            return { state: res.state, toasts: [], ...res };
        }
    }

    return { state, toasts };
}

/**
 * Applies any class, ambition, hook, companion, or lineage event (from Clerk JSON or inline annotations).
 */
export function applyClassEvent(prevState, ev, opts = {}) {
    if (!ev || !ev.type) return { state: prevState, toasts: [] };
    const targetChar = String(ev.targetCharacter || '').trim();
    const pcName = String(opts.pcName || '').trim();
    const isPcTarget = !targetChar
        || (pcName && targetChar.toLowerCase() === pcName.toLowerCase())
        || /^(pc|player|user|you|\{\{user\}\})$/i.test(targetChar);

    if (isPcTarget) {
        return applySingleCharacterClassEvent(prevState, ev, opts);
    }

    if (!opts.trackCompanions) {
        return { state: deepClone(prevState), toasts: [], ok: false, skippedCompanion: true };
    }

    const ensured = ensureCompanionEntry(prevState, targetChar, { role: 'npc' });
    if (!ensured.companion) {
        return { state: ensured.state, toasts: [], ok: false };
    }
    if (ensured.companion.paused) {
        return { state: ensured.state, toasts: [], ok: false, paused: true };
    }

    const res = applySingleCharacterClassEvent(ensured.companion, ev, {
        ...opts,
        requireCapstone: false,
    });
    const nextState = ensured.state;
    nextState.companions[ensured.companion.id] = res.state;
    const prefixedToasts = (res.toasts || []).map(t => ({ ...t, text: `${ensured.companion.name} — ${t.text}` }));
    return { ...res, state: nextState, toasts: prefixedToasts };
}
