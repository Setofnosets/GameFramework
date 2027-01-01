/**
 * AI-Assisted Character Creator & Instant Action Quick Start Campaign Builder.
 * Falls back cleanly to rich genre-tuned deterministic templates when offline or LLM fails.
 */

import { sendLlmRequest, activateSillyTavernPersona } from './st.js';
import { parseClerkResponse } from '../modules/clerk-protocol.js';
import {
    libraryRecordToSheetUnit,
    stCardToDraftInput,
    stPersonaToDraftInput,
    extractCharacterFromSheetUnit,
    libraryRecordToNpcRecord,
} from '../core/entities/character-library.js';
import { saveCharacterToLibrary } from './character-library.js';
import { applyPortraitLook } from './portrait-look.js';
import { portraitSrcForSource } from '../core/entities/portrait-look.js';
import { buildRaceDraft, slugifyRace } from '../core/class-system/races.js';
import { inferClassFromContext, kitForGivenClass } from '../core/entities/class-inference.js';
import { STORY_FIT_RULES } from '../core/prompt/story-context.js';
import { coerceSectionValue, isEmptySectionValue } from '../core/entities/card-sections.js';
import { ABILITY_JSON_SHAPE, TRAIT_JSON_SHAPE, ABILITY_RULES, readAbilitiesFromReply, normalizeAbilityEntry, normalizeTraitEntry } from '../core/entities/ability-entries.js';
import { buildHeuristicDraft, buildCardSourceText } from '../core/entities/card-import.js';
import { resolveProgressionRules } from '../modules/rpg-sheet.js';
import { isProgressionActive } from '../core/rulesets/progression.js';
import { buildTrackerSeedDelta, readTrackersFromReply, trackerPromptBits, withInferredTrackers } from '../modules/character-trackers.js';

/** JSON-template tail + guidance line for card sections ({ ids, template, guide, types } from aiSectionSpec). */
export function sectionPromptBits(spec) {
    if (!spec?.ids?.length) return { tail: '', line: '' };
    return {
        tail: `, ${spec.template}`,
        line: `Card sections are short list entries (1-4 each) that fit the character: ${spec.guide || spec.ids.join(', ')}.`,
    };
}

/** Reads card sections from an AI reply, keeping `prev` values the reply leaves out. */
export function readSections(u, spec, prev = {}) {
    const out = { ...(prev || {}) };
    for (const id of spec?.ids || []) {
        const v = u?.[id] ?? u?.sections?.[id];
        if (v === undefined || v === null || (typeof v === 'object' && !Array.isArray(v))) continue;
        const val = coerceSectionValue(spec.types?.[id] || 'list', v);
        if (!isEmptySectionValue(val)) out[id] = val;
    }
    return out;
}

/**
 * Reads abilities, traits and card sections from an AI reply. Ability entries that are really
 * descriptions ("reads a room's mood") move to the narrative talents section, or to traits.
 */
function readSheetEntries(u, spec, prev) {
    const sections = readSections(u, spec, prev.sections);
    const talentsSection = !!spec?.ids?.includes('talents');
    const r = readAbilitiesFromReply(u, { talentsSection });
    if (r.talents.length) {
        const cur = Array.isArray(sections.talents) ? sections.talents : [];
        const have = new Set(cur.map(x => String(x).toLowerCase()));
        sections.talents = [...cur, ...r.talents.filter(t => !have.has(t.toLowerCase()))];
    }
    return {
        abilities: r.abilities || prev.abilities,
        traits: r.traits || prev.traits,
        sections,
    };
}


/**
 * A freshly created character starts point allocation from scratch: creation budget plus every
 * level up to their starting level, ready to spend from the sheet. A character loaded from the
 * Library with a saved allocation for this same system keeps it instead (no double dipping).
 */
function grantCreationPoints(store, cfg, unitKey, draft = {}) {
    const rpg = store.getState('rpgSheet');
    const rules = resolveProgressionRules(rpg, { config: cfg });
    if (!isProgressionActive(rules)) return;
    const saved = draft.progression;
    if (saved && typeof saved === 'object' && saved.systemId === rules.systemId) {
        store.recordUserEdit('rpgSheet', {
            delta: { restoreProgression: { unit: unitKey, progression: saved } },
            summary: `Restored saved points for ${draft.name || 'character'}`,
        });
        return;
    }
    store.recordUserEdit('rpgSheet', {
        delta: { grantRetroactive: { unit: unitKey, reset: true } },
        summary: `Starting points for ${draft.name || 'new character'}`,
    });
}

export const CREATOR_GENRES = ['fantasy', 'modern', 'scifi', 'horror', 'isekai'];

const CLASS_CHOICE_RULE = 'Choose the className from the character\'s own concept, skills and background. If one of the campaign\'s existing classes fits, reuse its exact name; otherwise invent a fitting one.';

function knownClassesLine(knownClasses = []) {
    const list = [...new Set((knownClasses || []).map(n => String(n || '').trim()).filter(Boolean))].slice(0, 30);
    return list.length ? `Campaign classes (reuse one if it fits): ${list.join(', ')}` : '';
}

/** The user's typed direction for a Fit-into-Story prompt, or '' when there is none. */
const userDirectionLine = (note) => (String(note || '').trim() ? `- USER DIRECTION (highest priority): ${String(note).trim()}` : '');

/** Keeps a look that was read from the character's picture through a story fit. */
const PORTRAIT_FIT_RULE = '- The Appearance was written from the character\'s picture. Keep its physical features (hair, eyes, skin, build, marks) exactly; only clothing and gear may change to suit the setting.';

/** For "Regenerate": shows the AI the version the user passed on, so the next one is a different take. */
function previousVersionBlock(prev) {
    if (!prev) return '';
    const names = (l) => (l || []).map(e => (typeof e === 'string' ? e : e?.name)).filter(Boolean);
    const shown = {
        name: prev.name,
        species: prev.species || '',
        className: prev.className,
        bio: String(prev.bio || '').slice(0, 800),
        traits: names(prev.traits),
        abilities: names(prev.abilities),
        gear: names(prev.gear),
    };
    return `PREVIOUS VERSION (the user asked for another take. Keep every given or source fact and any user direction, but make clearly different choices wherever they are open):\n${JSON.stringify(shown)}`;
}

/** True when a draft came from an AI reply rather than the deterministic fallback. */
export function isAiDraft(draft) {
    const src = String(draft?.source || '');
    return src === 'ai' || src === 'ai_adapted' || src.endsWith('_sorted');
}

/** Class names this campaign already uses: Class Codex cards (custom classes included), the PC and party. */
export function collectKnownClassNames(runtime) {
    const names = [];
    const cs = runtime?.store?.getState?.('classSystem');
    for (const card of Object.values(cs?.codex || {})) if (card?.name) names.push(card.name);
    if (cs?.state?.activeClassName) names.push(cs.state.activeClassName);
    for (const c of Object.values(cs?.state?.companions || {})) if (c?.activeClassName) names.push(c.activeClassName);
    const rpg = runtime?.store?.getState?.('rpgSheet');
    if (rpg?.pc?.className) names.push(rpg.pc.className);
    for (const m of Object.values(rpg?.party || {})) if (m?.className && m.className !== 'Companion') names.push(m.className);
    return [...new Set(names.map(n => String(n).trim()).filter(Boolean))];
}

