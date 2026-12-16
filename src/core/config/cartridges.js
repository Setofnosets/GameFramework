/**
 * Game Cartridges — Portable, Selective Campaign & System Preset Bundles.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';

export const CARTRIDGE_FORMAT = 'GameFramework.Cartridge';
export const CARTRIDGE_VERSION = 1;

export const CARTRIDGE_GROUPS = [
    'blueprints',
    'trackers',
    'writing',
    'rpgCombat',
    'classCodex',
    'skillRegistry',
    'scripts',
    'decisions',
];

/**
 * Exports a portable Game Cartridge JSON object containing only the selected groups.
 */
export function exportCartridge({
    name = 'Untitled Cartridge',
    description = '',
    config = {},
    classCodex = null,
    skillRegistry = null,
    scripts = null,
    groups = CARTRIDGE_GROUPS,
} = {}) {
    const selected = Array.isArray(groups)
        ? groups.filter(g => CARTRIDGE_GROUPS.includes(g))
        : [...CARTRIDGE_GROUPS];

    const payload = {};
    const pickKeys = (obj, keys) => {
        const out = {};
        for (const k of keys) {
            if (obj?.[k] !== undefined) out[k] = deepClone(obj[k]);
        }
        return Object.keys(out).length ? out : undefined;
    };
    for (const g of selected) {
        if (g === 'blueprints') {
            const val = config?.blueprints !== undefined ? deepClone(config.blueprints) : pickKeys(config, ['blueprintId', 'modules', 'tokenBudget']);
            if (val !== undefined) payload.blueprints = val;
        } else if (g === 'trackers') {
            const val = config?.trackers !== undefined ? deepClone(config.trackers) : pickKeys(config, ['world', 'bonds', 'notebook', 'npcs', 'customTrackers', 'chatter']);
            if (val !== undefined) payload.trackers = val;
        } else if (g === 'writing') {
            const val = config?.writing !== undefined ? deepClone(config.writing) : pickKeys(config, ['writingCraft', 'cyoa']);
            if (val !== undefined) payload.writing = val;
        } else if (g === 'rpgCombat') {
            const val = config?.rpgCombat !== undefined ? deepClone(config.rpgCombat) : pickKeys(config, ['diceStrictness', 'rpg', 'classSystem', 'combat', 'lorebook', 'worldProgression']);
            if (val !== undefined) payload.rpgCombat = val;
        } else if (g === 'classCodex') {
            const val = classCodex ?? config?.classCodex;
            if (val !== undefined && val !== null) payload.classCodex = deepClone(val);
        } else if (g === 'skillRegistry') {
            const val = skillRegistry ?? config?.skillRegistry;
            if (val !== undefined && val !== null) payload.skillRegistry = deepClone(val);
        } else if (g === 'scripts') {
            const val = scripts ?? config?.scripts;
            if (val !== undefined && val !== null) payload.scripts = deepClone(val);
        } else if (g === 'decisions') {
            const val = config?.decisions;
            if (val !== undefined && val !== null) {
                const clean = deepClone(val);
                if (clean && typeof clean === 'object' && !Array.isArray(clean)) {
                    clean.apiKey = '';
                }
                payload.decisions = clean;
            }
        }
    }

    return {
        format: CARTRIDGE_FORMAT,
        version: CARTRIDGE_VERSION,
        name: String(name || 'Untitled Cartridge'),
        description: String(description || ''),
        exportedAt: new Date().toISOString(),
        groups: Object.keys(payload),
        payload,
    };
}

/**
 * Validates a raw cartridge object or JSON string.
 */
