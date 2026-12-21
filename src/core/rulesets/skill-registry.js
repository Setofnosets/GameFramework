/**
 * Per-Chat Compile-Once Campaign Skill, Form & Passive Registry (Multihog v2 parity).
 * - Rich normalized SkillEntry & SkillForm schemas
 * - Trust-ranked merging (SOURCE_RANK / STATUS_RANK), lock protection, conflict tracking
 * - Deterministic intent classifier (never defaults unknown skills to fake 1d8 attacks)
 * - Auto-summarizer for hover/tap popovers & prompt injection
 * - AI Skill Compiler + Batch Intent Classifier prompts + deterministic offline fallback
 * - Sheet & Class Codex discovery/backfill + zero-LLM Built-in Passives
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';

export const SKILL_REGISTRY_VERSION = 2;
export const MAX_REGISTRY_SKILLS = 400;
export const MAX_REGISTRY_FORMS = 120;
export const MAX_REGISTRY_RACES = 80;

export const SKILL_TYPES = ['spell', 'ability', 'item', 'trait', 'technique', 'class-feature'];
export const SKILL_INTENTS = ['attack', 'heal', 'buff', 'special', 'utility', 'passive', 'noncombat', 'unknown'];

export const SOURCE_RANK = {
    inferred: 0,
    memo: 1,
    global: 2,
    fallback: 2,
    architect: 3,
    lorebook: 3,
    compiler: 4,
    resolver: 4,
    manual: 5,
};

export const STATUS_RANK = {
    inferred: 0,
    confirmed: 1,
    resolved: 2,
    conflict: 3,
};

export const BUILTIN_PASSIVES = {
    pack_tactics: {
        id: 'pack_tactics',
        name: 'Pack Tactics',
        trigger: 'hit',
        description: '+2 attack when an ally is adjacent to the target.',
        evaluate: (_unit, ctx) => (ctx.allyAdjacentToTarget ? { atkBonus: 2, note: 'Pack Tactics (+2 atk)' } : null),
    },
    regeneration: {
        id: 'regeneration',
        name: 'Regeneration',
        trigger: 'round-start',
        description: 'Restores 4 HP at the start of each round if conscious.',
        evaluate: (unit) => (unit.hp > 0 && unit.hp < unit.maxHp ? { heal: 4, note: 'Regeneration (+4 HP)' } : null),
    },
    brutal_strike: {
        id: 'brutal_strike',
        name: 'Brutal Strike',
        trigger: 'hit',
        description: '+2 damage on melee hits.',
        evaluate: (_unit, ctx) => (ctx.isMelee ? { dmgBonus: 2, note: 'Brutal Strike (+2 dmg)' } : null),
    },
    sneak_attack: {
        id: 'sneak_attack',
        name: 'Sneak Attack',
        trigger: 'hit',
        description: '+1d6 bonus damage when flanking or target is afflicted.',
        evaluate: (_unit, ctx) => ((ctx.allyAdjacentToTarget || ctx.targetHasStatus) ? { bonusDice: '1d6', note: 'Sneak Attack (+1d6)' } : null),
    },
    relentless: {
        id: 'relentless',
        name: 'Relentless',
        trigger: 'damaged',
        description: 'Once per battle, drop to 1 HP instead of 0.',
        evaluate: (unit) => (!unit._relentlessUsed && unit.hp <= 0 ? { preventDefeat: true, setHp: 1, markFlag: '_relentlessUsed', note: 'Relentless (survived at 1 HP)' } : null),
    },
    undead_fortitude: {
        id: 'undead_fortitude',
        name: 'Undead Fortitude',
        trigger: 'damaged',
        description: '+2 to Fortitude saves against instant defeat.',
        evaluate: () => ({ fortBonus: 2, note: 'Undead Fortitude' }),
    },
};

export function slugifySkill(name) {
    return String(name || 'skill')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || 'skill';
}

/**
 * Deterministic Skill Intent Classifier: never defaults unknown skills to fake 1d8 attacks.
 */
export function classifySkillIntent(skill = {}) {
    if (skill.intent && SKILL_INTENTS.includes(skill.intent) && skill.intent !== 'unknown') {
        return skill.intent;
    }
    const m = skill.mechanics || {};
    if (m.passive || skill.category === 'Passive') return 'passive';
    if (m.noncombat || skill.noncombat || skill.category === 'Noncombat') return 'noncombat';
    if (m.utility || skill.category === 'Utility') return 'utility';
    const text = `${skill.name || ''} ${skill.brief || ''} ${skill.description || ''} ${skill.effectSummary || ''}`.toLowerCase();
    if (/^\s*passive\s*:|\bpassive\b/.test(text)) return 'passive';
    if (/^\s*(noncombat|social)\s*:|\bnoncombat\b|\bcraft\b|\bdiplomacy\b|\bcook\b|\bforage\b/.test(text)) return 'noncombat';
    if (skill.heal || m.heal || /\bheal\b|\bmend\b|\bcure\b|\brestore\b|\bbenediction\b/.test(text)) return 'heal';
    if (skill.damage || m.damage || skill.willpowerDamage || m.willpowerDamage || /\bstrike\b|\bbolt\b|\bblast\b|\bslash\b|\bcone\b|\bfireball\b|\bcleave\b|\bambush\b/.test(text)) return 'attack';
    if (m.acBonus || m.attackBonus || m.damageBonus || m.damageReduction || /\bbuff\b|\bshield\b|\bward\b|\bhaste\b|\baura\b|\bbulwark\b|\baegis\b/.test(text)) return 'buff';
    if (/\bteleport\b|\binvisib\b|\bdetect\b|\blight\b|\bshadowstep\b|\bevasion\b/.test(text)) return 'utility';
    return 'special';
}