const GENRE_TEMPLATES = {
    fantasy: {
        defaultName: 'Kaelen Vance',
        className: 'Spellblade',
        archetype: 'Wandering Ruin-Delver',
        bio: 'A pragmatic sellsword who blends runic wards with swift steel, hunting forgotten relics across fractured borderlands.',
        world: {
            location: 'Ashen Watchtower — Outer Courtyard',
            time: 'Day 1, 08:00 AM',
            weather: 'Low Mist',
            threat: 'Bandit scouts & restless crypt wards',
        },
        gearByTier: {
            starter: ['Weathered Longsword', 'Leather Brigandine', 'Traveler\'s Pack', 'Flint & Tinder'],
            standard: ['Runed Steel Blade', 'Reinforced Chainshirt', 'Healing Draught (x2)', 'Grappling Hook'],
            veteran: ['Sunforged Greatsword', 'Mithril Hauberk', 'Amulet of Warding', 'Elixir of Vigor (x3)'],
        },
        traits: ['Arcane Riposte', 'Keen Eye for Traps', 'Battlefield Poise'],
        abilities: ['Runic Slash', 'Aegis Ward', 'Second Wind'],
    },
    modern: {
        defaultName: 'Elena Reyes',
        className: 'Field Investigator',
        archetype: 'Urban Fixer',
        bio: 'An ex-detective turned private troubleshooter with sharp instincts, a reliable contact network, and zero patience for cover-ups.',
        world: {
            location: 'Harbor District — Pier 9 Warehouse',
            time: 'Day 1, 10:30 PM',
            weather: 'Steady Rain',
            threat: 'Syndicate lookouts',
        },
        gearByTier: {
            starter: ['Encrypted Burner Phone', 'Tactical Flashlight', 'Lockpick Roll', 'Kevlar-Lined Jacket'],
            standard: ['Compact 9mm Sidearm', 'Forensic Kit', 'Concealed Ballistic Vest', 'First-Aid Trauma Pouch'],
            veteran: ['Custom Suppressed Pistol', 'Signal Jammer', 'Micro-Drone Recon Unit', 'Emergency Stim-Injector'],
        },
        traits: ['Streetwise', 'Cold Read', 'Quick Reflexes'],
        abilities: ['Tactical Assessment', 'Breach & Clear', 'Call in a Favor'],
    },
    scifi: {
        defaultName: 'Commander Jorin Sato',
        className: 'Void Vanguard',
        archetype: 'Orbital Salvager',
        bio: 'A veteran zero-G specialist who navigates derelict hulks and corporate black-sites with equal composure.',
        world: {
            location: 'Derelict Frigate "Icarus-7" — Docking Airlock',
            time: 'Cycle 1, 06:00 Ship-Time',
            weather: 'Vacuum / Low-G',
            threat: 'Rogue defense turrets & hull breach',
        },
        gearByTier: {
            starter: ['Plasma Cutter', 'EVA Vac-Suit', 'Mag-Boots', 'Med-Gel Patch'],
            standard: ['Pulse Carbine', 'Composite Exo-Harness', 'Holo-Scanner', 'Nano-Medkit (x2)'],
            veteran: ['Rail-Lance Rifle', 'Kinetic Shield Rig', 'Quantum Decryptor', 'Combat Stim-Pack'],
        },
        traits: ['Zero-G Acrobat', 'Systems Overclock', 'Iron Nerves'],
        abilities: ['EMP Burst', 'Kinetic Barrier', 'Precision Thruster Dash'],
    },
    horror: {
        defaultName: 'Clara Holloway',
        className: 'Occult Archivist',
        archetype: 'Reluctant Survivor',
        bio: 'A folklorist who uncovered too much about the town\'s vanished parish and now relies on wit, salt, and steady hands to survive the night.',
        world: {
            location: 'Blackwood Sanitarium — Rain-Slicked Foyer',
            time: 'Night 1, 11:45 PM',
            weather: 'Thunderstorm',
            threat: 'Unseen stalker in the east wing',
        },
        gearByTier: {
            starter: ['Brass Oil Lantern', 'Iron Crowbar', 'Torn Field Journal', 'Bandage Roll'],
            standard: ['Silver-Inlaid Revolver', 'Salt & Chalk Pouch', 'Heavy Wool Coat', 'Laudanum Vial'],
            veteran: ['Blessed Winchester Carbine', 'Warding Talisman', 'Flare Pistol', 'Emergency Suture Kit'],
        },
        traits: ['Steady Pulse', 'Occult Lore', 'Quiet Footsteps'],
        abilities: ['Banish Shadow', 'Desperate Dodge', 'Read the Signs'],
    },
    isekai: {
        defaultName: 'Ren Takahashi',
        className: 'Aether Sovereign',
        archetype: 'Otherworlder Prodigy',
        bio: 'Summoned into a realm of mana-forged empires with a rare adaptive skill-tree and an uncanny knack for breaking local rules.',
        world: {
            location: 'Starfall Guildhall — Adventurer Square',
            time: 'Day 1, 09:00 AM',
            weather: 'Crisp Clear Sky',
            threat: 'Rank-C Slime Stampede outside the south gate',
        },
        gearByTier: {
            starter: ['Apprentice Mana-Blade', 'Adventurer\'s Cloak', 'Spatial Pouch', 'Minor Mana Potion'],
            standard: ['Aether-Infused Katana', 'Enchanted Duster', 'Guild Rank-B Badge', 'Greater Healing Potion (x2)'],
            veteran: ['Astral Sovereign Blade', 'Dragonweave Mantle', 'Ring of Unlimited Storage', 'Phoenix Tear'],
        },
        traits: ['Appraisal Eye', 'Rapid Growth', 'Mana Affinity'],
        abilities: ['Aether Slash', 'Skill Copy', 'Overdrive Aura'],
    },
};

function buildStatsForLevel(level = 1, schema = null) {
    const lvl = Math.max(1, Math.min(20, Number(level) || 1));
    const bonus = Math.floor((lvl - 1) / 2);
    const base = {
        STR: 10 + bonus,
        DEX: 12 + bonus,
        CON: 11 + bonus,
        INT: 11 + bonus,
        WIS: 10 + bonus,
        CHA: 10 + bonus,
    };

    const list = schema?.attributes || schema?.stats;
    if (Array.isArray(list) && list.length) {
        const mapped = {};
        for (const st of list) {
            const key = typeof st === 'string' ? st : (st?.id || st?.key || st?.name);
            if (!key) continue;
            mapped[key] = base[key.toUpperCase()] ?? (typeof st === 'object' ? Number(st.default ?? 10) + bonus : 10 + bonus);
        }
        return mapped;
    }
    return base;
}

/** True unless the ruleset turns the Spells & slots sheet section off. */
export function rulesetHasSpells(schema) {
    return schema?.sections?.spells !== false;
}

const spellEntry = (name, category) => (typeof name === 'string' ? { name, category, description: '', effect: '' } : { category, ...name });

/** Slot pools for a level: { 1: { cur, max, spells: [...] }, ... }. Slot levels a character hasn't reached are left out. */
export function buildSpellSlots(slots = {}, level = 1) {
    const lvl = Math.max(1, Number(level) || 1);
    const out = {};
    for (const [k, names] of Object.entries(slots || {})) {
        const sl = Number(k);
        if (!Number.isFinite(sl) || sl < 1 || !Array.isArray(names)) continue;
        const reachAt = sl * 2 - 1; // L1 at level 1, L2 at 3, L3 at 5...
        if (lvl < reachAt) continue;
        const max = Math.min(4, 2 + Math.floor((lvl - reachAt) / 2));
        out[sl] = { cur: max, max, spells: names.filter(Boolean).map(n => spellEntry(n, `L${sl} Spell`)) };
    }
    return out;
}

/**
 * Reads cantrips and spells from an AI reply: `cantrips: [...]`, `spells: { "1": [...], "2": [...] }`
 * (or a flat `spells: [...]`, treated as level 1). Returns null for parts the reply leaves out.
 */
export function readSpellsFromReply(u, level = 1, prevSlots = {}) {
    const names = (v) => (Array.isArray(v) ? v : [])
        .map(x => (typeof x === 'string' ? x.trim() : (x && typeof x === 'object' && x.name ? { ...x, name: String(x.name).trim() } : null)))
        .filter(Boolean);
    const cantrips = Array.isArray(u?.cantrips) ? names(u.cantrips).map(c => spellEntry(c, 'Cantrip')) : null;
    let slots = null;
    const sp = u?.spells;
    const byLevel = Array.isArray(sp) ? { 1: sp } : (sp && typeof sp === 'object' ? sp : null);
    if (byLevel) {
        slots = {};
        for (const [k, v] of Object.entries(byLevel)) {
            const sl = Number(String(k).replace(/\D/g, ''));
            const list = names(v);
            if (!sl || !list.length) continue;
            const prev = prevSlots?.[sl];
            const fresh = buildSpellSlots({ [sl]: list }, Math.max(level, sl * 2 - 1))[sl];
            slots[sl] = { cur: prev?.max ?? fresh.max, max: prev?.max ?? fresh.max, spells: fresh.spells };
        }
    }
    return { cantrips, spellSlots: slots };
}

