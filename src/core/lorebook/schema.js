/**
 * Lorebook v2 Schema, Hashing, Config Merging, ST Keyword Matcher & State Query Channels.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { stripDialogueColors } from '../entities/dialogue-color.js';
import { estimateTokens } from '../prompt/budgeter.js';

export const SELECTIVE_LOGIC = Object.freeze({
    AND_ANY: 0,
    NOT_ALL: 1,
    NOT_ANY: 2,
    AND_ALL: 3,
});

export const DEFAULT_LOREBOOK_CONFIG = Object.freeze({
    strategy: 'hybrid_expansion',
    nativeCoexistence: 'supplement',
    anchorPlacement: 'static_tail',
    maxActivations: 12,
    maxLoreTokens: 1200,
    runEveryTurns: 2,
    cleanupOnNewChat: 'off', // 'off' | 'on_chat_delete' | 'on_new_chat'
    campaignPrefix: '',
    managedBooks: [],
    includeDisabledInManaged: true,
    useStateChannels: true,
    useCrossRefGraph: true,
    graphDamping: 0.35,
    taxonomyEnabled: false,
    maxFoldersOpen: 3,
    folderThreshold: 0.5,
    workingMemoryEnabled: true,
    stickyTurns: 3,
    activateThreshold: 0.60,
    retainThreshold: 0.35,
    maxStubs: 10,
    narratorToolsEnabled: false,
    decisionsExpansionEnabled: true,
    ambiguityRerankEnabled: true,
    ambiguityRerankCap: 10,
});

export const LOREBOOK_STRATEGY_PRESETS = Object.freeze({
    hybrid_expansion: Object.freeze({
        strategy: 'hybrid_expansion',
        decisionsExpansionEnabled: true,
        ambiguityRerankEnabled: true,
        narratorToolsEnabled: false,
    }),
    bm25_graph: Object.freeze({
        strategy: 'bm25_graph',
        decisionsExpansionEnabled: false,
        ambiguityRerankEnabled: false,
        narratorToolsEnabled: false,
    }),
    full_stack: Object.freeze({
        strategy: 'full_stack',
        decisionsExpansionEnabled: true,
        ambiguityRerankEnabled: true,
        narratorToolsEnabled: true,
    }),
    legacy: Object.freeze({
        strategy: 'legacy',
        decisionsExpansionEnabled: false,
        ambiguityRerankEnabled: false,
        narratorToolsEnabled: false,
    }),
});

export function applyLorebookStrategyPreset(loreCfg = {}, strategy = 'hybrid_expansion') {
    const preset = LOREBOOK_STRATEGY_PRESETS[strategy] || LOREBOOK_STRATEGY_PRESETS.hybrid_expansion;
    return {
        ...mergeLorebookConfig(loreCfg),
        ...preset,
    };
}

/**
 * Normalizes a string list field (array or comma-separated string) into trimmed non-empty strings.
 */
function normalizeKeyList(raw) {
    if (Array.isArray(raw)) {
        return raw.map(k => String(k ?? '').trim()).filter(Boolean);
    }
    if (typeof raw === 'string') {
        return raw.split(',').map(k => k.trim()).filter(Boolean);
    }
    return [];
}

/**
 * Fast deterministic 32-bit FNV-1a hex hash of `title + keys + content`.
 */
