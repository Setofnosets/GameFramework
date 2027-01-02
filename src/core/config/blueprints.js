/**
 * Module catalog, 5 Starter Blueprints, and Per-Tab Scope (Character vs Global) config resolver.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import { createDefaultDecisionsConfig } from '../decisions/decisions.js';
import { mergeLorebookConfig } from '../lorebook/schema.js';
import { DEFAULT_DEFEAT_CONFIG } from '../../modules/defeat.js';
import { DEFAULT_PLANNING_CONFIG } from '../../modules/planning.js';

export const MODULE_CATALOG = {
    world: { id: 'world', label: 'World State & Outfits', phase: 1, category: 'trackers', defaultEnabled: true },
    notebook: { id: 'notebook', label: "Author's Notebook", phase: 1, category: 'trackers', defaultEnabled: false },
    bonds: { id: 'bonds', label: 'Bonds & Relationships', phase: 1, category: 'trackers', defaultEnabled: true },
    npcs: { id: 'npcs', label: 'Unified NPC Registry', phase: 1, category: 'world', defaultEnabled: true },
    customTrackers: { id: 'customTrackers', label: 'Custom Schema Trackers', phase: 1, category: 'trackers', defaultEnabled: false },
    chatter: { id: 'chatter', label: 'NPC Inner Chatter', phase: 1, category: 'trackers', defaultEnabled: false },
    cyoa: { id: 'cyoa', label: 'Inline CYOA Choices', phase: 1, category: 'narrative', defaultEnabled: false },
    writingCraft: { id: 'writingCraft', label: 'Writing Craft & Rules (Opt-In)', phase: 1, category: 'narrative', defaultEnabled: false },

    // Phase 2 active modules
    lorebookAgent: { id: 'lorebookAgent', label: 'Lorebook Agent & External Indexer', phase: 2, category: 'world', defaultEnabled: false },
    factions: { id: 'factions', label: 'Factions & Reputation', phase: 2, category: 'world', defaultEnabled: false },
    worldProgression: { id: 'worldProgression', label: 'Clock-Driven World Progression', phase: 2, category: 'world', defaultEnabled: false },
    rpgSheet: { id: 'rpgSheet', label: 'RPG Sheet, Party & Quests', phase: 2, category: 'rpg', defaultEnabled: false },
    classSystem: { id: 'classSystem', label: 'Dynamic Class System & Codex', phase: 2, category: 'rpg', defaultEnabled: false },
    economy: { id: 'economy', label: 'Inventory, Economy & Shops', phase: 2, category: 'rpg', defaultEnabled: false },
    combat: { id: 'combat', label: 'Tactical / Traditional / Lewd Combat', phase: 2, category: 'rpg', defaultEnabled: false },
    narratedCombat: { id: 'narratedCombat', label: 'Narrated Combat Tracker (enemy HP, stats, skills)', phase: 2, category: 'rpg', defaultEnabled: false },
    defeat: { id: 'defeat', label: 'Defeat State (losses that stick)', phase: 2, category: 'narrative', defaultEnabled: false },
    planning: { id: 'planning', label: 'Story Plans (experimental: small hints towards later story beats)', phase: 2, category: 'narrative', defaultEnabled: false },
    // Phase 3 active module
    scripting: { id: 'scripting', label: 'Two-Tier Card Scripting & EventPacks', phase: 3, category: 'scripting', defaultEnabled: false },
    // Phase 4 active module
    dungeonMaps: { id: 'dungeonMaps', label: 'Dungeon Reality & Map Evolution', phase: 4, category: 'world', defaultEnabled: false },
};

export const BLUEPRINTS = {
    lite_rp: {
        id: 'lite_rp',
        name: 'Lite RP / Slice of Life',
        description: 'Moderate tracking: World State, Outfits, Bonds, NPC Registry, and optional Writing Craft. Zero combat/dice.',
        tokenBudget: 800,
        diceStrictness: 'off',
        modules: {
            world: true,
            notebook: false,
            bonds: true,
            npcs: true,
            customTrackers: false,
            chatter: false,
            cyoa: false,
            writingCraft: false,
        },
    },
    narrative_adventure: {
        id: 'narrative_adventure',
        name: 'Narrative Adventure',
        description: 'Story-forward tracking with Author\'s Notebook, Inline CYOA, World/Outfits, Bonds, and NPC Registry.',
        tokenBudget: 1600,
        diceStrictness: 'dramatic',
        modules: {
            world: true,
            notebook: true,
            bonds: true,
            npcs: true,
            customTrackers: true,
            chatter: false,
            cyoa: true,
            writingCraft: false,
            lorebookAgent: true,
            factions: true,
            worldProgression: true,
            rpgSheet: false,
            economy: false,
            combat: false,
            defeat: true,
        },
    },
    full_rpg: {
        id: 'full_rpg',
        name: 'Full Tabletop RPG',
        description: 'Full game-like environment: RPG Sheet, Party, Quests, Economy/Shops, Factions, Lorebook Agent, World Progression & Combat Boards.',
        tokenBudget: 2600,
        diceStrictness: 'full',
        modules: {
            world: true,
            notebook: true,
            bonds: true,
            npcs: true,
            customTrackers: true,
            chatter: false,
            cyoa: true,
            writingCraft: false,
            lorebookAgent: true,
            factions: true,
            worldProgression: true,
            rpgSheet: true,
            classSystem: true,
            economy: true,
            combat: true,
            defeat: true,
            dungeonMaps: true,
        },
    },
    narrator_companion: {
        id: 'narrator_companion',
        name: 'Narrator Card Companion',
        description: 'Tuned for large narrator cards with their own presets/lorebooks. Tracks World/Outfits/NPCs/Factions & non-destructively indexes card lorebooks.',
        tokenBudget: 1800,
        diceStrictness: 'dramatic',
        modules: {
            world: true,
            notebook: true,
            bonds: true,
            npcs: true,
            customTrackers: false,
            chatter: false,
            cyoa: false,
            writingCraft: false,
            lorebookAgent: true,
            factions: true,
            worldProgression: true,
            rpgSheet: false,
            economy: false,
            combat: false,
        },
    },
    scripted_game: {
        id: 'scripted_game',
        name: 'Scripted / MVU-Style Game',
        description: 'Designed for custom schema trackers and Phase 3 EventPacks + JS/Pyodide Card Scripts.',
        tokenBudget: 2000,
        diceStrictness: 'full',
        modules: {
            world: true,
            notebook: false,
            bonds: true,
            npcs: true,
            customTrackers: true,
            chatter: false,
            cyoa: true,
            writingCraft: false,
            scripting: true,
        },
    },
};

export const DECISIONS_CONNECTION_KEYS = ['mode', 'endpointUrl', 'apiKey', 'model', 'fallbackProfileId', 'timeoutMs'];
export const DECISIONS_POLICY_KEYS = ['enabled', 'tasks', 'customList'];

export const TAB_SUBKEYS = {
    workers: { decisions: DECISIONS_CONNECTION_KEYS },
    decisions: { decisions: DECISIONS_POLICY_KEYS },
};

export const TAB_CONFIG_KEYS = {
    blueprints: ['blueprintId', 'modules'],
    workers: ['workers', 'decisions'],
    decisions: ['decisions'],
    trackers: ['world', 'bonds', 'notebook', 'customTrackers', 'chatter', 'worldProgression', 'planning'],
    npcs: ['npcs'],
    lorebook: ['lorebook'],
    writing: ['writingCraft'],
    cyoa: ['cyoa'],
    rpgCombat: ['diceStrictness', 'rpg', 'classSystem', 'combat', 'defeat'],
    scripts: ['scripts'],
    mapsVisuals: ['maps', 'visuals'],
    xray: ['tokenBudget'],
    appearance: ['ui'],
};

/** Full on/off map for a blueprint: modules it doesn't mention are off. */
export function blueprintModules(blueprintId) {
    const bp = BLUEPRINTS[blueprintId] || BLUEPRINTS.lite_rp;
    return {
        ...Object.fromEntries(Object.keys(MODULE_CATALOG).map(id => [id, false])),
        ...bp.modules,
    };
}