/** The genre template's bio belongs to its showcase class; any other class gets a short bio of its own. */
function defaultBio(tpl, { className = '', archetype = '', species = '' } = {}) {
    if (!className || className === tpl.className) return tpl.bio;
    const who = [species, className].filter(Boolean).join(' ');
    const role = archetype && archetype.toLowerCase() !== className.toLowerCase() ? `, ${archetype.toLowerCase()},` : '';
    return `A ${who}${role} setting out to make a name in a world that has not yet heard of them.`;
}

export function buildDeterministicCharacter({
    name = '',
    species = '',
    className = '',
    genre = 'fantasy',
    archetype = '',
    level = 1,
    gearTier = 'starter',
    age = '',
    sex = '',
    gender = '',
    orientation = '',
    appearance = '',
    personality = '',
    bio = '',
    portrait = '',
    libraryId = '',
    schema = null,
    knownClasses = [],
} = {}) {
    const safeGenre = CREATOR_GENRES.includes(genre) ? genre : 'fantasy';
    const tpl = GENRE_TEMPLATES[safeGenre];
    // Without an explicit class or archetype, pick one that fits the character instead of the genre showcase class.
    const explicitClass = String(className || archetype || '').trim();
    const charText = [bio, personality, appearance, species].filter(Boolean).join('\n');
    // A given class still needs its own traits and abilities, not the genre showcase kit's.
    const inferred = explicitClass
        ? kitForGivenClass({ className: explicitClass, text: charText, genre: safeGenre })
        : inferClassFromContext({ text: charText, genre: safeGenre, knownClasses, seed: name });
    const lvl = Math.max(1, Math.min(20, Number(level) || 1));
    const tier = ['starter', 'standard', 'veteran'].includes(gearTier) ? gearTier : 'starter';
    const hpMax = 20 + lvl * 8;
    const mpMax = 10 + lvl * 5;
    const stats = buildStatsForLevel(lvl, schema);
    const spells = inferred?.spells || { cantrips: [], slots: {} };
    const casts = rulesetHasSpells(schema);

    return {
        name: String(name || tpl.defaultName).trim(),
        species: String(species || '').trim(),
        genre: safeGenre,
        archetype: String(archetype || inferred?.archetype || explicitClass || tpl.archetype).trim(),
        className: String(explicitClass || inferred?.className || tpl.className).trim(),
        classSource: explicitClass ? 'given' : 'inferred',
        level: lvl,
        gearTier: tier,
        hp: { current: hpMax, max: hpMax },
        mp: { current: mpMax, max: mpMax },
        maxHp: hpMax,
        willpower: mpMax,
        maxWillpower: mpMax,
        stats,
        attributes: { ...stats },
        age: String(age || '').trim(),
        sex: String(sex || '').trim(),
        gender: String(gender || '').trim(),
        orientation: String(orientation || '').trim(),
        appearance: String(appearance || '').trim(),
        personality: String(personality || '').trim(),
        bio: String(bio || defaultBio(tpl, { className: explicitClass || inferred?.className || tpl.className, archetype: archetype || inferred?.archetype || explicitClass, species })).trim(),
        // A bio the builder wrote itself (none was given), so "Fill the rest" may replace it.
        bioGenerated: !String(bio || '').trim(),
        portrait: String(portrait || '').trim(),
        libraryId: String(libraryId || '').trim(),
        gear: [...(tpl.gearByTier[tier] || tpl.gearByTier.starter)],
        traits: [...(inferred?.traits?.length ? inferred.traits : tpl.traits)],
        abilities: [...(inferred?.abilities?.length ? inferred.abilities : tpl.abilities)],
        cantrips: casts ? spells.cantrips.map(n => spellEntry(n, 'Cantrip')) : [],
        spellSlots: casts ? buildSpellSlots(spells.slots, lvl) : {},
        source: 'deterministic',
    };
}

/**
 * Generates a complete PC via LLM with automatic rich deterministic offline fallback.
 */
export async function generateCharacterWithAi({
    name = '',
    species = '',
    genre = 'fantasy',
    archetype = '',
    level = 1,
    gearTier = 'starter',
    concept = '',
    appearance = '',
    personality = '',
    schema = null,
    profileId = '',
    maxTokens = 1600,
    knownClasses = [],
    worldContext = '',
    sectionSpec = null,
    trackerSpec = null,
    previousDraft = null,
} = {}) {
    const sec = sectionPromptBits(sectionSpec);
    const trk = trackerPromptBits(trackerSpec);
    const given = {
        name: String(name || '').trim(),
        species: String(species || '').trim(),
        archetype: String(archetype || '').trim(),
        concept: String(concept || '').trim(),
        appearance: String(appearance || '').trim(),
        personality: String(personality || '').trim(),
    };
    const fallback = withInferredTrackers(buildDeterministicCharacter({
        name: given.name,
        species: given.species,
        archetype: given.archetype,
        bio: given.concept,
        appearance: given.appearance,
        personality: given.personality,
        genre,
        level,
        gearTier,
        schema,
        knownClasses,
    }), trackerSpec);

    if (typeof sendLlmRequest !== 'function') {
        return fallback;
    }

    const casts = rulesetHasSpells(schema);
    const attrKeys = Object.keys(fallback.stats || {});
    const statShape = attrKeys.length ? attrKeys.map(k => `"${k}": 10`).join(', ') : '"STR": 12, "DEX": 14, "CON": 12, "INT": 10, "WIS": 10, "CHA": 11';
    const givenLines = [
        given.name ? `Name: ${given.name}` : 'Name: (invent a fitting name)',
        given.species ? `Species / Race: ${given.species}` : '',
        given.archetype ? `Class / Archetype: ${given.archetype}` : 'Class / Archetype: (invent one that fits the character and the story)',
        given.concept ? `Concept / Background notes:\n${given.concept.slice(0, 1500)}` : '',
        given.appearance ? `Appearance: ${given.appearance.slice(0, 600)}` : '',
        given.personality ? `Personality: ${given.personality.slice(0, 600)}` : '',
    ].filter(Boolean);

    try {
        const raw = await sendLlmRequest({
            profileId,
            maxTokens,
            messages: [
                {
                    role: 'system',
                    content: [
                        `You are an RPG Character Creator making the player's character for an ongoing roleplay. Pick a className that fits this character's concept and the setting; do not fall back to a generic default class. ${CLASS_CHOICE_RULE}`,
                        'The user filled in some fields. Treat every given field as fixed: keep the given name, species and class exactly, and build the bio, traits, abilities, gear and stats around them and the concept notes.',
                        'Read the CURRENT STORY first: the main card, its first message and the recent chat often say who the player is, where they are and what they do. Make the character fit that setting, era and tone, and match any role the story already gives the player.',
                        `Return ONLY valid JSON: { "name": "...", "species": "...", "gender": "gender identity", "className": "...", "bio": "...", "appearance": "...", "personality": "...", "stats": { ${statShape} }, "gear": ["..."], ${TRAIT_JSON_SHAPE}, ${ABILITY_JSON_SHAPE}${casts ? ', "cantrips": ["..."], "spells": { "1": ["..."], "2": ["..."] }' : ''}${sec.tail}${trk.tail} }`,
                        ABILITY_RULES,
                        casts ? 'Spells: only if the character casts magic (or the setting\'s equivalent); give 0-3 cantrips and 1-3 spells per slot level they can reach (slot level 2 from character level 3). Non-casters return empty "cantrips" and "spells".' : '',
                        sec.line,
                        trk.line,
                    ].filter(Boolean).join('\n'),
                },
                {
                    role: 'user',
                    content: [
                        `Create a Level ${fallback.level} ${fallback.genre} character. Gear Tier: ${fallback.gearTier}`,
                        `GIVEN FIELDS:\n${givenLines.join('\n')}`,
                        knownClassesLine(knownClasses),
                        previousVersionBlock(previousDraft),
                        `CURRENT STORY:\n${worldContext ? String(worldContext).slice(0, 9000) : '(no details yet)'}`,
                    ].filter(Boolean).join('\n\n'),
                },
            ],
        });

        const parsed = parseClerkResponse(raw);
        if (!parsed.ok || !parsed.updates || typeof parsed.updates !== 'object') {
            return fallback;
        }
        const u = parsed.updates;
        const str = (v) => (typeof v === 'string' ? v.trim() : '');
        const stats = (u.stats && typeof u.stats === 'object') ? u.stats : (u.attributes && typeof u.attributes === 'object' ? u.attributes : null);
        const mergedStats = stats ? { ...fallback.stats, ...stats } : fallback.stats;
        return {
            ...fallback,
            name: given.name || str(u.name) || fallback.name,
            species: given.species || str(u.species) || fallback.species,
            gender: str(u.gender) || fallback.gender || '',
            className: given.archetype || str(u.className) || fallback.className,
            classSource: given.archetype ? 'given' : (u.className ? 'ai' : fallback.classSource),
            archetype: given.archetype || fallback.archetype,
            bio: str(u.bio) || fallback.bio,
            appearance: given.appearance || str(u.appearance) || fallback.appearance,
            personality: given.personality || str(u.personality) || fallback.personality,
            stats: mergedStats,
            attributes: { ...mergedStats },
            gear: Array.isArray(u.gear) && u.gear.length ? u.gear.map(String) : fallback.gear,
            ...readSheetEntries(u, sectionSpec, fallback),
            ...aiSpells(u, fallback, casts),
            ...aiTrackers(u, trackerSpec),
            source: 'ai',
        };
    } catch {
        return fallback;
    }
}