export function hashEntryContent(entry = {}) {
    const title = String(entry.title ?? entry.comment ?? '');
    const keys = normalizeKeyList(entry.keys ?? entry.key).join('\0');
    const content = String(entry.content ?? '');
    const input = `${title}\0${keys}\0${content}`;

    let h = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Normalizes raw SillyTavern World Info entries (array or uid-keyed object) into NormalizedLoreEntry[].
 */
export function indexLoreEntriesV2(rawEntries = [], bookName = 'External', readOnly = true, { includeDisabled = false } = {}) {
    const list = Array.isArray(rawEntries) ? rawEntries : Object.values(rawEntries || {});
    const out = [];

    for (let idx = 0; idx < list.length; idx++) {
        const e = list[idx];
        if (!e || typeof e !== 'object') continue;
        const disable = Boolean(e.disable);
        if (disable && !includeDisabled) continue;

        const content = String(e.content ?? '').trim();
        const keys = normalizeKeyList(e.keys ?? e.key);
        const rawTitle = String(e.title ?? e.comment ?? '').trim();
        if (!content && !rawTitle) continue;

        const uid = e.uid ?? idx;
        const title = rawTitle || keys[0] || `Entry ${uid}`;
        const secondaryKeys = normalizeKeyList(e.secondaryKeys ?? e.keysecondary);
        const rawLogic = Number(e.selectiveLogic);
        const selectiveLogic = (rawLogic >= 0 && rawLogic <= 3) ? rawLogic : SELECTIVE_LOGIC.AND_ANY;

        const normalized = {
            id: `${bookName}::${uid}`,
            uid,
            bookName: String(bookName || 'External'),
            readOnly: Boolean(readOnly),
            title,
            keys,
            secondaryKeys,
            selective: Boolean(e.selective),
            selectiveLogic,
            constant: Boolean(e.constant),
            disable,
            order: Number.isFinite(Number(e.order)) ? Number(e.order) : 100,
            group: String(e.group ?? '').trim(),
            sticky: (e.sticky !== undefined && e.sticky !== null && e.sticky !== '') ? Math.max(0, Number(e.sticky) || 0) : null,
            cooldown: (e.cooldown !== undefined && e.cooldown !== null && e.cooldown !== '') ? Math.max(0, Number(e.cooldown) || 0) : null,
            delay: (e.delay !== undefined && e.delay !== null && e.delay !== '') ? Math.max(0, Number(e.delay) || 0) : null,
            caseSensitive: (e.caseSensitive !== undefined && e.caseSensitive !== null) ? Boolean(e.caseSensitive) : null,
            matchWholeWords: (e.matchWholeWords !== undefined && e.matchWholeWords !== null) ? Boolean(e.matchWholeWords) : null,
            excludeRecursion: Boolean(e.excludeRecursion),
            preventRecursion: Boolean(e.preventRecursion),
            position: Number.isFinite(Number(e.position)) ? Number(e.position) : 0,
            content,
            tokenCount: estimateTokens(content || title),
            contentHash: '',
        };
        normalized.contentHash = hashEntryContent(normalized);
        out.push(normalized);
    }

    return out;
}

/**
 * Merges a partial lorebook config object with safe defaults.
 */
export function mergeLorebookConfig(raw = {}) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const merged = {
        ...DEFAULT_LOREBOOK_CONFIG,
        managedBooks: [...DEFAULT_LOREBOOK_CONFIG.managedBooks],
    };

    for (const key of Object.keys(DEFAULT_LOREBOOK_CONFIG)) {
        if (src[key] === undefined || src[key] === null) continue;
        if (key === 'managedBooks') {
            merged.managedBooks = Array.isArray(src.managedBooks)
                ? src.managedBooks.map(String).filter(Boolean)
                : [...DEFAULT_LOREBOOK_CONFIG.managedBooks];
        } else {
            merged[key] = src[key];
        }
    }

    return merged;
}

function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const REGEX_KEY_RE = /^\/(.+)\/([gimsuy]*)$/;

/**
 * Tests whether a single ST key (plain text or `/regex/flags`) matches `text`.
 */
function testSingleKey(key, text, caseSensitive, matchWholeWordsOverride) {
    const k = String(key ?? '').trim();
    if (!k) return false;

    const rxMatch = k.match(REGEX_KEY_RE);
    if (rxMatch) {
        try {
            // Strip 'g' and 'y' flags so test() is stateless.
            let flags = rxMatch[2].replace(/[gy]/g, '');
            if (!caseSensitive && !flags.includes('i')) flags += 'i';
            const re = new RegExp(rxMatch[1], flags);
            return re.test(text);
        } catch {
            return false;
        }
    }

    const useWholeWord = (matchWholeWordsOverride === true)
        ? true
        : (matchWholeWordsOverride === false)
            ? false
            : k.length <= 4;

    if (!useWholeWord) {
        return caseSensitive
            ? text.includes(k)
            : text.toLowerCase().includes(k.toLowerCase());
    }

    const flags = caseSensitive ? '' : 'i';
    const re = new RegExp(`(?<![A-Za-z0-9_])${escapeRegex(k)}(?![A-Za-z0-9_])`, flags);
    return re.test(text);
}

/**
 * Returns the list of primary keys from `entry` that match `text` (ignoring secondary key gating).
 */