export function validateCartridge(raw) {
    let parsed = raw;
    if (typeof raw === 'string') {
        try {
            parsed = JSON.parse(raw);
        } catch (err) {
            return { ok: false, error: `Invalid cartridge JSON: ${err?.message || err}`, cartridge: null, availableGroups: [] };
        }
    }
    if (!parsed || typeof parsed !== 'object') {
        return { ok: false, error: 'Cartridge must be a JSON object', cartridge: null, availableGroups: [] };
    }
    if (parsed.format && parsed.format !== CARTRIDGE_FORMAT) {
        return { ok: false, error: `Unsupported cartridge format: ${parsed.format}`, cartridge: null, availableGroups: [] };
    }
    if (!parsed.payload || typeof parsed.payload !== 'object') {
        return { ok: false, error: 'Cartridge missing payload object', cartridge: null, availableGroups: [] };
    }

    const availableGroups = Object.keys(parsed.payload).filter(g => CARTRIDGE_GROUPS.includes(g));
    if (!availableGroups.length) {
        return { ok: false, error: 'Cartridge contains no recognized groups', cartridge: null, availableGroups: [] };
    }

    return {
        ok: true,
        error: null,
        cartridge: deepClone(parsed),
        availableGroups,
    };
}

/**
 * Selectively merges chosen cartridge groups into a cloned targetConfig.
 * Returns { ok, config, appliedGroups, skippedGroups, extras }.
 */
export function applyCartridgeSelective(targetConfig = {}, rawCartridge, selectedGroups = null) {
    const check = validateCartridge(rawCartridge);
    if (!check.ok) {
        return {
            ok: false,
            error: check.error,
            config: deepClone(targetConfig || {}),
            appliedGroups: [],
            skippedGroups: [],
            extras: {},
        };
    }

    const nextConfig = deepClone(targetConfig || {});
    const wanted = Array.isArray(selectedGroups) && selectedGroups.length
        ? selectedGroups.filter(g => CARTRIDGE_GROUPS.includes(g))
        : check.availableGroups;

    const appliedGroups = [];
    const skippedGroups = [];
    const extras = {};

    const GROUP_TOP_LEVEL_KEYS = {
        blueprints: ['blueprintId', 'modules', 'tokenBudget'],
        trackers: ['world', 'bonds', 'notebook', 'npcs', 'customTrackers', 'chatter'],
        writing: ['writingCraft', 'cyoa'],
        rpgCombat: ['diceStrictness', 'rpg', 'classSystem', 'combat', 'lorebook', 'worldProgression'],
    };

    for (const group of wanted) {
        if (check.cartridge.payload[group] === undefined) {
            skippedGroups.push(group);
            continue;
        }
        const value = deepClone(check.cartridge.payload[group]);
        if (GROUP_TOP_LEVEL_KEYS[group]) {
            const topKeys = GROUP_TOP_LEVEL_KEYS[group];
            const isPlainObj = value && typeof value === 'object' && !Array.isArray(value);
            const hasTopKeys = isPlainObj && topKeys.some(k => value[k] !== undefined);
            if (hasTopKeys) {
                for (const k of topKeys) {
                    if (value[k] === undefined) continue;
                    if (value[k] && typeof value[k] === 'object' && !Array.isArray(value[k])) {
                        nextConfig[k] = { ...(nextConfig[k] || {}), ...value[k] };
                    } else {
                        nextConfig[k] = value[k];
                    }
                }
                if (targetConfig && targetConfig[group] !== undefined) {
                    nextConfig[group] = value;
                }
            } else {
                nextConfig[group] = value;
            }
        } else {
            // classCodex, skillRegistry, scripts, decisions live both in extras and optionally on config
            if (group === 'scripts' && value && typeof value === 'object' && !Array.isArray(value)) {
                const scriptsObj = (value.scripts && typeof value.scripts === 'object') ? value.scripts : value;
                nextConfig.scripts = { ...(nextConfig.scripts || {}), ...scriptsObj };
            } else if (group === 'decisions' && value && typeof value === 'object' && !Array.isArray(value)) {
                const prev = nextConfig.decisions && typeof nextConfig.decisions === 'object' ? nextConfig.decisions : {};
                nextConfig.decisions = {
                    ...prev,
                    ...value,
                    apiKey: value.apiKey || prev.apiKey || '',
                    tasks: { ...(prev.tasks || {}), ...(value.tasks || {}) },
                };
            } else {
                nextConfig[group] = value;
            }
            extras[group] = value;
        }
        appliedGroups.push(group);
    }

    return {
        ok: true,
        error: null,
        config: nextConfig,
        appliedGroups,
        skippedGroups,
        extras,
    };
}