/** Cantrips and slots from an AI reply, keeping the draft's own where the reply leaves them out. */
function aiSpells(u, base, casts = true) {
    if (!casts) return { cantrips: [], spellSlots: {} };
    const r = readSpellsFromReply(u, base.level, base.spellSlots);
    return {
        cantrips: r.cantrips ?? base.cantrips ?? [],
        spellSlots: r.spellSlots ?? base.spellSlots ?? {},
    };
}

/** `{ trackers }` from an AI reply ([] = the AI says none apply), or nothing when it left them out. */
function aiTrackers(u, spec) {
    const trackers = readTrackersFromReply(u, spec);
    return trackers === undefined ? {} : { trackers };
}

/**
 * "Instant Action" starter world + PC + class seed for immediate play.
 */
export function buildQuickStartCampaign({ genre = 'fantasy', schema = null } = {}) {
    const safeGenre = CREATOR_GENRES.includes(genre) ? genre : 'fantasy';
    const tpl = GENRE_TEMPLATES[safeGenre];
    const pc = buildDeterministicCharacter({
        name: tpl.defaultName,
        genre: safeGenre,
        className: tpl.className,
        archetype: tpl.archetype,
        level: 1,
        gearTier: 'standard',
        schema,
    });

    return {
        genre: safeGenre,
        pc,
        world: { ...tpl.world },
        classSeed: {
            className: pc.className,
            level: pc.level,
            archetype: pc.archetype,
            abilities: [...pc.abilities],
            traits: [...pc.traits],
        },
        openingHook: `You stand at ${tpl.world.location} (${tpl.world.time}, ${tpl.world.weather}). Immediate threat: ${tpl.world.threat}.`,
    };
}

/**
 * Sorts a SillyTavern card's text into PC sheet fields without changing anything (local, no AI).
 * The sheet has no role / relationships / secrets fields, so those stay in the bio, labelled.
 */
export function cardToSheetFields(card = {}, { sectionIds = [] } = {}) {
    const h = buildHeuristicDraft(card);
    const f = h.fields || {};
    const sections = {};
    const extra = [];
    if (f.agenda) {
        if (sectionIds.includes('goals')) sections.goals = String(f.agenda).split(/\n|;/).map(x => x.trim()).filter(Boolean);
        else extra.push(`Goals: ${f.agenda}`);
    }
    if (f.innerCircle?.length) extra.push(`Relationships: ${f.innerCircle.join('; ')}`);
    if (f.secrets?.length) extra.push(`Secrets: ${f.secrets.join('; ')}`);
    if (f.notes) extra.push(f.notes);
    // The role often comes from the bio's own first sentence; only label it when the bio doesn't say it.
    const roleLine = f.role && !String(f.background || '').toLowerCase().includes(f.role.toLowerCase()) ? `Role: ${f.role}` : '';
    const bio = [roleLine, f.background, ...extra].filter(Boolean).join('\n\n');
    return {
        name: f.name || '',
        aliases: f.aliases || [],
        role: f.role || '',
        species: f.species || '',
        age: f.age || '',
        sex: f.sex || '',
        gender: f.gender || '',
        orientation: f.orientation || '',
        appearance: f.appearance || '',
        personality: f.personality || '',
        voice: f.voice || '',
        imageTags: f.imageTags || '',
        bio,
        sections,
    };
}

/** Free-text sheet fields "Fill the rest" may write when they are empty. */
export const FILLABLE_TEXT_FIELDS = ['gender', 'age', 'appearance', 'personality', 'voice', 'bio'];

const isBlank = (v) => (Array.isArray(v) ? !v.length : !String(v ?? '').trim());

/** Empty fields and sections of a draft ("bio" counts as empty when the builder wrote a placeholder). */
export function emptyDraftFields(draft = {}, sectionSpec = null, trackerSpec = null) {
    const fields = FILLABLE_TEXT_FIELDS.filter(k => (k === 'bio' && draft.bioGenerated) || isBlank(draft[k]));
    const sections = (sectionSpec?.ids || []).filter(id => isEmptySectionValue(draft.sections?.[id]));
    const undescribed = [...(draft.traits || []), ...(draft.abilities || [])]
        .map(e => (typeof e === 'string' ? normalizeAbilityEntry(e) : e))
        .filter(e => e?.name && !String(e.description || '').trim())
        .map(e => e.name);
    // Undefined = nobody looked for trackers yet; [] = none apply.
    const trackers = Boolean(trackerSpec) && draft.trackers === undefined;
    return { fields, sections, undescribed, trackers };
}

/** Copies descriptions/effects from AI entries onto the draft's own entries with the same name. */
function describeEntries(list = [], aiList = [], normalize) {
    const byName = new Map((aiList || []).map(e => [String(e.name || '').toLowerCase(), e]));
    return (list || []).map(raw => {
        const e = normalize(raw);
        if (!e) return raw;
        const ai = byName.get(e.name.toLowerCase());
        if (!ai) return e;
        return {
            ...e,
            description: e.description || ai.description || '',
            effect: e.effect || ai.effect || '',
            ...(e.maxUses || !ai.maxUses ? {} : { maxUses: ai.maxUses, uses: ai.maxUses }),
        };
    });
}

/**
 * One AI pass over a draft. Returns { draft, aiUsed, error }; on failure the draft comes back unchanged.
 *  - mode 'sort': the character is added as is. The AI only moves the SOURCE's facts into the right
 *    sheet fields (class, traits, abilities, gear, sections, ...). Nothing is adapted or invented.
 *  - mode 'fill': every filled field is fixed. The AI fills only the empty fields and sections and
 *    describes traits/abilities that have no description, to fit the draft and the current story.
 */
