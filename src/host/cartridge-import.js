/**
 * Writes the settings groups of a Game Cartridge into the config of the open card, or into Global without one.
 * classCodex and skillRegistry are chat state, not settings; the import window records those itself.
 */

import { applyImport } from './storage.js';
import { TAB_CONFIG_KEYS } from '../core/config/blueprints.js';
import { importScriptJson } from '../core/scripting/script-schema.js';
import { deepClone } from '../core/store/json-patch.js';

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Cartridge groups whose keys belong to several settings tabs. */
const KEYED_GROUPS = ['blueprints', 'trackers', 'writing', 'rpgCombat'];
/** Keys merged into the current value; the others replace it. */
const MERGED_KEYS = ['lorebook', 'worldProgression'];

/** The tab that owns a config key; an unknown key stays with the group's own tab. */
function tabForKey(key, group) {
    return Object.keys(TAB_CONFIG_KEYS).find(tabId => TAB_CONFIG_KEYS[tabId].includes(key)) || group;
}

export function mergeScriptsIntoLibrary(library, incoming) {
    const merged = [...(library || [])];
    for (const raw of incoming) {
        const res = importScriptJson(raw);
        if (!res.ok) continue;
        const idx = merged.findIndex(x => x.id === res.script.id);
        if (idx >= 0) merged[idx] = res.script; else merged.push(res.script);
    }
    return merged;
}

/**
 * @param {Record<string, any>} payload cartridge payload
 * @param {string[]} groups groups to import
 * @param {string} charKey the open card, or 'default' without one
 */
export function importCartridgeSettings(payload, groups, charKey) {
    for (const group of groups) {
        const slice = deepClone(payload[group]);
        if (!slice) continue;
        if (KEYED_GROUPS.includes(group) && isObj(slice)) {
            const byTab = {};
            for (const key of Object.keys(slice)) (byTab[tabForKey(key, group)] ||= []).push(key);
            for (const [tabId, keys] of Object.entries(byTab)) {
                applyImport(tabId, charKey, t => {
                    for (const k of keys) {
                        t[k] = MERGED_KEYS.includes(k) ? { ...(t[k] || {}), ...slice[k] } : slice[k];
                    }
                });
            }
        } else if (group === 'scripts') {
            applyImport('scripts', charKey, t => {
                const incoming = Array.isArray(slice) ? slice : (Array.isArray(slice.library) ? slice.library : []);
                t.scripts = {
                    ...(t.scripts || {}),
                    ...(Array.isArray(slice) ? {} : slice),
                    library: mergeScriptsIntoLibrary(t.scripts?.library, incoming),
                };
            });
        } else if (group === 'decisions' && isObj(slice)) {
            applyImport('decisions', charKey, t => {
                const next = { ...(isObj(t.decisions) ? t.decisions : {}) };
                if (slice.enabled !== undefined) next.enabled = slice.enabled;
                if (isObj(slice.tasks)) next.tasks = { ...(next.tasks || {}), ...slice.tasks };
                if (Array.isArray(slice.customList)) next.customList = slice.customList;
                t.decisions = next;
            });
        }
    }
}
