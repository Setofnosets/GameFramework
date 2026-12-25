/**
 * Writes the settings groups of a Game Cartridge into the config, for this card only or for all cards.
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
 * @param {string} charKey the open card
 * @param {'character' | 'global'} where who gets the settings
 */
export function importCartridgeSettings(payload, groups, charKey, where) {
    for (const group of groups) {
        const slice = payload[group];
        if (!slice) continue;
        if (KEYED_GROUPS.includes(group) && isObj(slice)) {
            const byTab = {};
            for (const key of Object.keys(slice)) (byTab[tabForKey(key, group)] ||= []).push(key);
            for (const [tabId, keys] of Object.entries(byTab)) {
                applyImport(tabId, charKey, where, t => {
                    for (const k of keys) {
                        const value = deepClone(slice[k]);
                        t[k] = MERGED_KEYS.includes(k) ? { ...(t[k] || {}), ...value } : value;
                    }
                });
            }
        } else if (group === 'scripts') {
            applyImport('scripts', charKey, where, t => {
                const own = deepClone(slice);
                const incoming = Array.isArray(own) ? own : (Array.isArray(own.library) ? own.library : []);
                t.scripts = {
                    ...(t.scripts || {}),
                    ...(Array.isArray(own) ? {} : own),
                    library: mergeScriptsIntoLibrary(t.scripts?.library, incoming),
                };
            });
        } else if (group === 'decisions' && isObj(slice)) {
            applyImport('decisions', charKey, where, t => {
                const own = deepClone(slice);
                const next = { ...(isObj(t.decisions) ? t.decisions : {}) };
                if (own.enabled !== undefined) next.enabled = own.enabled;
                if (isObj(own.tasks)) next.tasks = { ...(next.tasks || {}), ...own.tasks };
                if (Array.isArray(own.customList)) next.customList = own.customList;
                t.decisions = next;
            });
        }
    }
}