export async function completeDraftWithAi(draft, {
    mode = 'fill',
    sourceText = '',
    worldContext = '',
    schema = null,
    sectionSpec = null,
    trackerSpec = null,
    knownClasses = [],
    profileId = '',
    maxTokens = 1800,
} = {}) {
    if (!draft || typeof sendLlmRequest !== 'function') return { draft, aiUsed: false, error: 'AI unavailable' };
    const casts = rulesetHasSpells(schema);
    const sec = sectionPromptBits(sectionSpec);
    const attrKeys = Object.keys(draft.attributes || draft.stats || {});
    const entryNames = (l) => (l || []).map(e => (typeof e === 'string' ? e : e?.name)).filter(Boolean);
    const str = (v) => (typeof v === 'string' ? v.trim() : (typeof v === 'number' ? String(v) : ''));

    let messages;
    let empty = null;
    if (mode === 'sort') {
        const trk = trackerPromptBits(trackerSpec, { fromSourceOnly: true });
        messages = [
            {
                role: 'system',
                content: [
                    'You are the GameFramework Character Sorter. A character is being added AS IS: move the facts in the SOURCE into the right fields of a player character sheet.',
                    'Do not change, adapt, rename or invent facts, and do not fit them to any story. Keep the source\'s own wording where you can; only condense very long text. A field the source says nothing about stays empty ("" or []).',
                    'Fields: bio = history, occupation and situation; appearance = looks, body and clothing; personality = temperament and behaviour; voice = how they talk; gender = gender identity (pronouns count).',
                    `className = the class, occupation or fighting style the source gives; if it gives none, the closest fitting class. ${CLASS_CHOICE_RULE}`,
                    'attributes = your estimate from what the source shows (10 is average). traits and abilities = the qualities, powers and skills the source describes, under its own names. gear = only items the source says they own or carry.',
                    `Return ONLY valid JSON: { "species": "", "age": "", "sex": "", "gender": "", "orientation": "", "className": "", "bio": "", "appearance": "", "personality": "", "voice": "", "attributes": { ${attrKeys.map(k => `"${k}": 10`).join(', ')} }, "gear": [], ${TRAIT_JSON_SHAPE}, ${ABILITY_JSON_SHAPE}${casts ? ', "cantrips": [], "spells": { "1": [] }' : ''}${sec.tail}${trk.tail} }`,
                    casts ? 'Spells: only the spells or magic the source gives them; otherwise empty "cantrips" and "spells".' : '',
                    ABILITY_RULES,
                    sec.line ? `${sec.line} Fill them only from what the source shows or clearly implies.` : '',
                    trk.line,
                ].filter(Boolean).join('\n'),
            },
            {
                role: 'user',
                content: [
                    `Character: ${draft.name}`,
                    knownClassesLine(knownClasses),
                    `Level: ${draft.level || 1}`,
                    `SOURCE:\n${String(sourceText || draft.bio || '').slice(0, 12000)}`,
                ].filter(Boolean).join('\n\n'),
            },
        ];
    } else {
        empty = emptyDraftFields(draft, sectionSpec, trackerSpec);
        const trk = trackerPromptBits(empty.trackers ? trackerSpec : null);
        if (!empty.fields.length && !empty.sections.length && !empty.undescribed.length && !empty.trackers) {
            return { draft, aiUsed: false, error: 'Nothing left to fill' };
        }
        const filled = {
            name: draft.name,
            species: draft.species || '',
            className: draft.className,
            level: draft.level,
            ...Object.fromEntries(FILLABLE_TEXT_FIELDS.filter(k => !empty.fields.includes(k) && !isBlank(draft[k])).map(k => [k, draft[k]])),
            ...(draft.sex ? { sex: draft.sex } : {}),
            attributes: draft.attributes || draft.stats || {},
            gear: entryNames(draft.gear),
            traits: entryNames(draft.traits),
            abilities: entryNames(draft.abilities),
            ...(casts && draft.cantrips?.length ? { cantrips: entryNames(draft.cantrips) } : {}),
            sections: Object.fromEntries(Object.entries(draft.sections || {}).filter(([, v]) => !isEmptySectionValue(v))),
        };
        const keys = [
            ...empty.fields.map(k => `"${k}": ""`),
            ...(empty.undescribed.length ? [TRAIT_JSON_SHAPE, ABILITY_JSON_SHAPE] : []),
            ...empty.sections.map(id => `"${id}": ${sectionSpec?.types?.[id] === 'list' || !sectionSpec?.types?.[id] ? '[]' : '""'}`),
        ];
        const guide = sectionSpec?.guide && empty.sections.length
            ? `Sections to fill: ${String(sectionSpec.guide).split('; ').filter(g => empty.sections.some(id => g.startsWith(`${id} =`))).join('; ')}. Short list entries, 1-4 each.`
            : '';
        messages = [
            {
                role: 'system',
                content: [
                    'You are completing a player character sheet for an ongoing roleplay.',
                    'The FILLED fields are fixed: do not change, contradict or repeat them. Write ONLY the EMPTY fields, so they fit the filled ones and the current story.',
                    empty.undescribed.length ? `Describe these existing traits/abilities, keeping their exact names (do not add new ones): ${empty.undescribed.join(', ')}.` : '',
                    guide,
                    'bio = history, occupation and where they are now; appearance = looks and clothing; voice = how they talk; gender = gender identity.',
                    trk.line,
                    `Return ONLY valid JSON: { ${[...keys, ...(trk.tail ? [trk.tail.replace(/^, /, '')] : [])].join(', ')} }`,
                ].filter(Boolean).join('\n'),
            },
            {
                role: 'user',
                content: [
                    `FILLED:\n${JSON.stringify(filled, null, 1)}`,
                    `EMPTY: ${[...empty.fields, ...empty.sections, ...(empty.trackers ? ['trackers'] : [])].join(', ') || '(only descriptions)'}`,
                    sourceText ? `SOURCE (facts to stay true to):\n${String(sourceText).slice(0, 6000)}` : '',
                    `CURRENT STORY:\n${worldContext ? String(worldContext).slice(0, 6000) : '(no details yet)'}`,
                ].filter(Boolean).join('\n\n'),
            },
        ];
    }

    try {
        const raw = await sendLlmRequest({ profileId, maxTokens, messages });
        const parsed = parseClerkResponse(raw);
        if (!parsed.ok || !parsed.updates || typeof parsed.updates !== 'object') {
            return { draft, aiUsed: false, error: parsed.parseError || 'Unreadable AI reply' };
        }
        const u = parsed.updates;
        if (mode === 'sort') {
            const text = {};
            for (const k of ['species', 'age', 'sex', 'gender', 'orientation', 'bio', 'appearance', 'personality', 'voice']) {
                const v = str(u[k]);
                if (v) text[k] = v;
            }
            const attrs = u.attributes && typeof u.attributes === 'object'
                ? { ...(draft.attributes || draft.stats), ...Object.fromEntries(Object.entries(u.attributes).filter(([, v]) => Number.isFinite(Number(v))).map(([k, v]) => [k, Number(v)])) }
                : (draft.attributes || draft.stats);
            const className = str(u.className);
            return {
                draft: {
                    ...draft,
                    ...text,
                    bioGenerated: text.bio ? false : draft.bioGenerated,
                    ...(className ? { className, archetype: className, classSource: 'card' } : {}),
                    attributes: attrs,
                    stats: attrs,
                    gear: Array.isArray(u.gear) && u.gear.length ? u.gear.map(String).filter(Boolean) : draft.gear,
                    ...readSheetEntries(u, sectionSpec, draft),
                    ...aiSpells(u, draft, casts),
                    ...aiTrackers(u, trackerSpec),
                    source: `${draft.sourceType || 'card'}_sorted`,
                },
                aiUsed: true,
                error: null,
            };
        }
        // mode 'fill'
        const next = { ...draft, ...(empty.trackers ? aiTrackers(u, trackerSpec) : {}) };
        for (const k of empty.fields) {
            const v = str(u[k]);
            if (v) {
                next[k] = v;
                if (k === 'bio') next.bioGenerated = false;
            }
        }
        if (empty.sections.length) {
            const got = readSections(u, sectionSpec, {});
            const sections = { ...(draft.sections || {}) };
            for (const id of empty.sections) if (got[id] !== undefined) sections[id] = got[id];
            next.sections = sections;
        }
        if (empty.undescribed.length) {
            const r = readAbilitiesFromReply(u, {});
            const aiEntries = [...(r.traits || []), ...(r.abilities || [])];
            next.traits = describeEntries(draft.traits, aiEntries, normalizeTraitEntry);
            next.abilities = describeEntries(draft.abilities, aiEntries, normalizeAbilityEntry);
        }
        return { draft: next, aiUsed: true, error: null };
    } catch (err) {
        return { draft, aiUsed: false, error: String(err?.message || err) };
    }
}

