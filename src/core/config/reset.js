/**
 * Restore-to-defaults and Copy-from-Global for settings tabs.
 * Things the user made (scripts, rulesets, trackers...) share config keys with plain settings, so they
 * are listed here and kept unless the caller explicitly replaces them.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import { RULESET_PACKS } from '../rulesets/rulesets.js';
import { TAB_CONFIG_KEYS, TAB_SUBKEYS } from './blueprints.js';

/** Per tab: config paths holding user-made content, and how to name them in the dialog. */
export const TAB_USER_CONTENT = {
    workers: [
        { path: ['workers', 'defaultClerkProfileId'], label: 'default connection profile' },
        { path: ['workers', 'overrides'], label: 'per-worker connection profiles' },
        { path: ['decisions', 'apiKey'], label: 'Decisions API key' },
    ],
    decisions: [
        { path: ['decisions', 'customList'], label: 'custom decisions list' },
        { path: ['decisions', 'tasks', 'branchResolution', 'steeringNotes'], label: 'branch steering house rules' },
        { path: ['decisions', 'tasks', 'branchResolution', 'proposalGuidance'], label: 'branch proposal guidance' },
    ],
    trackers: [
        { path: ['customTrackers', 'schemas'], label: 'custom trackers' },
        { path: ['bonds', 'customFields'], label: 'custom bond fields' },
    ],
    npcs: [
        { path: ['npcs', 'cardSections'], label: 'NPC card section customizations' },
    ],
    lorebook: [
        { path: ['lorebook', 'campaignPrefix'], label: 'campaign lorebook prefix' },
        { path: ['lorebook', 'managedBooks'], label: 'managed lorebooks' },
    ],
    writing: [
        { path: ['writingCraft', 'customStyle'], label: 'custom style notes' },
        { path: ['writingCraft', 'customBannedPhrases'], label: 'custom banned phrases' },
    ],
    rpgCombat: [
        { path: ['rpg', 'customSchemas'], label: 'custom rulesets' },
    ],
    scripts: [
        { path: ['scripts', 'library'], label: 'scripts' },
    ],
};

function getPath(obj, path) {
    return path.reduce((o, k) => o?.[k], obj);
}

function setPath(obj, path, value) {
    let o = obj;
    for (const k of path.slice(0, -1)) {
        if (!o[k] || typeof o[k] !== 'object') o[k] = {};
        o = o[k];
    }
    o[path[path.length - 1]] = value;
}

/** True for '', null, [], {} and objects holding only such values (e.g. untouched cardSections). */
function isBlank(v) {
    if (v === undefined || v === null || v === '') return true;
    if (Array.isArray(v)) return v.length === 0;
    if (typeof v === 'object') return Object.values(v).every(isBlank);
    return false;
}

function sameValue(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}

/** Names of the user-made content `target` has in these tabs that a full replace with `source` would lose. */
export function listUserContent(target, source, tabIds) {
    const out = [];
    for (const tabId of tabIds) {
        for (const { path, label } of TAB_USER_CONTENT[tabId] || []) {
            const value = getPath(target, path);
            if (isBlank(value) || sameValue(value, getPath(source, path))) continue;
            const count = Array.isArray(value) ? value.length
                : path[path.length - 1] === 'customSchemas' ? Object.keys(value).length : 0;
            out.push(count ? `${label} (${count})` : label);
        }
    }
    return out;
}

/** The ruleset `source` would activate, when it differs from the one `target` uses. Null otherwise. */
export function getRulesetChange(target, source, tabIds) {
    if (!tabIds.includes('rpgCombat')) return null;
    const from = target?.rpg?.rulesetId || 'dnd_lite';
    const to = source?.rpg?.rulesetId || 'dnd_lite';
    if (from === to) return null;
    const nameOf = (cfg, id) => (cfg?.rpg?.customSchemas?.[id] || RULESET_PACKS[id])?.name || id;
    return {
        from,
        to,
        fromName: nameOf(target, from),
        toName: nameOf(source, to),
        // Replacing custom rulesets removes the active one, so it can't stay selected.
        forcedByReplace: !RULESET_PACKS[from] && !source?.rpg?.customSchemas?.[from],
    };
}

/**
 * Computes the new values for every config key the given tabs own, taken from `source` (factory
 * defaults, or the Global config). Does not modify its inputs.
 * @param {{ replaceContent?: boolean, switchRuleset?: boolean }} [opts]
 * @returns {Record<string, any>} config key -> new value
 */
export function buildTabPatch(target, source, tabIds, { replaceContent = false, switchRuleset = false } = {}) {
    const patch = {};
    for (const tabId of tabIds) {
        for (const key of TAB_CONFIG_KEYS[tabId] || []) {
            if (source?.[key] === undefined) continue;
            const subkeys = TAB_SUBKEYS[tabId]?.[key];
            if (Array.isArray(subkeys)) {
                if (!patch[key] || typeof patch[key] !== 'object') {
                    patch[key] = deepClone(target?.[key] && typeof target[key] === 'object' ? target[key] : {});
                }
                for (const sk of subkeys) {
                    if (source[key]?.[sk] !== undefined) {
                        patch[key][sk] = deepClone(source[key][sk]);
                    } else {
                        delete patch[key][sk];
                    }
                }
            } else {
                patch[key] = deepClone(source[key]);
            }
        }
        if (replaceContent) continue;
        for (const { path } of TAB_USER_CONTENT[tabId] || []) {
            const mine = getPath(target, path);
            if (!isBlank(mine)) setPath(patch, path, deepClone(mine));
        }
    }

    const change = getRulesetChange(target, source, tabIds);
    if (change) {
        if (switchRuleset || (replaceContent && change.forcedByReplace)) {
            // The new ruleset may be a custom one the kept list doesn't have yet.
            const schema = source?.rpg?.customSchemas?.[change.to];
            if (schema && !patch.rpg.customSchemas?.[change.to]) {
                patch.rpg.customSchemas = { ...(patch.rpg.customSchemas || {}), [change.to]: deepClone(schema) };
            }
        } else {
            patch.rpg.rulesetId = change.from;
        }
    }
    return patch;
}