export function createDefaultConfig(blueprintId = 'lite_rp') {
    const bp = BLUEPRINTS[blueprintId] || BLUEPRINTS.lite_rp;
    return {
        enabled: true,
        blueprintId: bp.id,
        modules: blueprintModules(bp.id),
        diceStrictness: bp.diceStrictness,
        tokenBudget: bp.tokenBudget,
        workers: {
            defaultClerkProfileId: '',
            maxTokens: 4000,
            sendGuardTimeoutMs: 30000,
            autoRunClerk: true,
            overrides: {
                lorebookAgent: '',
                worldProgression: '',
                combatAi: '',
                wizards: '',
                cardParser: '',
                portraitReader: '',
                castingDirector: '',
                offscreenLife: '',
                planner: '',
                maps: '',
            },
        },
        decisions: createDefaultDecisionsConfig(),
        world: {
            timeFormat: 'day_12h',
            staleAfterTurns: 8,
            maxThreads: 4,
            maxTimers: 3,
            maxOffscreen: 4,
        },
        bonds: {
            packs: ['romance'],
            maxDeltaPerTurn: 15,
            customFields: [],
        },
        notebook: {
            maxTruths: 4,
        },
        npcs: {
            injectionLimit: 3,
            maxStubs: 10,
            dialogueColors: true, // each saved NPC's spoken lines in their own color
            cardSections: { custom: [], overrides: {}, order: [] },
            casting: {
                enabled: false,
                everyTurns: 4,
                onSceneChange: true,
            },
            life: {
                enabled: false,
                everyTurns: 10,
                everyHours: 12,
                batchSize: 4,
            },
        },
        customTrackers: {
            schemas: [],
            dynamicEnabled: false,
            maxTemporary: 4,
            maxPermanent: 4,
        },
        chatter: {
            maxWords: 30,
        },
        rpg: {
            rulesetId: 'dnd_lite',
            autoPlayerCard: true,
            autoPersonaFromCard: false,
            customSchemas: {},
        },
        classSystem: {
            requireCapstone: false,
            allowLewdClasses: false,
            sandboxBypass: false,
            floatingWidget: false,
            parseInlineAnnotations: false,
            lorebooksEnabled: true,
            lorebookFilter: [],
            lorebookKeywords: false,
            masterySpeed: 1,
            trackCompanions: false,
            racesEnabled: false,
            raceEvolutionsEnabled: false,
            transformationsEnabled: false,
            campaignRecords: true,
            injectCharacterCards: false,
            characterCardFilter: [],
        },
        defeat: deepClone(DEFAULT_DEFEAT_CONFIG),
        planning: deepClone(DEFAULT_PLANNING_CONFIG),
        combat: {
            style: 'tactical', // 'narration' | 'tactical' | 'traditional'
            gridSize: 10,
            turnStyle: 'phased', // 'phased' | 'initiative'
            pacing: 'standard', // 'standard' | 'gritty' | 'forgiving'
            deployment: true, // Tactical: place allies before the first round
            architect: false, // Generate enemies from the scene with an LLM call (Narration-tracked enemies are always reused)
            narratedTracker: true, // Legacy: pre-module configs only. Now `modules.narratedCombat`.
            lewdEnabled: false,
            lewdTriggerMode: 'competitions', // 'competitions' | 'always'
            lewdControlMode: 'auto', // 'auto' | 'player-all' | 'ai-others'
        },
        lorebook: mergeLorebookConfig(),
        worldProgression: {
            intervalHours: 24,
            autoRun: true,
        },
        scripts: {
            pyodideBaseUrl: 'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/',
            mvuCoexistence: false,
            library: [],
        },
        maps: {
            evolutionIntervalHours: 12,
        },
        visuals: {
            autoTrigger: 'manual', // 'manual' | 'on_change' | 'every_n'
            everyNTurns: 3,
            stylePrefix: 'masterpiece, detailed illustration',
            sdQuiet: true,
        },
        cyoa: {
            keepLastTurns: 4,
            targetCount: 4,
            slots: [
                { type: 'NORMAL', label: 'Direct Action' },
                { type: 'NORMAL', label: 'Dialogue / Social' },
                { type: 'NARRATIVE', label: 'Cautious / Investigative' },
                { type: 'NARRATIVE', label: 'Bold / Unexpected' },
            ],
        },
        writingCraft: {
            enabled: false,
            storyConfig: {
                pov: 'third person',
                pace: 'steady',
                length: 'flexible',
                genre: '',
                culture: '',
                era: '',
                focus: '',
                tone: '',
                narratorPresence: '',
                npcSpeechStyle: '',
                npcDisposition: '',
                difficulty: '',
                friction: '',
                explicitness: '',
            },
            styleId: 'none',
            customStyle: '',
            dnRatio: 'balanced',
            banListMode: 'off', // 'off' | 'short' | 'full'
            customBannedPhrases: [],
            addons: {
                strictUserAgency: true,
                noPlotArmor: false,
                immersiveHtml: false,
                thinkingCap: false,
            },
        },
        ui: {
            theme: 'obsidian',
            accentColor: '#7c8cff',
            showHud: true,
            showPresentBar: true,
            showReplyPill: true,
        },
    };
}