/**
 * Builds an editable PC/Party draft from any of the 4 sources:
 * 'scratch' | 'library' | 'st_card' | 'st_persona', in either 'as_is' (zero LLM) or 'fit_story' (AI with fallback).
 * `steeringNote` (the user's direction) and `previousDraft` (regenerate) only affect 'fit_story'.
 * `portrait` (from portraitOptions) also bases the appearance on the source's picture, in either mode;
 * the draft's `portraitLook` says whether that worked.
 */
export async function buildCharacterDraftFromSource({
    sourceType = 'scratch',
    sourceData = {},
    mode = 'as_is',
    genre = 'fantasy',
    level = 1,
    gearTier = 'starter',
    schema = null,
    worldContext = '',
    recentText = '',
    profileId = '',
    maxTokens = 1800,
    knownClasses = [],
    sectionSpec = null,
    trackerSpec = null,
    sortWithAi = false,
    steeringNote = '',
    previousDraft = null,
    portrait = null,
} = {}) {
    let baseDraft;
    let fromStPersona = false;

    if (sourceType === 'library') {
        const unit = libraryRecordToSheetUnit(sourceData, { schema, levelOverride: sourceData.buildSnapshot ? null : level, useSnapshot: true });
        baseDraft = {
            ...unit,
            hp: { current: unit.hp, max: unit.maxHp },
            mp: { current: unit.willpower, max: unit.maxWillpower },
            stats: { ...unit.attributes },
            source: 'library_as_is',
            sourceType,
        };
    } else if (sourceType === 'st_card' || sourceType === 'st_persona') {
        // Both are SillyTavern text: sort "Key: value" / W++ / header sections into the sheet's own fields.
        const isPersona = sourceType === 'st_persona';
        const inp = isPersona ? stPersonaToDraftInput(sourceData) : stCardToDraftInput(sourceData);
        const card = isPersona ? { name: inp.name, description: inp.background } : sourceData;
        const f = cardToSheetFields(card, { sectionIds: sectionSpec?.ids || [] });
        fromStPersona = isPersona;
        baseDraft = {
            ...buildDeterministicCharacter({
                name: isPersona ? inp.name : (f.name || inp.name),
                species: f.species,
                age: f.age,
                sex: f.sex,
                gender: f.gender,
                orientation: f.orientation,
                bio: f.bio || inp.background,
                personality: f.personality || inp.personality,
                appearance: f.appearance,
                portrait: inp.portrait,
                genre,
                level,
                gearTier,
                schema,
                knownClasses,
            }),
            voice: f.voice,
            imageTags: f.imageTags,
            sections: f.sections,
            sourceText: isPersona ? String(inp.background || '').slice(0, 12000) : buildCardSourceText(sourceData).slice(0, 12000),
            source: isPersona ? 'st_persona_as_is' : 'st_card_as_is',
            sourceType,
            ...(isPersona ? { fromStPersona: true } : {}),
        };
    } else {
        baseDraft = {
            ...buildDeterministicCharacter({ ...sourceData, genre, level, gearTier, schema, knownClasses }),
            source: 'scratch_as_is',
            sourceType: 'scratch',
        };
    }

    const withPortrait = async (draft) => {
        if (!portrait) return draft;
        const r = await applyPortraitLook(draft, { src: portraitSrcForSource(sourceType, sourceData), sourceText: draft.sourceText || draft.bio, ...portrait });
        return { ...r.fields, portraitLook: r.portraitLook };
    };

    if (mode === 'as_is' && sortWithAi && baseDraft.sourceText && typeof sendLlmRequest === 'function') {
        const r = await completeDraftWithAi(baseDraft, { mode: 'sort', sourceText: baseDraft.sourceText, schema, sectionSpec, knownClasses, profileId, maxTokens, trackerSpec });
        return withInferredTrackers({ ...await withPortrait(r.draft), fromStPersona }, trackerSpec);
    }
    // Before the story fit, so the adapter works from the finished look.
    baseDraft = await withPortrait(baseDraft);
    if (mode !== 'fit_story' || typeof sendLlmRequest !== 'function') {
        return withInferredTrackers({ ...baseDraft, fromStPersona }, trackerSpec);
    }

    // Trackers saved with a library character are kept as they are.
    const askTrackers = baseDraft.trackers === undefined ? trackerSpec : null;
    const trk = trackerPromptBits(askTrackers);

    try {
        const attrKeys = Object.keys(baseDraft.attributes || baseDraft.stats || { STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 });
        const raw = await sendLlmRequest({
            profileId,
            maxTokens,
            messages: [
                {
                    role: 'system',
                    content: [
                        `You are the GameFramework Character Adapter. Adapt this character into the current story and ruleset. ${CLASS_CHOICE_RULE}`,
                        STORY_FIT_RULES.replace('Rewrite role, whereToFind, background, agenda, notes, innerCircle and secrets', 'Rewrite the bio (their history, occupation and where they are now)'),
                        userDirectionLine(steeringNote),
                        baseDraft.portraitLook?.used ? PORTRAIT_FIT_RULE : '',
                        sectionPromptBits(sectionSpec).line,
                        `Return ONLY valid JSON: { "name": "...", "species": "...", "gender": "gender identity (woman, man, non-binary, ...)", "className": "...", "bio": "...", "appearance": "...", "personality": "...", "attributes": { ${attrKeys.map(k => `"${k}": 10`).join(', ')} }, "gear": ["..."], ${TRAIT_JSON_SHAPE}, ${ABILITY_JSON_SHAPE}${rulesetHasSpells(schema) ? ', "cantrips": ["..."], "spells": { "1": ["..."] }' : ''}${sectionPromptBits(sectionSpec).tail}${trk.tail} }`,
                        trk.line,
                        rulesetHasSpells(schema) ? 'Spells: keep the source\'s spells (renamed to fit the setting if needed); give spells only to characters who cast magic, otherwise return empty "cantrips" and "spells".' : '',
                        ABILITY_RULES,
                    ].filter(Boolean).join('\n'),
                },
                {
                    role: 'user',
                    content: [
                        `Source (${sourceType}): ${baseDraft.name}`,
                        baseDraft.species ? `Species: ${baseDraft.species}` : '',
                        baseDraft.gender ? `Gender: ${baseDraft.gender}` : '',
                        baseDraft.className
                            ? (baseDraft.classSource === 'inferred'
                                ? `Suggested Class (a guess; replace it if it doesn't fit the character or setting): ${baseDraft.className}`
                                : `Class/Role: ${baseDraft.className}`)
                            : '',
                        knownClassesLine(knownClasses),
                        `Target Level: ${baseDraft.level} | Gear Tier: ${gearTier}`,
                        baseDraft.bio ? `Bio/Description:\n${baseDraft.bio.slice(0, 1800)}` : '',
                        baseDraft.appearance ? `Appearance:\n${baseDraft.appearance.slice(0, 700)}` : '',
                        baseDraft.sourceText ? `Full source text (more facts to draw from):\n${baseDraft.sourceText.slice(0, 6000)}` : '',
                        baseDraft.personality ? `Personality:\n${baseDraft.personality.slice(0, 600)}` : '',
                        baseDraft.sections && Object.keys(baseDraft.sections).length ? `Card sections:\n${JSON.stringify(baseDraft.sections)}` : '',
                        previousVersionBlock(previousDraft),
                        `CURRENT STORY (the only setting that exists):\n${worldContext ? worldContext.slice(0, 5000) : '(no details yet)'}`,
                        recentText ? `Recent Story:\n${recentText.slice(0, 1000)}` : '',
                    ].filter(Boolean).join('\n\n'),
                },
            ],
        });
        const parsed = parseClerkResponse(raw);
        if (parsed.ok && parsed.updates && typeof parsed.updates === 'object') {
            const u = parsed.updates;
            const mergedAttrs = (u.attributes && typeof u.attributes === 'object')
                ? { ...(baseDraft.attributes || baseDraft.stats), ...u.attributes }
                : (baseDraft.attributes || baseDraft.stats);
            return withInferredTrackers({
                ...baseDraft,
                name: String(u.name || baseDraft.name).trim(),
                species: String(u.species ?? baseDraft.species ?? '').trim(),
                gender: String(u.gender || baseDraft.gender || '').trim(),
                className: String(u.className || baseDraft.className).trim(),
                classSource: u.className ? 'ai' : baseDraft.classSource,
                bio: String(u.bio || baseDraft.bio || '').trim(),
                appearance: String(u.appearance || baseDraft.appearance || '').trim(),
                personality: String(u.personality ?? baseDraft.personality ?? '').trim(),
                attributes: mergedAttrs,
                stats: mergedAttrs,
                gear: Array.isArray(u.gear) && u.gear.length ? u.gear.map(String) : baseDraft.gear,
                ...readSheetEntries(u, sectionSpec, baseDraft),
                ...aiSpells(u, baseDraft, rulesetHasSpells(schema)),
                ...aiTrackers(u, askTrackers),
                source: 'ai_adapted',
                fromStPersona,
            }, trackerSpec);
        }
    } catch { /* fallback to deterministic draft */ }

    return withInferredTrackers({ ...baseDraft, fromStPersona }, trackerSpec);
}