export function summarizeSkillEffect(entry = {}) {
    if (entry.effectSummary && String(entry.effectSummary).trim()) {
        return String(entry.effectSummary).trim().slice(0, 300);
    }
    if (entry.effect && String(entry.effect).trim()) {
        return String(entry.effect).trim().slice(0, 300);
    }
    const m = entry.mechanics || {};
    const parts = [];
    if (m.passive) parts.push('Passive');
    else if (m.bonusAction) parts.push('Bonus Action');
    if (m.damage || entry.damage) parts.push(`Dmg ${m.damage || entry.damage}`);
    if (m.willpowerDamage || entry.willpowerDamage) parts.push(`WP Dmg ${m.willpowerDamage || entry.willpowerDamage}`);
    if (m.heal || entry.heal) parts.push(`Heal ${m.heal || entry.heal}`);
    if (m.acBonus) parts.push(`AC ${m.acBonus >= 0 ? '+' : ''}${m.acBonus}`);
    if (m.attackBonus) parts.push(`Atk ${m.attackBonus >= 0 ? '+' : ''}${m.attackBonus}`);
    if (m.damageBonus) parts.push(`Dmg ${m.damageBonus >= 0 ? '+' : ''}${m.damageBonus}`);
    if (m.damageReduction) parts.push(`DR ${m.damageReduction}`);
    const area = m.area || entry.area;
    if (area?.shape) parts.push(`${area.shape}${area.radius ? ` r${area.radius}` : area.length ? ` ${area.length}` : ''}`);
    const saveObj = entry.check?.type === 'save' ? entry.check : entry.save;
    if (saveObj?.ability || saveObj?.save) {
        const ab = String(saveObj.ability || saveObj.save).toUpperCase();
        parts.push(`${ab} Save${saveObj.dc ? ` DC ${saveObj.dc}` : ''}${saveObj.halfOnSave ? ' (half)' : ''}`);
    }
    if (m.maxUses) parts.push(`${m.maxUses}/enc`);
    else if (entry.cost?.slotLevel) parts.push(`L${entry.cost.slotLevel} slot`);
    else if (entry.cost?.uses) parts.push(`${entry.cost.uses} uses`);
    if (m.trigger?.event) parts.push(`Trigger: ${m.trigger.event}`);
    return parts.join(' • ').slice(0, 300);
}

export function normalizeSkillEntry(raw = {}, now = Date.now()) {
    const name = String(raw.name || 'Unnamed Skill').trim().slice(0, 80);
    const id = String(raw.id || slugifySkill(name));
    const intent = classifySkillIntent(raw);
    const isPassive = Boolean(raw.mechanics?.passive || intent === 'passive');
    const isUtility = Boolean(raw.mechanics?.utility || intent === 'utility');
    const isNoncombat = Boolean(raw.mechanics?.noncombat || raw.noncombat || intent === 'noncombat');

    const rawMech = raw.mechanics || {};
    const area = rawMech.area || raw.area || null;
    const damage = (isPassive || isUtility || isNoncombat) ? '' : String(rawMech.damage ?? raw.damage ?? '').slice(0, 40);
    const wpDmg = (isPassive || isUtility || isNoncombat) ? '' : String(rawMech.willpowerDamage ?? raw.willpowerDamage ?? '').slice(0, 40);
    const heal = String(rawMech.heal ?? raw.heal ?? '').slice(0, 40);
    const maxUses = (isPassive || rawMech.unlimited) ? 0 : (rawMech.maxUses ?? raw.maxUses ?? raw.cost?.uses ?? null);

    const check = raw.check && typeof raw.check === 'object'
        ? {
            type: ['attack', 'save', 'none'].includes(raw.check.type) ? raw.check.type : 'none',
            save: String(raw.check.save || raw.check.ability || '').toLowerCase(),
            dc: raw.check.dc != null ? Number(raw.check.dc) : null,
            halfOnSave: Boolean(raw.check.halfOnSave),
        }
        : raw.save
            ? {
                type: 'save',
                save: String(raw.save.ability || raw.save.save || '').toLowerCase(),
                dc: raw.save.dc != null ? Number(raw.save.dc) : null,
                halfOnSave: Boolean(raw.save.halfOnSave),
            }
            : { type: damage ? 'attack' : 'none', save: '', dc: null, halfOnSave: false };

    const mechanics = {
        kind: (isPassive || isUtility || isNoncombat) ? 'special' : (['attack', 'heal', 'buff', 'special'].includes(rawMech.kind) ? rawMech.kind : (intent === 'heal' ? 'heal' : intent === 'buff' ? 'buff' : intent === 'attack' ? 'attack' : 'special')),
        resource: ['hp', 'willpower', 'both'].includes(rawMech.resource) ? rawMech.resource : (wpDmg && damage ? 'both' : wpDmg ? 'willpower' : 'hp'),
        target: ['enemy', 'ally', 'self', 'any'].includes(rawMech.target) ? rawMech.target : (intent === 'heal' || intent === 'buff' ? 'ally' : 'enemy'),
        range: rawMech.range != null ? Math.max(0, Math.min(24, Number(rawMech.range))) : (raw.range != null ? Number(raw.range) : null),
        area: area ? deepClone(area) : null,
        damage,
        willpowerDamage: wpDmg,
        willpowerOutcome: ['defeat', 'flee', 'switch_side', 'incapacitate', 'surrender'].includes(rawMech.willpowerOutcome) ? rawMech.willpowerOutcome : 'defeat',
        heal,
        acBonus: Number(rawMech.acBonus || 0),
        attackBonus: Number(rawMech.attackBonus ?? raw.atkBonus ?? 0),
        damageBonus: Number(rawMech.damageBonus || 0),
        damageReduction: Math.max(0, Number(rawMech.damageReduction || 0)),
        rounds: Math.max(1, Math.min(10, Number(rawMech.rounds || 2))),
        bonusAction: Boolean(rawMech.bonusAction),
        save: check.save,
        maxUses: maxUses != null ? Math.max(0, Math.min(99, Number(maxUses))) : null,
        unlimited: Boolean(rawMech.unlimited),
        passive: isPassive,
        utility: isUtility,
        noncombat: isNoncombat,
        trigger: isPassive && rawMech.trigger ? deepClone(rawMech.trigger) : null,
        scale: rawMech.scale ? deepClone(rawMech.scale) : null,
        condition: rawMech.condition ? deepClone(rawMech.condition) : null,
        effectTemplate: Array.isArray(rawMech.effectTemplate) ? deepClone(rawMech.effectTemplate.slice(0, 16)) : [],
    };

    const brief = String(raw.brief ?? raw.description ?? '').trim().slice(0, 400);
    const entry = {
        id,
        name,
        aliases: [...new Set((raw.aliases || []).map(a => String(a).trim()).filter(Boolean))].slice(0, 16),
        type: SKILL_TYPES.includes(raw.type) ? raw.type : (raw.cost?.slotLevel ? 'spell' : 'ability'),
        brief,
        description: brief,
        effectSummary: '',
        tags: [...new Set((raw.tags || []).map(t => String(t).trim().slice(0, 40)).filter(Boolean))].slice(0, 24),
        owners: Array.isArray(raw.owners) ? deepClone(raw.owners.slice(0, 32)) : [],
        intent,
        intentSource: String(raw.intentSource || ''),
        noncombat: isNoncombat,
        source: raw.source in SOURCE_RANK ? raw.source : 'inferred',
        status: raw.status in STATUS_RANK ? raw.status : (mechanics.effectTemplate.length || damage || heal ? 'resolved' : 'inferred'),
        locked: Boolean(raw.locked),
        conflicts: Array.isArray(raw.conflicts) ? deepClone(raw.conflicts.slice(-10)) : [],
        check,
        mechanics,
        // Combat engine flat compatibility mirrors
        range: mechanics.range ?? 1,
        area: mechanics.area,
        damage: mechanics.damage || undefined,
        willpowerDamage: mechanics.willpowerDamage || undefined,
        heal: mechanics.heal || undefined,
        atkBonus: mechanics.attackBonus || undefined,
        save: check.type === 'save' ? { ability: check.save || 'ref', dc: check.dc || 13, halfOnSave: check.halfOnSave, conditionOnFail: raw.save?.conditionOnFail } : undefined,
        cost: raw.cost ? deepClone(raw.cost) : (mechanics.maxUses ? { uses: mechanics.maxUses } : undefined),
        resolutionCount: Number(raw.resolutionCount || 0),
        firstSeenAt: Number(raw.firstSeenAt || now),
        lastSeenAt: Number(raw.lastSeenAt || now),
        resolvedAt: raw.resolvedAt ? Number(raw.resolvedAt) : null,
        updatedAt: now,
    };

    entry.effectSummary = summarizeSkillEffect({
        ...entry,
        effectSummary: raw.effectSummary,
        effect: raw.effect,
    });
    entry.effect = entry.effectSummary;
    return entry;
}

