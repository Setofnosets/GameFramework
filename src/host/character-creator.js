/**
 * AI-Assisted Character Creator & Instant Action Quick Start Campaign Builder.
 * Falls back cleanly to rich genre-tuned deterministic templates when offline or LLM fails.
 */

import { sendLlmRequest } from './st.js';
import { parseClerkResponse } from '../modules/clerk-protocol.js';

export const CREATOR_GENRES = ['fantasy', 'modern', 'scifi', 'horror', 'isekai'];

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

    if (schema && Array.isArray(schema.stats) && schema.stats.length) {
        const mapped = {};
        for (const st of schema.stats) {
            const key = typeof st === 'string' ? st : (st?.id || st?.key || st?.name);
            if (!key) continue;
            mapped[key] = base[key.toUpperCase()] ?? (10 + bonus);
        }
        return mapped;
    }
    return base;
}

export function buildDeterministicCharacter({
    name = '',
    genre = 'fantasy',
    archetype = '',
    level = 1,
    gearTier = 'starter',
    schema = null,
} = {}) {
    const safeGenre = CREATOR_GENRES.includes(genre) ? genre : 'fantasy';
    const tpl = GENRE_TEMPLATES[safeGenre];
    const lvl = Math.max(1, Math.min(20, Number(level) || 1));
    const tier = ['starter', 'standard', 'veteran'].includes(gearTier) ? gearTier : 'starter';
    const hpMax = 20 + lvl * 8;
    const mpMax = 10 + lvl * 5;

    return {
        name: String(name || tpl.defaultName).trim(),
        genre: safeGenre,
        archetype: String(archetype || tpl.archetype).trim(),
        className: tpl.className,
        level: lvl,
        gearTier: tier,
        hp: { current: hpMax, max: hpMax },
        mp: { current: mpMax, max: mpMax },
        stats: buildStatsForLevel(lvl, schema),
        bio: tpl.bio,
        gear: [...(tpl.gearByTier[tier] || tpl.gearByTier.starter)],
        traits: [...tpl.traits],
        abilities: [...tpl.abilities],
        source: 'deterministic',
    };
}

/**
 * Generates a complete PC via LLM with automatic rich deterministic offline fallback.
 */
export async function generateCharacterWithAi({
    name = '',
    genre = 'fantasy',
    archetype = '',
    level = 1,
    gearTier = 'starter',
    schema = null,
    profileId = '',
    maxTokens = 1600,
} = {}) {
    const fallback = buildDeterministicCharacter({ name, genre, archetype, level, gearTier, schema });

    if (typeof sendLlmRequest !== 'function') {
        return fallback;
    }

    try {
        const raw = await sendLlmRequest({
            profileId,
            maxTokens,
            messages: [
                {
                    role: 'system',
                    content: 'You are an RPG Character Creator. Return ONLY valid JSON: { "name": "...", "className": "...", "bio": "...", "stats": { "STR": 12, "DEX": 14, "CON": 12, "INT": 10, "WIS": 10, "CHA": 11 }, "gear": ["..."], "traits": ["..."], "abilities": ["..."] }',
                },
                {
                    role: 'user',
                    content: `Create a Level ${fallback.level} ${fallback.genre} character.\nName: ${name || '(invent fitting name)'}\nArchetype: ${archetype || fallback.archetype}\nGear Tier: ${fallback.gearTier}`,
                },
            ],
        });

        const parsed = parseClerkResponse(raw);
        if (!parsed.ok || !parsed.updates || typeof parsed.updates !== 'object') {
            return fallback;
        }
        const u = parsed.updates;
        return {
            ...fallback,
            name: String(u.name || fallback.name),
            className: String(u.className || fallback.className),
            bio: String(u.bio || fallback.bio),
            stats: (u.stats && typeof u.stats === 'object') ? { ...fallback.stats, ...u.stats } : fallback.stats,
            gear: Array.isArray(u.gear) && u.gear.length ? u.gear.map(String) : fallback.gear,
            traits: Array.isArray(u.traits) && u.traits.length ? u.traits.map(String) : fallback.traits,
            abilities: Array.isArray(u.abilities) && u.abilities.length ? u.abilities.map(String) : fallback.abilities,
            source: 'ai',
        };
    } catch {
        return fallback;
    }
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