export function findMatchingKeys(entry, text) {
    const hay = String(text ?? '');
    if (!entry || !hay) return [];
    const keys = Array.isArray(entry.keys) ? entry.keys : normalizeKeyList(entry.key);
    if (!keys.length) return [];
    const caseSensitive = Boolean(entry.caseSensitive);
    const wholeWord = (entry.matchWholeWords === true || entry.matchWholeWords === false)
        ? entry.matchWholeWords
        : null;

    return keys.filter(k => testSingleKey(k, hay, caseSensitive, wholeWord));
}

/**
 * Proper SillyTavern keyword matcher supporting:
 * - word boundaries (`matchWholeWords`, defaulting true for keys <= 4 chars)
 * - `/regex/flags` keys
 * - `caseSensitive`
 * - `selective` + `secondaryKeys` + `selectiveLogic` (0=AND_ANY, 1=NOT_ALL, 2=NOT_ANY, 3=AND_ALL)
 */
export function matchEntryKeywords(entry, text) {
    const hay = String(text ?? '');
    if (!entry || !hay) return false;

    const primaryHits = findMatchingKeys(entry, hay);
    if (!primaryHits.length) return false;

    const secKeys = Array.isArray(entry.secondaryKeys)
        ? entry.secondaryKeys
        : normalizeKeyList(entry.keysecondary);

    if (!entry.selective || !secKeys.length) return true;

    const caseSensitive = Boolean(entry.caseSensitive);
    const wholeWord = (entry.matchWholeWords === true || entry.matchWholeWords === false)
        ? entry.matchWholeWords
        : null;

    const secMatches = secKeys.map(k => testSingleKey(k, hay, caseSensitive, wholeWord));
    const logic = Number.isFinite(Number(entry.selectiveLogic)) ? Number(entry.selectiveLogic) : SELECTIVE_LOGIC.AND_ANY;

    switch (logic) {
        case SELECTIVE_LOGIC.NOT_ALL:
            return !secMatches.every(Boolean);
        case SELECTIVE_LOGIC.NOT_ANY:
            return !secMatches.some(Boolean);
        case SELECTIVE_LOGIC.AND_ALL:
            return secMatches.every(Boolean);
        case SELECTIVE_LOGIC.AND_ANY:
        default:
            return secMatches.some(Boolean);
    }
}

function pushUnique(arr, seen, value) {
    const s = String(value ?? '').trim();
    if (!s) return;
    const key = s.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    arr.push(s);
}

function extractMessageText(msg) {
    if (typeof msg === 'string') return stripDialogueColors(msg).trim();
    if (!msg || typeof msg !== 'object') return '';
    return stripDialogueColors(msg.mes ?? msg.content ?? msg.text ?? '').trim();
}

const INACTIVE_QUEST_STATUS_RE = /^(completed|complete|done|failed|abandoned|archived|closed|resolved)$/i;

/**
 * Extracts weighted query channels from structured GameFramework state, recent messages, and user input.
 * - `high`: userText, world.location(+hierarchy), present/remote world.cast names+aliases, active rpgSheet.quests, current maps site/area
 * - `medium`: world.threads, factions, PC/party className/species, economy items, notebook truths
 * - `base`: recency-decayed recentMessages
 */