export const FORM_DURATION_MODES = ['toggle', 'combat', 'rounds'];

/**
 * How long a transformation lasts:
 * - toggle: entered and left at will (in or out of combat); the form persists after a fight.
 * - combat: lasts until the fight ends (or the character reverts).
 * - rounds: lasts a set number of rounds, then reverts.
 * Forms saved before modes existed default to toggle, matching how they behaved.
 */
export function normalizeFormDuration(raw) {
    const d = raw && typeof raw === 'object' ? raw : {};
    const mode = FORM_DURATION_MODES.includes(d.mode) ? d.mode : 'toggle';
    const rounds = Math.max(1, Math.min(20, Math.round(Number(d.rounds) || 3)));
    return { mode, rounds, permanent: mode === 'toggle' };
}

export function describeFormDuration(duration) {
    const d = normalizeFormDuration(duration);
    if (d.mode === 'combat') return 'Combat only';
    if (d.mode === 'rounds') return `${d.rounds} rounds`;
    return 'At will';
}

export function normalizeSkillForm(raw = {}, now = Date.now()) {
    const name = String(raw.name || 'Unnamed Form').trim().slice(0, 80);
    const id = String(raw.id || slugifySkill(name));
    return {
        id,
        name,
        aliases: [...new Set((raw.aliases || []).map(a => String(a).trim()).filter(Boolean))].slice(0, 12),
        classLabel: String(raw.classLabel || 'Form'),
        brief: String(raw.brief || raw.description || '').trim().slice(0, 400),
        condition: String(raw.condition || '').trim().slice(0, 240),
        lewdCompatible: Boolean(raw.lewdCompatible),
        compiled: Boolean(raw.compiled ?? (raw.source === 'compiler' || raw.source === 'manual')),
        tags: [...new Set((raw.tags || []).map(t => String(t).trim().slice(0, 40)).filter(Boolean))].slice(0, 16),
        statNotes: String(raw.statNotes || '').trim().slice(0, 240),
        maxHp: Number(raw.maxHp ?? raw.hp ?? 25),
        hp: Number(raw.hp ?? raw.maxHp ?? 25),
        maxWillpower: Number(raw.maxWillpower ?? raw.willpower ?? 20),
        willpower: Number(raw.willpower ?? raw.maxWillpower ?? 20),
        ac: Number(raw.ac ?? 13),
        attackBonus: Number(raw.attackBonus ?? 4),
        damage: String(raw.damage || '1d8+3'),
        damageType: String(raw.damageType || 'physical'),
        speed: Number(raw.speed ?? 6),
        notes: String(raw.notes || '').slice(0, 300),
        replaceSkills: Boolean(raw.replaceSkills),
        skills: Array.isArray(raw.skills) ? deepClone(raw.skills) : [],
        duration: normalizeFormDuration(raw.duration),
        source: raw.source in SOURCE_RANK ? raw.source : 'compiler',
        status: raw.status in STATUS_RANK ? raw.status : 'resolved',
        incomplete: Boolean(raw.incomplete),
        locked: Boolean(raw.locked),
        owners: Array.isArray(raw.owners) ? deepClone(raw.owners) : [],
        updatedAt: now,
    };
}

