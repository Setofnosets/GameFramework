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
    for (const g of selected) {
        if (g === 'blueprints' && config?.blueprints !== undefined) {
            payload.blueprints = deepClone(config.blueprints);
        } else if (g === 'trackers' && config?.trackers !== undefined) {
            payload.trackers = deepClone(config.trackers);
        } else if (g === 'writing' && config?.writing !== undefined) {
            payload.writing = deepClone(config.writing);
        } else if (g === 'rpgCombat' && config?.rpgCombat !== undefined) {
            payload.rpgCombat = deepClone(config.rpgCombat);
        } else if (g === 'classCodex') {
            const val = classCodex ?? config?.classCodex;
            if (val !== undefined && val !== null) payload.classCodex = deepClone(val);
        } else if (g === 'skillRegistry') {
            const val = skillRegistry ?? config?.skillRegistry;
            if (val !== undefined && val !== null) payload.skillRegistry = deepClone(val);
        } else if (g === 'scripts') {
            const val = scripts ?? config?.scripts;
            if (val !== undefined && val !== null) payload.scripts = deepClone(val);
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

    for (const group of wanted) {
        if (check.cartridge.payload[group] === undefined) {
            skippedGroups.push(group);
            continue;
        }
        const value = deepClone(check.cartridge.payload[group]);
        if (['blueprints', 'trackers', 'writing', 'rpgCombat'].includes(group)) {
            nextConfig[group] = value;
        } else {
            // classCodex, skillRegistry, scripts live both in extras and optionally on config
            nextConfig[group] = value;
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
