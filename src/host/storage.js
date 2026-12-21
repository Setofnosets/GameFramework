/**
 * Hybrid storage manager:
 * - Global + per-character config & per-tab scopes in extension_settings.game_framework
 * - Per-chat event-sourced journal in chat_metadata.game_framework_state
 * - UI geometry/collapse state in localStorage (zero saveSettings churn)
 * - Gzipped file-backed archive offload via /api/files/upload for compacted history
 */

import {
    extension_settings,
    getContext,
    saveSettingsDebounced,
    saveMetadataDebounced,
    saveChat,
    getRequestHeaders,
    name1,
} from './st.js';
import {
    createDefaultConfig,
    resolveEffectiveConfig,
    TAB_CONFIG_KEYS,
} from '../core/config/blueprints.js';
import { buildTabPatch } from '../core/config/reset.js';
import { deepClone } from '../core/store/json-patch.js';
import { migrateNarratedCombatToggle } from '../modules/narrated-combat.js';

const SETTINGS_KEY = 'game_framework';

function ensureSettingsRoot() {
    if (!extension_settings[SETTINGS_KEY] || typeof extension_settings[SETTINGS_KEY] !== 'object') {
        extension_settings[SETTINGS_KEY] = {
            version: 1,
            globalConfig: createDefaultConfig('lite_rp'),
            charConfigs: {},
            tabScopes: {}, // tabId -> 'global' | 'character'
            portableNpcLibrary: [],
        };
    }
    const root = extension_settings[SETTINGS_KEY];
    const defaults = createDefaultConfig('lite_rp');
    if (!root.globalConfig) {
        root.globalConfig = defaults;
    } else {
        for (const [k, v] of Object.entries(defaults)) {
            if (root.globalConfig[k] === undefined) root.globalConfig[k] = deepClone(v);
        }
    }
    if (!root.charConfigs) root.charConfigs = {};
    migrateNarratedCombatToggle(root.globalConfig);
    for (const cc of Object.values(root.charConfigs)) migrateNarratedCombatToggle(cc);
    if (!root.tabScopes) root.tabScopes = {};
    if (!Array.isArray(root.portableNpcLibrary)) root.portableNpcLibrary = [];
    return root;
}

export function getSettingsRoot() {
    return ensureSettingsRoot();
}

export function getEffectiveConfig(charKey) {
    const root = ensureSettingsRoot();
    const charCfg = charKey && charKey !== 'default' ? root.charConfigs[charKey] : null;
    return resolveEffectiveConfig(root.globalConfig, charCfg, root.tabScopes);
}

/**
 * Updates config for a specific tab, automatically writing to globalConfig or charConfigs[charKey]
 * based on the tab's current scope ('global' | 'character').
 */
export function updateScopedConfig(tabId, charKey, mutator) {
    const root = ensureSettingsRoot();
    const scope = root.tabScopes[tabId] || 'global';
    const useChar = scope === 'character' && charKey && charKey !== 'default';

    let target;
    if (useChar) {
        if (!root.charConfigs[charKey]) {
            root.charConfigs[charKey] = deepClone(root.globalConfig);
        }
        target = root.charConfigs[charKey];
    } else {
        target = root.globalConfig;
    }

    mutator(target);
    saveSettingsDebounced();
    return getEffectiveConfig(charKey);
}

export function setTabScope(tabId, scope, charKey) {
    const root = ensureSettingsRoot();
    root.tabScopes[tabId] = scope === 'character' ? 'character' : 'global';
    if (root.tabScopes[tabId] === 'character' && charKey && charKey !== 'default' && !root.charConfigs[charKey]) {
        root.charConfigs[charKey] = deepClone(root.globalConfig);
    }
    saveSettingsDebounced();
}

export function getTabScope(tabId) {
    const root = ensureSettingsRoot();
    return root.tabScopes[tabId] || 'global';
}

/** Where edits to a tab really land: 'character' only when a character is open and the tab is scoped to it. */
export function getTabTarget(tabId, charKey) {
    return getTabScope(tabId) === 'character' && charKey && charKey !== 'default' ? 'character' : 'global';
}

/**
 * Current and replacement config for a tab. `from` is 'defaults' (factory values for the blueprint in use)
 * or 'global' (the Global config).
 */
export function getTabResetSources(tabId, charKey, from = 'defaults') {
    const root = ensureSettingsRoot();
    const useChar = getTabTarget(tabId, charKey) === 'character';
    const target = (useChar && root.charConfigs[charKey]) || root.globalConfig;
    const blueprintId = useChar ? getEffectiveConfig(charKey).blueprintId : root.globalConfig.blueprintId;
    return { target, source: from === 'global' ? root.globalConfig : createDefaultConfig(blueprintId) };
}

/**
 * Restores tabs from factory defaults or from Global, each in its own scope.
 * Returns a function that puts the previous values back.
 */