export function normalizeSkillRace(raw = {}, now = Date.now()) {
    const name = String(raw.name || 'Unnamed Race').trim().slice(0, 80);
    const id = String(raw.id || slugifySkill(name));
    const kind = ['base', 'evolution', 'forced', 'hybrid'].includes(raw.kind) ? raw.kind : 'base';
    const rawTraits = raw.traits && typeof raw.traits === 'object' ? raw.traits : {};
    const innateSkills = Array.isArray(raw.innateSkills)
        ? raw.innateSkills.filter(Boolean).slice(0, 6).map((sk, idx) => {
            if (typeof sk === 'string') {
                return { id: `${id}_innate_${idx + 1}`, name: sk.trim(), type: 'trait', category: 'Passive', passive: true, description: '', effect: '', sourceRaceId: id };
            }
            return {
                id: String(sk.id || slugifySkill(sk.name || `${id}_innate_${idx + 1}`)),
                name: String(sk.name || `Innate Trait ${idx + 1}`).trim().slice(0, 80),
                type: SKILL_TYPES.includes(sk.type) ? sk.type : (sk.passive ? 'trait' : 'ability'),
                category: String(sk.category || (sk.passive ? 'Passive' : 'Active')),
                passive: Boolean(sk.passive ?? (sk.category === 'Passive' || sk.type === 'trait')),
                description: String(sk.description || sk.brief || '').trim().slice(0, 320),
                effect: String(sk.effect || sk.effectSummary || '').trim().slice(0, 320),
                ...(sk.maxUses ? { uses: Number(sk.uses ?? sk.maxUses), maxUses: Number(sk.maxUses) } : {}),
                sourceRaceId: id,
            };
        })
        : [];
    const bonus = raw.bonus && raw.bonus.target
        ? {
            type: raw.bonus.type === 'save' ? 'save' : 'skill',
            target: String(raw.bonus.target).trim(),
            value: 1,
        }
        : null;
    const rawAwakened = raw.awakened && typeof raw.awakened === 'object' ? raw.awakened : null;
    const awakened = rawAwakened && rawAwakened.skill
        ? {
            minLevel: Math.max(1, Math.min(20, Number(rawAwakened.minLevel || 5))),
            awakeningTrigger: String(rawAwakened.awakeningTrigger || '').trim().slice(0, 240),
            skill: typeof rawAwakened.skill === 'string'
                ? { id: `${id}_awakened`, name: rawAwakened.skill.trim(), type: 'ability', category: 'Active', description: '', effect: '', sourceRaceId: id, awakened: true }
                : {
                    id: String(rawAwakened.skill.id || slugifySkill(rawAwakened.skill.name || `${id}_awakened`)),
                    name: String(rawAwakened.skill.name || `${name} Awakening`).trim().slice(0, 80),
                    type: SKILL_TYPES.includes(rawAwakened.skill.type) ? rawAwakened.skill.type : 'ability',
                    category: String(rawAwakened.skill.category || 'Active'),
                    passive: Boolean(rawAwakened.skill.passive),
                    description: String(rawAwakened.skill.description || rawAwakened.skill.brief || '').trim().slice(0, 320),
                    effect: String(rawAwakened.skill.effect || rawAwakened.skill.effectSummary || '').trim().slice(0, 320),
                    ...(rawAwakened.skill.maxUses ? { uses: Number(rawAwakened.skill.uses ?? rawAwakened.skill.maxUses), maxUses: Number(rawAwakened.skill.maxUses) } : {}),
                    sourceRaceId: id,
                    awakened: true,
                },
        }
        : null;
    const evolutionSeeds = Array.isArray(raw.evolutionSeeds)
        ? raw.evolutionSeeds.filter(e => e?.name).slice(0, 4).map(e => ({
            name: String(e.name).trim().slice(0, 80),
            condition: String(e.condition || '').trim().slice(0, 240),
            brief: String(e.brief || '').trim().slice(0, 240),
        }))
        : [];
    const skillIds = [...new Set([
        ...innateSkills.map(s => s.name),
        ...(awakened?.skill?.name ? [awakened.skill.name] : []),
        ...(Array.isArray(raw.skillIds) ? raw.skillIds.map(String) : []),
    ])];
    return {
        id,
        name,
        brief: String(raw.brief || '').trim().slice(0, 400),
        kind,
        parents: Array.isArray(raw.parents) ? [...new Set(raw.parents.map(p => String(p).trim()).filter(Boolean))].slice(0, 6) : [],
        lewdCompatible: Boolean(raw.lewdCompatible),
        traits: {
            summary: String(rawTraits.summary || '').trim().slice(0, 300),
            affinities: Array.isArray(rawTraits.affinities) ? [...new Set(rawTraits.affinities.map(a => String(a).trim()).filter(Boolean))].slice(0, 8) : [],
            weaknesses: Array.isArray(rawTraits.weaknesses) ? [...new Set(rawTraits.weaknesses.map(w => String(w).trim()).filter(Boolean))].slice(0, 8) : [],
        },
        innateSkills,
        bonus,
        awakened,
        evolutionSeeds,
        compiled: Boolean(raw.compiled ?? (raw.source === 'compiler' || raw.source === 'manual')),
        locked: Boolean(raw.locked),
        tags: [...new Set((raw.tags || []).map(t => String(t).trim().slice(0, 40)).filter(Boolean))].slice(0, 16),
        skillIds,
        source: raw.source in SOURCE_RANK ? raw.source : 'fallback',
        owners: Array.isArray(raw.owners) ? deepClone(raw.owners.slice(0, 32)) : [],
        updatedAt: now,
    };
}