export function extractStateQueryChannels(state = {}, recentMessages = [], userText = '') {
    const high = [];
    const medium = [];
    const base = [];
    const seenHigh = new Set();
    const seenMed = new Set();
    const seenBase = new Set();

    const st = (state && typeof state === 'object') ? state : {};
    const world = st.world || {};

    // --- HIGH channel ---
    pushUnique(high, seenHigh, userText);
    pushUnique(high, seenHigh, world.location);
    if (Array.isArray(world.locationHierarchy)) {
        for (const loc of world.locationHierarchy) pushUnique(high, seenHigh, loc);
    }

    // Cast: present or remote characters (names + aliases)
    const castObj = world.cast && typeof world.cast === 'object' ? world.cast : {};
    const castList = Array.isArray(castObj) ? castObj : Object.values(castObj);
    for (const c of castList) {
        if (!c || typeof c !== 'object') continue;
        const pres = String(c.presence || '').toLowerCase();
        if (pres === 'present' || pres === 'remote') {
            pushUnique(high, seenHigh, c.name);
            if (Array.isArray(c.aliases)) {
                for (const alias of c.aliases) pushUnique(high, seenHigh, alias);
            }
        }
    }

    // Active quests
    const questsRaw = st.rpgSheet?.quests;
    const questList = Array.isArray(questsRaw)
        ? questsRaw
        : (questsRaw && typeof questsRaw === 'object' ? Object.values(questsRaw) : []);
    for (const q of questList) {
        if (!q) continue;
        if (typeof q === 'string') {
            pushUnique(high, seenHigh, q);
            continue;
        }
        const status = String(q.status || '').trim();
        if (status && INACTIVE_QUEST_STATUS_RE.test(status)) continue;
        pushUnique(high, seenHigh, q.title || q.name);
        pushUnique(high, seenHigh, q.location);
        if (q.objective) pushUnique(high, seenHigh, q.objective);
    }

    // Current maps site/area
    const maps = st.maps;
    if (maps && typeof maps === 'object') {
        const sitesMap = maps.sites && typeof maps.sites === 'object' ? maps.sites : null;
        const activeSite = (maps.activeSiteId && sitesMap?.[maps.activeSiteId])
            || maps.activeSite
            || maps.currentSite
            || (Array.isArray(sitesMap) ? sitesMap[0] : (sitesMap ? Object.values(sitesMap)[0] : null));
        if (activeSite && typeof activeSite === 'object') {
            pushUnique(high, seenHigh, activeSite.name);
            const area = (activeSite.activeAreaId && activeSite.areas?.[activeSite.activeAreaId])
                || activeSite.activeArea
                || null;
            if (area && typeof area === 'object') {
                pushUnique(high, seenHigh, area.name || area.label);
            }
        }
    }

    // --- MEDIUM channel ---
    if (Array.isArray(world.threads)) {
        for (const t of world.threads) {
            pushUnique(medium, seenMed, typeof t === 'string' ? t : (t?.title || t?.text || t?.summary));
        }
    }

    const factionsRaw = st.factions?.factions ?? st.factions;
    const factionList = Array.isArray(factionsRaw)
        ? factionsRaw
        : (factionsRaw && typeof factionsRaw === 'object' ? Object.values(factionsRaw) : []);
    for (const f of factionList) {
        if (!f || typeof f !== 'object') continue;
        pushUnique(medium, seenMed, f.name);
        pushUnique(medium, seenMed, f.territory);
    }

    const units = [];
    if (st.rpgSheet?.pc) units.push(st.rpgSheet.pc);
    const partyRaw = st.rpgSheet?.party;
    if (Array.isArray(partyRaw)) units.push(...partyRaw);
    else if (partyRaw && typeof partyRaw === 'object') units.push(...Object.values(partyRaw));
    for (const u of units) {
        if (!u || typeof u !== 'object') continue;
        pushUnique(medium, seenMed, u.className);
        pushUnique(medium, seenMed, u.species || u.race);
    }

    const itemsRaw = st.economy?.items;
    const itemList = Array.isArray(itemsRaw)
        ? itemsRaw
        : (itemsRaw && typeof itemsRaw === 'object' ? Object.values(itemsRaw) : []);
    for (const item of itemList) {
        if (!item) continue;
        pushUnique(medium, seenMed, typeof item === 'string' ? item : item.name);
    }

    const truthsRaw = st.notebook?.truths;
    if (Array.isArray(truthsRaw)) {
        for (const tr of truthsRaw) {
            if (!tr) continue;
            if (typeof tr === 'string') {
                pushUnique(medium, seenMed, tr);
            } else {
                pushUnique(medium, seenMed, tr.title || tr.truth || tr.text || tr.summary);
            }
        }
    }

    // --- BASE channel (recency-decayed recentMessages) ---
    if (Array.isArray(recentMessages) && recentMessages.length) {
        const recent = recentMessages.slice(-6).reverse(); // index 0 = most recent
        const maxLens = [800, 600, 400, 300, 200, 150];
        for (let i = 0; i < recent.length; i++) {
            const raw = extractMessageText(recent[i]);
            if (!raw) continue;
            const cap = maxLens[i] ?? 150;
            const snippet = raw.length > cap ? raw.slice(-cap) : raw;
            pushUnique(base, seenBase, snippet);
        }
    }

    return { high, medium, base };
}