export function resetTabs(tabIds, charKey, { from = 'defaults', ...opts } = {}) {
    const root = ensureSettingsRoot();
    const before = { global: {}, character: {} };
    for (const tabId of tabIds) {
        const where = getTabTarget(tabId, charKey);
        if (from === 'global' && where === 'global') continue;
        const { target, source } = getTabResetSources(tabId, charKey, from);
        const patch = buildTabPatch(target, source, [tabId], opts);
        updateScopedConfig(tabId, charKey, (t) => {
            for (const [k, v] of Object.entries(patch)) {
                // Two tabs can own the same key; the first snapshot is the original value.
                if (!(k in before[where])) before[where][k] = deepClone(t[k]);
                t[k] = v;
            }
        });
    }
    return () => {
        const restore = (t, saved) => {
            for (const [k, v] of Object.entries(saved)) {
                if (v === undefined) delete t[k];
                else t[k] = v;
            }
        };
        restore(root.globalConfig, before.global);
        if (root.charConfigs[charKey]) restore(root.charConfigs[charKey], before.character);
        saveSettingsDebounced();
    };
}

export function createStoreAdapter(getConfigFn, getSentBondKeysFn) {
    return {
        getChat: () => getContext()?.chat || [],
        getMeta: () => getContext()?.chatMetadata || null,
        saveMeta: () => saveMetadataDebounced(),
        saveChat: () => {
            try { saveChat(); } catch { /* ignore if no active chat */ }
        },
        getUserNames: () => [name1 || getContext()?.name1 || 'User'],
        applyContext: (moduleId) => ({
            config: getConfigFn(),
            sentBondKeys: moduleId === 'bonds' && getSentBondKeysFn ? getSentBondKeysFn() : undefined,
        }),
    };
}

// ── UI Geometry (localStorage) ──────────────────────────────────────────────

export function loadUiGeometry(key, fallback = null) {
    try {
        const raw = localStorage.getItem(`gf_ui_geom_${key}`);
        return raw ? JSON.parse(raw) : fallback;
    } catch {
        return fallback;
    }
}

export function saveUiGeometry(key, val) {
    try {
        localStorage.setItem(`gf_ui_geom_${key}`, JSON.stringify(val));
    } catch { /* quota ignored */ }
}

export function clearAllUiGeometry() {
    try {
        const keys = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.startsWith('gf_ui_geom_')) keys.push(k);
        }
        keys.forEach(k => localStorage.removeItem(k));
    } catch { /* ignore */ }
}

// ── Gzipped File-Backed Archive Offload (/api/files/upload) ─────────────────

async function gzipToBase64(text) {
    const bytes = new TextEncoder().encode(text);
    if (typeof CompressionStream === 'function') {
        const cs = new CompressionStream('gzip');
        const writer = cs.writable.getWriter();
        writer.write(bytes);
        writer.close();
        const compressed = new Uint8Array(await new Response(cs.readable).arrayBuffer());
        let bin = '';
        for (let i = 0; i < compressed.length; i++) bin += String.fromCharCode(compressed[i]);
        return btoa(bin);
    }
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
}

export async function uploadGzipArchive(chatId, payload) {
    const safeId = String(chatId || 'chat').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
    const filename = `gf_archive_${safeId}_${Date.now()}.json.gz`;
    const data = await gzipToBase64(JSON.stringify(payload));
    const res = await fetch('/api/files/upload', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ name: filename, data }),
    });
    if (!res.ok) return null;
    const json = await res.json();
    const meta = getContext()?.chatMetadata;
    if (meta && json?.path) {
        if (!Array.isArray(meta.disabled_attachments)) meta.disabled_attachments = [];
        if (!meta.disabled_attachments.includes(json.path)) {
            meta.disabled_attachments.push(json.path);
            saveMetadataDebounced();
        }
    }
    return json?.path || null;
}

export function saveChatRuntimeSlot(slotKey, value) {
    const meta = getContext()?.chatMetadata;
    if (!meta) return;
    if (!meta.gameFrameworkRuntime || typeof meta.gameFrameworkRuntime !== 'object') {
        meta.gameFrameworkRuntime = {};
    }
    if (value == null) {
        delete meta.gameFrameworkRuntime[slotKey];
    } else {
        meta.gameFrameworkRuntime[slotKey] = deepClone(value);
    }
    saveMetadataDebounced();
}

export function loadChatRuntimeSlot(slotKey, fallback = null) {
    const meta = getContext()?.chatMetadata;
    const val = meta?.gameFrameworkRuntime?.[slotKey];
    return val !== undefined ? deepClone(val) : fallback;
}

// Flush debounced settings & chat metadata on tab hide / page unload
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const flushSaves = () => {
        try { saveSettingsDebounced?.(); } catch { /* ignore */ }
        try { saveMetadataDebounced?.(); } catch { /* ignore */ }
    };
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushSaves();
    });
    window.addEventListener('pagehide', flushSaves);
}

export { TAB_CONFIG_KEYS };