/**
 * Trust-ranked merge protecting locked entries and recording effectTemplate conflicts.
 */
export function mergeSkillEntry(existing, incomingRaw, { force = false, now = Date.now() } = {}) {
    const incoming = normalizeSkillEntry(incomingRaw, now);
    if (!existing) return incoming;
    const prev = normalizeSkillEntry(existing, now);

    if (prev.locked && !force) {
        return {
            ...prev,
            owners: mergeOwners(prev.owners, incoming.owners),
            lastSeenAt: now,
        };
    }

    const prevRank = SOURCE_RANK[prev.source] ?? 0;
    const incRank = SOURCE_RANK[incoming.source] ?? 0;
    const prevStatusRank = STATUS_RANK[prev.status] ?? 0;
    const incStatusRank = STATUS_RANK[incoming.status] ?? 0;

    // Detect effectTemplate conflicts when two resolved entries disagree
    const conflicts = [...(prev.conflicts || [])];
    if (
        !force
        && prev.mechanics?.effectTemplate?.length
        && incoming.mechanics?.effectTemplate?.length
        && JSON.stringify(prev.mechanics.effectTemplate) !== JSON.stringify(incoming.mechanics.effectTemplate)
    ) {
        conflicts.push({
            field: 'effectTemplate',
            existing: prev.effectSummary,
            incoming: incoming.effectSummary,
            at: now,
        });
    }

    if (!force && incRank < prevRank && incStatusRank <= prevStatusRank) {
        return {
            ...prev,
            owners: mergeOwners(prev.owners, incoming.owners),
            aliases: [...new Set([...prev.aliases, ...incoming.aliases])].slice(0, 16),
            conflicts: conflicts.slice(-10),
            lastSeenAt: now,
        };
    }

    const merged = normalizeSkillEntry({
        ...prev,
        ...incoming,
        id: prev.id,
        brief: incoming.brief || prev.brief,
        effectSummary: incoming.effectSummary || prev.effectSummary,
        aliases: [...new Set([...prev.aliases, ...incoming.aliases])].slice(0, 16),
        tags: [...new Set([...prev.tags, ...incoming.tags])].slice(0, 24),
        owners: mergeOwners(prev.owners, incoming.owners),
        locked: force ? Boolean(incomingRaw.locked ?? prev.locked) : prev.locked,
        conflicts: conflicts.slice(-10),
        firstSeenAt: prev.firstSeenAt || now,
        lastSeenAt: now,
        resolutionCount: (prev.resolutionCount || 0) + (incoming.status === 'resolved' ? 1 : 0),
        resolvedAt: incoming.status === 'resolved' ? now : prev.resolvedAt,
    }, now);

    return merged;
}

function mergeOwners(a = [], b = []) {
    const map = new Map();
    for (const o of [...a, ...b]) {
        if (!o?.name) continue;
        map.set(`${o.type || 'character'}:${o.name.toLowerCase()}`, { type: o.type || 'character', name: o.name });
    }
    return [...map.values()].slice(0, 32);
}

export const STARTER_SKILLS = {
    power_strike: normalizeSkillEntry({
        id: 'power_strike',
        name: 'Power Strike',
        type: 'technique',
        brief: 'Channel full weight into a single devastating melee blow.',
        effectSummary: 'Melee Attack (2/enc): 2d8+4 damage with +4 attack bonus.',
        intent: 'attack',
        source: 'global',
        status: 'resolved',
        range: 1,
        damage: '2d8+4',
        atkBonus: 4,
        cost: { uses: 2 },
    }, 0),
    frost_cone: normalizeSkillEntry({
        id: 'frost_cone',
        name: 'Frost Cone',
        type: 'spell',
        brief: 'Unleash a biting fan of freezing sleet across a cone.',
        effectSummary: 'Cone (L1 slot): 3d6 cold damage, Ref DC 14 (half), inflicts Chilled.',
        intent: 'attack',
        source: 'global',
        status: 'resolved',
        range: 4,
        area: { shape: 'cone', length: 3 },
        damage: '3d6',
        save: { ability: 'ref', dc: 14, halfOnSave: true, conditionOnFail: 'chilled' },
        cost: { slotLevel: 1 },
    }, 0),
    lightning_line: normalizeSkillEntry({
        id: 'lightning_line',
        name: 'Lightning Bolt',
        type: 'spell',
        brief: 'Hurl a crackling lance of high-voltage lightning in a line.',
        effectSummary: 'Line (L2 slot): 4d6 lightning damage, Ref DC 15 (half).',
        intent: 'attack',
        source: 'global',
        status: 'resolved',
        range: 6,
        area: { shape: 'line', length: 5, width: 1 },
        damage: '4d6',
        save: { ability: 'ref', dc: 15, halfOnSave: true },
        cost: { slotLevel: 2 },
    }, 0),
    fireball: normalizeSkillEntry({
        id: 'fireball',
        name: 'Fireball',
        type: 'spell',
        brief: 'Detonate a roaring sphere of arcane flame at range.',
        effectSummary: 'Burst r2 (L3 slot): 5d6 fire damage, Ref DC 15 (half).',
        intent: 'attack',
        source: 'global',
        status: 'resolved',
        range: 6,
        area: { shape: 'burst', radius: 2 },
        damage: '5d6',
        save: { ability: 'ref', dc: 15, halfOnSave: true },
        cost: { slotLevel: 3 },
    }, 0),
    mend_wounds: normalizeSkillEntry({
        id: 'mend_wounds',
        name: 'Mend Wounds',
        type: 'spell',
        brief: 'Channel restorative vitality to knit torn flesh.',
        effectSummary: 'Heal (L1 slot): Restore 2d8+3 HP within range 3.',
        intent: 'heal',
        source: 'global',
        status: 'resolved',
        range: 3,
        heal: '2d8+3',
        cost: { slotLevel: 1 },
    }, 0),
    war_cry: normalizeSkillEntry({
        id: 'war_cry',
        name: 'Intimidating War Cry',
        type: 'ability',
        brief: 'Release a bone-rattling battle cry that shakes enemy resolve.',
        effectSummary: 'Burst r2 (1/enc): 2d6+2 Willpower damage, Will DC 14, inflicts Frightened.',
        intent: 'attack',
        source: 'global',
        status: 'resolved',
        range: 3,
        area: { shape: 'burst', radius: 2 },
        willpowerDamage: '2d6+2',
        save: { ability: 'will', dc: 14, halfOnSave: true, conditionOnFail: 'frightened' },
        cost: { uses: 1 },
    }, 0),
};