export async function adaptLibraryNpcWithAi({
    record: savedRecord,
    worldContext = '',
    recentText = '',
    profileId = '',
    maxTokens = 2000,
    sectionSpec = null,
    steeringNote = '',
    portrait = null,
} = {}) {
    const look = portrait ? await applyPortraitLook(savedRecord, { src: savedRecord?.portrait, sourceText: savedRecord?.background, ...portrait }) : null;
    const portraitLook = look?.portraitLook;
    const base = libraryRecordToNpcRecord(look?.fields || savedRecord);
    if (typeof sendLlmRequest !== 'function') return { npc: base, source: 'deterministic', portraitLook };
    const sec = sectionPromptBits(sectionSpec);
    try {
        const dossier = {
            role: base.role, whereToFind: base.whereToFind, species: base.species, age: base.age, sex: base.sex, gender: base.gender,
            appearance: base.appearance, voice: base.voice, personality: base.personality, background: base.background,
            notes: base.notes, secrets: base.secrets, sections: base.sections,
        };
        const raw = await sendLlmRequest({
            profileId,
            maxTokens,
            messages: [
                {
                    role: 'system',
                    content: [
                        'You are the GameFramework NPC Adapter. Fit this NPC into the current story while preserving their core identity.',
                        STORY_FIT_RULES,
                        userDirectionLine(steeringNote),
                        portraitLook?.used ? PORTRAIT_FIT_RULE : '',
                        sec.line,
                        `Return ONLY valid JSON: { "role": "", "whereToFind": "", "background": "", "agenda": "", "notes": "", "innerCircle": [], "secrets": [], "storyHook": "1-2 sentences: where they are now and why they might cross paths with the player", "appearance": "only if it must change", "personality": "only if it must change"${sec.tail} }`,
                    ].filter(Boolean).join('\n'),
                },
                {
                    role: 'user',
                    content: [
                        `NPC: ${base.name}`,
                        `Source dossier:\n${JSON.stringify(dossier, null, 1).slice(0, 5000)}`,
                        `CURRENT STORY (the only setting that exists):\n${worldContext ? worldContext.slice(0, 5000) : '(no details yet)'}`,
                        recentText ? `Recent Story:\n${recentText.slice(0, 1000)}` : '',
                    ].filter(Boolean).join('\n\n'),
                },
            ],
        });
        const parsed = parseClerkResponse(raw);
        if (parsed.ok && parsed.updates && typeof parsed.updates === 'object') {
            const u = parsed.updates;
            const has = (k) => Object.prototype.hasOwnProperty.call(u, k);
            // Setting-bound fields: the adapter's answer wins, even when it drops them.
            const text = (k) => (has(k) && typeof u[k] !== 'object' ? String(u[k] ?? '').trim() : base[k]);
            const list = (k) => (has(k) ? (Array.isArray(u[k]) ? u[k] : String(u[k] || '').split(/\n|;/)).map(x => String(x).trim()).filter(Boolean) : base[k]);
            const keep = (k) => (typeof u[k] === 'string' && u[k].trim() ? u[k].trim() : base[k]);
            const hook = typeof u.storyHook === 'string' ? u.storyHook.trim() : '';
            const notes = text('notes');
            return {
                npc: {
                    ...base,
                    role: text('role'),
                    whereToFind: text('whereToFind'),
                    background: text('background'),
                    agenda: text('agenda'),
                    notes: hook ? [`Story hook: ${hook}`, notes].filter(Boolean).join('\n') : notes,
                    innerCircle: list('innerCircle'),
                    secrets: list('secrets'),
                    appearance: keep('appearance'),
                    personality: keep('personality'),
                    hook: hook || base.hook || '',
                    sections: readSections(u, sectionSpec, base.sections),
                    sourceCard: base.sourceCard ? { ...base.sourceCard, mode: 'fit' } : base.sourceCard,
                },
                source: 'ai',
                portraitLook,
            };
        }
    } catch { /* fallback below */ }
    return { npc: base, source: 'deterministic', portraitLook };
}

const normCantrips = (list) => (Array.isArray(list) ? list : []).map(c => spellEntry(c, 'Cantrip'));

/** Seeds the draft's own trackers; a new PC also archives the ones seeded for the previous PC. */
function seedCharacterTrackers(store, cfg, draft, { ownerRole, seed }) {
    if (!cfg.modules?.customTrackers) return;
    const owner = String(draft.name || (ownerRole === 'pc' ? 'Hero' : 'Ally'));
    const delta = buildTrackerSeedDelta(seed ? draft.trackers : [], { owner, ownerRole, state: store.getState('customTrackers'), config: cfg });
    if (!delta) return;
    const n = delta.spawnTrackers.length + Object.keys(delta.trackers).length;
    store.recordUserEdit('customTrackers', {
        delta,
        summary: n ? `Seeded ${n} tracker(s) for ${owner}` : 'Archived the previous character\'s trackers',
    });
}

/**
 * Commits an edited character draft to rpgSheet (PC or Party), classSystem (class + race + companion),
 * economy (starting gear), customTrackers (the character's own trackers), optional Global Character Library, and optional ST Persona sync
 * (or, for drafts built from an ST card, an empty same-name persona that gets selected).
 */
