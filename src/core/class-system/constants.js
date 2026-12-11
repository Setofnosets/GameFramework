/**
 * Dynamic Class System Constants (ported from Combat-Multihog PRs #30-#35).
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

export const CLASS_SYSTEM_VERSION = 1;

export const CLASS_MASTERY_TIERS = [
    { id: 'novice', label: 'Novice', min: 0, max: 24 },
    { id: 'apprentice', label: 'Apprentice', min: 25, max: 49 },
    { id: 'adept', label: 'Adept', min: 50, max: 74 },
    { id: 'expert', label: 'Expert', min: 75, max: 99 },
    { id: 'mastered', label: 'Mastered', min: 100, max: 100 },
];

export const CLASS_MASTERY_TICK_AMOUNTS = {
    minor: 5,
    moderate: 12,
    major: 25,
    combatMinion: 6,
    combatSoldier: 8,
    combatElite: 12,
    combatBoss: 18,
    combatLegendary: 25,
    skillUse: 3,
    skillUseEncounterCap: 9,
    levelUp: 15,
};

export const CLASS_MAX_CUMULATIVE_SAVE_BONUS = 2;
export const CLASS_MAX_CUMULATIVE_SKILL_BONUS = 3;

export const CLASS_AMBITION_MAX_HOOKS_PER_STEP = 3;
export const CLASS_AMBITION_MAX_GENERAL_HOOKS = 4;
export const CLASS_SYSTEM_MAX_COMPANIONS = 24;
export const CLASS_SYSTEM_MAX_NPC_CONTEXT = 6;

export const RACE_KINDS = ['base', 'evolution', 'forced', 'hybrid'];
export const CLASS_RACE_DEFAULT_AWAKEN_LEVEL = 5;
export const MAX_REGISTRY_RACES = 80;

export const LEWD_DISCOVERY_RE = /\b(succubus|incubus|courtesan|seductress|seducer|concubine|prostitute|harlot|whore|bimbo|slut|lewd|erotic|lust|pleasure\s+mage|sex\s+mage|tentacle|bondage)\b/i;
export const FORCED_SUPPRESS_RE = /\b(suppress|sealed|stripped|overwrit|bound|cursed\s+seal|enslav|collar|curse)\b/i;