export function createEmptyRegistry() {
    return {
        version: SKILL_REGISTRY_VERSION,
        skills: deepClone(STARTER_SKILLS),
        forms: {},
        races: {},
        classes: {},
        updatedAt: Date.now(),
    };
}

export function findSkillRace(registry, nameOrId) {
    const raw = String(nameOrId || '').trim();
    if (!raw || !registry?.races) return null;
    const id = slugifySkill(raw);
    if (registry.races[id]) return registry.races[id];
    const lower = raw.toLowerCase();
    return Object.values(registry.races).find(r => r && String(r.name || '').toLowerCase() === lower) || null;
}

export function upsertSkillRace(registry, def = {}, { force = false } = {}) {
    const next = deepClone(registry || createEmptyRegistry());
    next.races = next.races || {};
    const norm = normalizeSkillRace(def);
    if (!norm.name) return next;
    const prev = next.races[norm.id];
    if (prev?.locked && !force) {
        next.races[norm.id] = { ...prev, owners: mergeOwners(prev.owners, norm.owners), updatedAt: Date.now() };
        return next;
    }
    if (prev && !force && prev.compiled && prev.source === 'compiler' && !norm.compiled) {
        next.races[norm.id] = { ...prev, owners: mergeOwners(prev.owners, norm.owners), updatedAt: Date.now() };
        return next;
    }
    next.races[norm.id] = {
        ...norm,
        owners: mergeOwners(prev?.owners, norm.owners),
        locked: force ? Boolean(def.locked ?? prev?.locked) : Boolean(prev?.locked || norm.locked),
    };
    const keys = Object.keys(next.races);
    if (keys.length > MAX_REGISTRY_RACES) {
        const prunable = keys.map(k => next.races[k]).filter(r => !r.locked).sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
        while (Object.keys(next.races).length > MAX_REGISTRY_RACES && prunable.length) {
            delete next.races[prunable.shift().id];
        }
    }
    next.updatedAt = Date.now();
    return next;
}

export function deleteSkillRace(registry, raceId) {
    const next = deepClone(registry || createEmptyRegistry());
    if (next.races && raceId && next.races[raceId]) {
        delete next.races[raceId];
        next.updatedAt = Date.now();
    }
    return next;
}

export function findSkillForm(registry, nameOrId) {
    const raw = String(nameOrId || '').trim();
    if (!raw || !registry?.forms) return null;
    const id = slugifySkill(raw);
    if (registry.forms[id]) return registry.forms[id];
    const lower = raw.toLowerCase();
    return Object.values(registry.forms).find(f =>
        f && (String(f.name || '').toLowerCase() === lower || (f.aliases || []).some(a => a.toLowerCase() === lower))
    ) || null;
}

export function upsertSkillForm(registry, def = {}, { force = false } = {}) {
    const next = deepClone(registry || createEmptyRegistry());
    next.forms = next.forms || {};
    const norm = normalizeSkillForm(def);
    if (!norm.name) return next;
    const prev = next.forms[norm.id];
    if (prev?.locked && !force) {
        next.forms[norm.id] = { ...prev, owners: mergeOwners(prev.owners, norm.owners), updatedAt: Date.now() };
        return next;
    }
    next.forms[norm.id] = {
        ...norm,
        owners: mergeOwners(prev?.owners, norm.owners),
        locked: force ? Boolean(def.locked ?? prev?.locked) : Boolean(prev?.locked || norm.locked),
    };
    const keys = Object.keys(next.forms);
    if (keys.length > MAX_REGISTRY_FORMS) {
        const prunable = keys.map(k => next.forms[k]).filter(f => !f.locked).sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
        while (Object.keys(next.forms).length > MAX_REGISTRY_FORMS && prunable.length) {
            delete next.forms[prunable.shift().id];
        }
    }
    next.updatedAt = Date.now();
    return next;
}

/**
 * Registers every skill of a transformation form as its own registry entry owned by that form,
 * so a shapeshifter's form-specific abilities exist (and can be compiled) before the form is used.
 */
export function registerFormSkills(registry, form = {}) {
    let next = registry;
    const formName = String(form?.name || form?.id || 'Form');
    for (const sk of form?.skills || []) {
        const name = typeof sk === 'string' ? sk : sk?.name;
        if (!name) continue;
        const obj = typeof sk === 'object' ? sk : {};
        next = registerSkill(next, {
            name,
            type: obj.type && SKILL_TYPES.includes(obj.type) ? obj.type : 'ability',
            brief: obj.description || obj.brief || '',
            effectSummary: obj.effect || obj.effectSummary || '',
            category: obj.category || 'Active',
            ...(obj.mechanics ? { mechanics: obj.mechanics } : {}),
            ...(obj.maxUses != null ? { maxUses: obj.maxUses } : {}),
            source: obj.mechanics ? 'compiler' : 'inferred',
            status: obj.effect || obj.mechanics ? 'confirmed' : 'inferred',
            owners: [{ type: 'form', name: formName }],
            tags: [formName],
        }, { force: false });
    }
    return next;
}