export async function commitCharacterDraftToRuntime(runtime, draft, {
    target = 'pc',
    seedClassSystem = true,
    seedEconomyGear = true,
    seedTrackers = true,
    syncStPersona = false,
    preservePersonaDesc = false,
    createCardPersona = false,
    saveToLibrary = false,
    overwriteLibraryId = '',
} = {}) {
    if (!runtime?.store || !draft) return { ok: false, error: 'Missing runtime or draft' };
    const cfg = runtime.getConfig?.() || {};
    const store = runtime.store;
    const maxHp = Number(draft.maxHp ?? draft.hp?.max ?? draft.hp ?? 25);
    const curHp = Number(draft.hp?.current ?? draft.hp ?? maxHp);
    const maxWp = Number(draft.maxWillpower ?? draft.mp?.max ?? draft.willpower ?? 20);
    const curWp = Number(draft.willpower ?? draft.mp?.current ?? maxWp);
    const attributes = draft.attributes || draft.stats || {};
    const traits = (draft.traits || []).map(t => typeof t === 'string' ? { name: t, category: 'Trait', description: '', effect: '' } : t);
    const abilities = (draft.abilities || []).map(a => typeof a === 'string' ? { name: a, category: 'Active', description: '', effect: '' } : a);

    let libraryId = String(draft.libraryId || '');
    if (saveToLibrary) {
        try {
            const libRec = extractCharacterFromSheetUnit({
                ...draft,
                hp: curHp,
                maxHp,
                willpower: curWp,
                maxWillpower: maxWp,
                attributes,
                traits,
                abilities,
            }, {
                includeBuildSnapshot: true,
                rulesetId: cfg.rpg?.rulesetId || 'dnd_lite',
            });
            const saved = await saveCharacterToLibrary(libRec, { overwriteId: overwriteLibraryId || '' });
            if (saved?.id) libraryId = saved.id;
        } catch { /* non-fatal */ }
    }

    if (target === 'party') {
        store.recordUserEdit('rpgSheet', {
            delta: {
                partyAdd: [{
                    name: draft.name || 'Ally',
                    species: draft.species || '',
                    age: draft.age || '',
                    sex: draft.sex || '',
                    gender: draft.gender || '',
                    orientation: draft.orientation || '',
                    appearance: draft.appearance || '',
                    personality: draft.personality || '',
                    bio: draft.bio || '',
                    voice: draft.voice || '',
                    imageTags: draft.imageTags || '',
                    portrait: draft.portrait || '',
                    libraryId,
                    sections: draft.sections || {},
                    customSections: draft.customSections || [],
                    className: draft.className || 'Companion',
                    level: Number(draft.level || 1),
                    hp: curHp,
                    maxHp,
                    willpower: curWp,
                    maxWillpower: maxWp,
                    ac: Number(draft.ac ?? 12),
                    atkBonus: Number(draft.atkBonus ?? 3),
                    damage: String(draft.damage || '1d6+2'),
                    attributes,
                    saves: draft.saves || {},
                    skills: draft.skills || [],
                    traits,
                    abilities,
                    cantrips: normCantrips(draft.cantrips),
                    spellSlots: draft.spellSlots || {},
                    ...(draft.cardOverrides ? { cardOverrides: draft.cardOverrides } : {}),
                    ...(draft.customPools ? { customPools: draft.customPools } : {}),
                }],
            },
            summary: `Added party member ${draft.name}`,
        });
        const addedKey = Object.entries(store.getState('rpgSheet')?.party || {})
            .reverse()
            .find(([, m]) => m?.name === (draft.name || 'Ally'))?.[0];
        if (addedKey) grantCreationPoints(store, cfg, addedKey, draft);

        if (seedClassSystem && cfg.modules?.classSystem && cfg.classSystem?.trackCompanions) {
            const rpgNow = store.getState('rpgSheet');
            store.recordUserEdit('classSystem', {
                delta: { syncPartyCompanions: Object.values(rpgNow?.party || {}) },
                summary: `Synced companion ${draft.name} to Class System`,
            });
            if (draft.species && cfg.classSystem?.racesEnabled) {
                const sk = store.getState('skills');
                if (!sk?.races?.[slugifyRace(draft.species)]) {
                    store.recordUserEdit('skills', {
                        delta: { upsertRace: buildRaceDraft(draft.species, { owners: [{ type: 'character', name: draft.name }] }), force: false },
                        summary: `Draft race ${draft.species}`,
                    });
                }
                runtime.raceDrafts?.compileDrafts().catch(() => {});
            }
        }
        seedCharacterTrackers(store, cfg, draft, { ownerRole: 'party', seed: seedTrackers });
        runtime.refreshAllUi?.();
        return { ok: true, target: 'party', libraryId };
    }

    // Target === 'pc'
    store.recordUserEdit('rpgSheet', {
        delta: {
            pc: {
                name: draft.name || 'Hero',
                species: draft.species || '',
                age: draft.age || '',
                sex: draft.sex || '',
                gender: draft.gender || '',
                orientation: draft.orientation || '',
                appearance: draft.appearance || '',
                personality: draft.personality || '',
                bio: draft.bio || '',
                voice: draft.voice || '',
                imageTags: draft.imageTags || '',
                portrait: draft.portrait || '',
                libraryId,
                ...(draft.sections ? { sections: draft.sections } : {}),
                ...(draft.customSections ? { customSections: draft.customSections } : {}),
                className: draft.className || 'Adventurer',
                level: Number(draft.level || 1),
                hp: curHp,
                maxHp,
                willpower: curWp,
                maxWillpower: maxWp,
                attributes,
                ...(draft.saves ? { saves: draft.saves } : {}),
                ...(Array.isArray(draft.skills) && draft.skills.length ? { skills: draft.skills } : {}),
                traits,
                abilities,
                // Always written, so a new PC never keeps the previous (or default) PC's spells.
                cantrips: normCantrips(draft.cantrips),
                spellSlots: draft.spellSlots && typeof draft.spellSlots === 'object' ? draft.spellSlots : {},
                ...(Array.isArray(draft.gear) ? { gear: draft.gear } : {}),
                ...(draft.cardOverrides ? { cardOverrides: draft.cardOverrides } : {}),
                ...(draft.customPools ? { customPools: draft.customPools } : {}),
            },
        },
        summary: `Character Creator: ${draft.name}`,
    });
    grantCreationPoints(store, cfg, 'pc', draft);

    if (draft.worldSeed) {
        store.recordUserEdit('world', {
            delta: draft.worldSeed,
            summary: `Quick Start World: ${draft.worldSeed.location || 'Start'}`,
        });
    }

    if (seedClassSystem && cfg.modules?.classSystem) {
        if (draft.className) {
            store.recordUserEdit('classSystem', {
                delta: { transition: { targetName: draft.className, kind: 'base' } },
                summary: `Seeded class ${draft.className}`,
            });
        }
        if (draft.species && cfg.classSystem?.racesEnabled) {
            const sk = store.getState('skills');
            if (!sk?.races?.[slugifyRace(draft.species)]) {
                store.recordUserEdit('skills', {
                    delta: { upsertRace: buildRaceDraft(draft.species, { owners: [{ type: 'character', name: draft.name || 'Player' }] }), force: false },
                    summary: `Draft race ${draft.species}`,
                });
            }
            store.recordUserEdit('classSystem', {
                delta: { raceAction: { type: 'setRace', raceName: draft.species } },
                summary: `Seeded race ${draft.species}`,
            });
            // Compile the Draft in the background; the creator doesn't wait on the LLM.
            runtime.raceDrafts?.compileDrafts().catch(() => {});
        }
        runtime.syncClassToRpgSheet?.();
    }

    if (seedEconomyGear && cfg.modules?.economy && Array.isArray(draft.gear) && draft.gear.length) {
        store.recordUserEdit('economy', {
            delta: {
                addItems: draft.gear.map(g => (typeof g === 'string'
                    ? { name: g, category: 'gear', rarity: 'Common', qty: 1, value: 10 }
                    : g)),
            },
            summary: `Seeded ${draft.gear.length} starting gear item(s)`,
        });
    }

    seedCharacterTrackers(store, cfg, draft, { ownerRole: 'pc', seed: seedTrackers });

    if (syncStPersona && draft.name) {
        await activateSillyTavernPersona(draft.name, {
            preserveExistingDescription: Boolean(preservePersonaDesc || draft.fromStPersona),
            lockToChat: true,
        }).catch(() => {});
    } else if (createCardPersona && draft.name) {
        // Built from an ST character card: give the player a persona of the same name and select it.
        // Reuses a persona that already has that name and keeps its description; a new one starts empty.
        await activateSillyTavernPersona(draft.name, {
            preserveExistingDescription: true,
            lockToChat: false,
        }).catch(() => {});
    }

    runtime.refreshAllUi?.();
    return { ok: true, target: 'pc', libraryId };
}