export function applyBlueprintToConfig(config, blueprintId) {
    const bp = BLUEPRINTS[blueprintId];
    if (!bp) return deepClone(config);
    const next = deepClone(config);
    next.blueprintId = bp.id;
    next.modules = blueprintModules(bp.id);
    next.tokenBudget = bp.tokenBudget;
    next.diceStrictness = bp.diceStrictness;
    return next;
}

/**
 * Resolves effective config by combining globalConfig and charConfig according to per-tab scope.
 * tabScopes: Record<tabId, 'global' | 'character'>
 */
export function resolveEffectiveConfig(globalConfig, charConfig = null, tabScopes = {}) {
    const base = deepClone(globalConfig || createDefaultConfig());
    if (!charConfig) return base;

    for (const [tabId, keys] of Object.entries(TAB_CONFIG_KEYS)) {
        const scope = tabScopes[tabId] || 'global';
        if (scope !== 'character') continue;
        for (const k of keys) {
            if (charConfig[k] === undefined) continue;
            const subkeys = TAB_SUBKEYS[tabId]?.[k];
            if (Array.isArray(subkeys)) {
                if (!base[k] || typeof base[k] !== 'object') base[k] = {};
                if (charConfig[k] && typeof charConfig[k] === 'object') {
                    for (const sk of subkeys) {
                        if (charConfig[k][sk] !== undefined) {
                            base[k][sk] = deepClone(charConfig[k][sk]);
                        }
                    }
                }
            } else {
                base[k] = deepClone(charConfig[k]);
            }
        }
    }
    if (typeof charConfig.enabled === 'boolean' && tabScopes.blueprints === 'character') {
        base.enabled = charConfig.enabled;
    }
    return base;
}