export function registerSkill(registry, def = {}, { force = false } = {}) {
    const next = deepClone(registry || createEmptyRegistry());
    const name = String(def.name || '').trim();
    if (!name) return next;
    const id = String(def.id || slugifySkill(name));
    next.skills = next.skills || {};
    next.skills[id] = mergeSkillEntry(next.skills[id], { ...def, id, name }, { force });
    next.updatedAt = Date.now();

    // Cap enforcement: prune oldest unlocked inferred skills without effectTemplate
    const keys = Object.keys(next.skills);
    if (keys.length > MAX_REGISTRY_SKILLS) {
        const prunable = keys
            .map(k => next.skills[k])
            .filter(s => !s.locked && s.source === 'inferred' && !(s.mechanics?.effectTemplate?.length))
            .sort((a, b) => (a.lastSeenAt || 0) - (b.lastSeenAt || 0));
        while (Object.keys(next.skills).length > MAX_REGISTRY_SKILLS && prunable.length) {
            const victim = prunable.shift();
            delete next.skills[victim.id];
        }
    }
    return next;
}

export function clearResolvedRecipes(registry) {
    const next = deepClone(registry || createEmptyRegistry());
    for (const sk of Object.values(next.skills || {})) {
        if (sk.locked || sk.source === 'global') continue;
        if (sk.status === 'resolved' || sk.status === 'conflict') {
            sk.status = 'inferred';
            if (sk.mechanics) sk.mechanics.effectTemplate = [];
            sk.resolvedAt = null;
        }
    }
    next.forms = {};
    next.updatedAt = Date.now();
    return next;
}

/**
 * Discovers abilities, spells, traits, and class unlock skills from RPG Sheet + Class Codex
 * into candidate skill definitions ready for backfill into the Campaign Skill Registry.
 */
export function collectSkillsFromSheetAndCodex(rpgState = {}, classCodex = {}) {
    const found = [];
    const pcName = rpgState?.pc?.name || 'Hero';

    const harvestUnit = (unit, ownerName) => {
        if (!unit) return;
        for (const ab of unit.abilities || []) {
            if (!ab?.name) continue;
            found.push({
                name: ab.name,
                type: ab.sourceClassId ? 'class-feature' : 'ability',
                brief: ab.description || '',
                effectSummary: ab.effect || '',
                category: ab.category || 'Active',
                source: ab.effect ? 'confirmed' === 'confirmed' ? 'memo' : 'inferred' : 'inferred',
                status: ab.effect ? 'confirmed' : 'inferred',
                maxUses: ab.maxUses ?? null,
                owners: [{ type: 'character', name: ownerName }],
            });
        }
        for (const c of unit.cantrips || []) {
            const name = typeof c === 'string' ? c : c?.name;
            if (!name) continue;
            found.push({
                name,
                type: 'spell',
                brief: typeof c === 'object' ? (c.description || '') : '',
                effectSummary: typeof c === 'object' ? (c.effect || '') : '',
                mechanics: { unlimited: true },
                source: 'memo',
                status: (typeof c === 'object' && c.effect) ? 'confirmed' : 'inferred',
                owners: [{ type: 'character', name: ownerName }],
            });
        }
        for (const [lvl, pool] of Object.entries(unit.spellSlots || {})) {
            for (const sp of pool?.spells || []) {
                const name = typeof sp === 'string' ? sp : sp?.name;
                if (!name) continue;
                found.push({
                    name,
                    type: 'spell',
                    brief: typeof sp === 'object' ? (sp.description || '') : '',
                    effectSummary: typeof sp === 'object' ? (sp.effect || '') : '',
                    cost: { slotLevel: Number(lvl) || 1 },
                    source: 'memo',
                    status: (typeof sp === 'object' && sp.effect) ? 'confirmed' : 'inferred',
                    owners: [{ type: 'character', name: ownerName }],
                });
            }
        }
        for (const tr of unit.traits || []) {
            const name = typeof tr === 'string' ? tr : tr?.name;
            if (!name) continue;
            found.push({
                name,
                type: 'trait',
                intent: 'passive',
                brief: typeof tr === 'object' ? (tr.description || '') : '',
                effectSummary: typeof tr === 'object' ? (tr.effect || '') : '',
                mechanics: { passive: true },
                source: 'memo',
                status: (typeof tr === 'object' && tr.effect) ? 'confirmed' : 'inferred',
                owners: [{ type: 'character', name: ownerName }],
            });
        }
    };

    harvestUnit(rpgState?.pc, pcName);
    for (const ally of Object.values(rpgState?.party || {})) {
        harvestUnit(ally, ally.name || 'Ally');
    }

    for (const card of Object.values(classCodex || {})) {
        if (!card?.unlocks) continue;
        for (const unlock of Object.values(card.unlocks)) {
            const sk = unlock?.skill;
            if (!sk?.name) continue;
            found.push({
                name: sk.name,
                type: 'class-feature',
                brief: sk.description || '',
                effectSummary: sk.effect || '',
                category: sk.category || 'Active',
                maxUses: sk.maxUses ?? null,
                source: card.source === 'compiler' ? 'compiler' : 'fallback',
                status: sk.effect ? 'confirmed' : 'inferred',
                owners: [{ type: 'class', name: card.name }],
                tags: [card.name],
            });
        }
    }

    return found;
}

/**
 * Deterministic offline fallback skill compiler so compiling never fails without LLM access.
 */
export function buildFallbackCompiledSkill(name, existing = {}, schema = null) {
    const base = normalizeSkillEntry({ ...existing, name }, Date.now());
    const intent = classifySkillIntent(base);
    const pStat = (schema?.attributes?.[0]?.id) || 'STR';
    const fSave = (schema?.saves?.[0]?.id) || 'ref';

    const mech = deepClone(base.mechanics || {});
    let effectSummary = base.effectSummary;

    if (intent === 'attack') {
        mech.kind = 'attack';
        mech.target = 'enemy';
        mech.range = mech.range ?? 1;
        mech.damage = mech.damage || '2d6+2';
        mech.maxUses = mech.maxUses ?? 2;
        effectSummary = effectSummary || `Action (${mech.maxUses}/enc): Deals ${mech.damage} damage (${pStat}-scaled).`;
    } else if (intent === 'heal') {
        mech.kind = 'heal';
        mech.target = 'ally';
        mech.range = mech.range ?? 3;
        mech.heal = mech.heal || '2d6+2';
        mech.maxUses = mech.maxUses ?? 2;
        effectSummary = effectSummary || `Action (${mech.maxUses}/enc): Restores ${mech.heal} HP to self or ally.`;
    } else if (intent === 'buff') {
        mech.kind = 'buff';
        mech.target = 'self';
        mech.acBonus = mech.acBonus || 2;
        mech.rounds = mech.rounds || 2;
        mech.maxUses = mech.maxUses ?? 1;
        effectSummary = effectSummary || `Bonus Action (${mech.maxUses}/enc): Grants +${mech.acBonus} defense for ${mech.rounds} rounds.`;
    } else if (intent === 'passive') {
        mech.kind = 'special';
        mech.passive = true;
        mech.maxUses = 0;
        mech.trigger = mech.trigger || { event: 'hit', attack: 'any', action: 'any', limit: 'per-turn', count: 1 };
        effectSummary = effectSummary || `Passive: Grants situational tactical advantage tied to ${name}.`;
    } else if (intent === 'utility' || intent === 'noncombat') {
        mech.kind = 'special';
        mech.utility = intent === 'utility';
        mech.noncombat = intent === 'noncombat';
        effectSummary = effectSummary || `${intent === 'utility' ? 'Utility' : 'Noncombat'}: Narrative/tactical effect without direct damage.`;
    } else {
        mech.kind = 'special';
        mech.maxUses = mech.maxUses ?? 1;
        effectSummary = effectSummary || `Special (${mech.maxUses}/enc): Tactical effect requiring ${fSave.toUpperCase()} save or situational positioning.`;
    }

    return normalizeSkillEntry({
        ...base,
        brief: base.brief || `${name}: ${intent} technique compiled for ${schema?.name || 'active ruleset'}.`,
        effectSummary,
        intent,
        intentSource: 'pattern',
        source: 'fallback',
        status: 'resolved',
        mechanics: mech,
    });
}

export function buildSkillCompilerMessages({ skillName, existing = {}, schema = null, lorebookText = '' }) {
    const attrs = (schema?.attributes || []).map(a => typeof a === 'string' ? a : `${a.id} (${a.label})`).join(', ');
    const saves = (schema?.saves || []).map(s => typeof s === 'string' ? s : `${s.id} (${s.label})`).join(', ');
    return [
        {
            role: 'system',
            content: [
                'You are the GameFramework Skill Compiler. Compile a single skill/spell/trait/ability into a strict JSON SkillEntry for the active RPG System Schema.',
                `Active System: ${schema?.name || 'd20'} | Attributes: ${attrs} | Saves: ${saves}`,
                'Rules:',
                '- Return ONLY valid JSON (no markdown commentary).',
                '- Never turn passive, utility, or noncombat abilities into fake attacks.',
                '- Provide both "brief" (vivid 1-sentence description) AND "effectSummary" (concise mechanical effect).',
                'JSON shape: { "name": "...", "type": "spell|ability|item|trait|technique|class-feature", "intent": "attack|heal|buff|special|utility|passive|noncombat", "brief": "...", "effectSummary": "...", "tags": ["..."], "check": { "type": "attack|save|none", "save": "fort|ref|will|", "dc": 14, "halfOnSave": true }, "mechanics": { "kind": "attack|heal|buff|special", "resource": "hp|willpower|both", "target": "enemy|ally|self|any", "range": 1, "area": null, "damage": "", "willpowerDamage": "", "heal": "", "acBonus": 0, "attackBonus": 0, "damageBonus": 0, "damageReduction": 0, "rounds": 2, "bonusAction": false, "maxUses": 2, "unlimited": false, "passive": false, "utility": false, "noncombat": false, "trigger": null } }',
            ].join('\n'),
        },
        {
            role: 'user',
            content: [
                `Compile Skill: ${skillName}`,
                existing?.brief ? `Existing description: ${existing.brief}` : '',
                existing?.effectSummary ? `Existing effect hint: ${existing.effectSummary}` : '',
                existing?.type ? `Hinted type: ${existing.type}` : '',
                lorebookText ? `\nRelevant World Lore:\n${lorebookText.slice(0, 2500)}` : '',
            ].filter(Boolean).join('\n'),
        },
    ];
}

export function buildBatchSkillIntentMessages({ skills = [], schema = null }) {
    const list = skills.slice(0, 20).map(s => `- ${s.name}: ${s.brief || s.description || '(no description)'}`).join('\n');
    return [
        {
            role: 'system',
            content: [
                'You are the GameFramework Batch Skill Classifier. Classify each skill intent without inventing damage dice not implied by the description.',
                `Active System: ${schema?.name || 'd20'}`,
                'Return ONLY JSON: { "classifications": [{ "name": "...", "intent": "attack|heal|buff|special|utility|passive|noncombat", "brief": "...", "effectSummary": "..." }] }',
            ].join('\n'),
        },
        {
            role: 'user',
            content: `Classify these skills:\n${list}`,
        },
    ];
}

export function evaluatePassives(trigger, unit, ctx = {}) {
    const results = [];
    for (const pid of unit?.passives || []) {
        const def = BUILTIN_PASSIVES[pid];
        if (!def || def.trigger !== trigger) continue;
        const out = def.evaluate(unit, ctx);
        if (out) results.push({ id: pid, ...out });
    }
    return results;
}
