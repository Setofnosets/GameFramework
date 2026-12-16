/**
 * Non-Destructive Lorebook Agent Host Controller:
 * - Reads attached Character Card Lorebook in READ-ONLY mode (never mutates card author's entries).
 * - Writes dynamic chronicle notes strictly to a separate campaign overlay book (`GF_<prefix>_Chronicle`).
 * - Tracks pinned, keyword-matched, and agent-curated active entry IDs per chat.
 */

import {
    getContext,
    loadWorldInfo,
    saveWorldInfo,
    createNewWorldInfo,
    createWorldInfoEntry,
    sendLlmRequest,
    saveMetadataDebounced,
} from './st.js';
import { createChatCommitGuard, chatCommitResult } from './pass-affinity.js';
import {
    indexLoreEntries,
    scanKeywordMatches,
    selectActiveLoreEntries,
    buildLorebookAgentMessages,
    parseLorebookCommit,
} from '../modules/lorebook-protocol.js';

export const LOREBOOK_CATEGORIES = ['NPCs', 'Locations', 'Factions', 'Quests', 'Lore'];

export function createLorebookAgentController({ getConfig, onUpdated }) {
    let cachedEntries = [];

    function getLoreMeta() {
        const meta = getContext()?.chatMetadata;
        if (!meta) return null;
        if (!meta.gf_lore_state) {
            meta.gf_lore_state = {
                pinnedIds: [],
                agentIds: [],
                decisionIds: [],
                keywordIds: [],
                externalBook: '',
                rollbackHistory: {},
            };
        }
        if (!Array.isArray(meta.gf_lore_state.decisionIds)) {
            meta.gf_lore_state.decisionIds = [];
        }
        if (!meta.gf_lore_state.rollbackHistory) {
            meta.gf_lore_state.rollbackHistory = {};
        }
        return meta.gf_lore_state;
    }

    function getCampaignPrefix() {
        const cfg = getConfig();
        const char = getContext()?.characters?.[getContext()?.characterId];
        return (cfg.lorebook?.campaignPrefix || char?.name || 'Campaign').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24);
    }

    function getOverlayBookName() {
        return `GF_${getCampaignPrefix()}_Chronicle`;
    }

    function getCategoryBookName(category = 'Lore', customPrefix = null) {
        const safeCat = LOREBOOK_CATEGORIES.includes(category) ? category : 'Lore';
        const prefix = customPrefix
            ? String(customPrefix).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24)
            : getCampaignPrefix();
        return `GF_${prefix}_${safeCat}`;
    }

    function getAllCampaignBookNames(customPrefix = null) {
        const prefix = customPrefix
            ? String(customPrefix).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24)
            : getCampaignPrefix();
        return [
            `GF_${prefix}_Chronicle`,
            ...LOREBOOK_CATEGORIES.map(c => `GF_${prefix}_${c}`),
        ];
    }

    async function ensureBook(bookName) {
        if (typeof loadWorldInfo !== 'function') return null;
        let data = await loadWorldInfo(bookName).catch(() => null);
        if (!data && typeof createNewWorldInfo === 'function') {
            await createNewWorldInfo(bookName, { interactive: false }).catch(() => {});
            data = await loadWorldInfo(bookName).catch(() => null);
        }
        return data;
    }

    async function refreshIndex() {
        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId];
        const extBookName = char?.data?.extensions?.world || '';
        const all = [];

        if (extBookName && typeof loadWorldInfo === 'function') {
            try {
                const data = await loadWorldInfo(extBookName);
                if (data?.entries) {
                    all.push(...indexLoreEntries(data.entries, extBookName, true));
                }
            } catch { /* ignore missing external book */ }
        }

        if (typeof loadWorldInfo === 'function') {
            for (const bookName of getAllCampaignBookNames()) {
                try {
                    const book = await loadWorldInfo(bookName);
                    if (book?.entries) {
                        all.push(...indexLoreEntries(book.entries, bookName, false));
                    }
                } catch { /* book not created yet */ }
            }
        }

        cachedEntries = all;
        const lm = getLoreMeta();
        if (lm) lm.externalBook = extBookName;
        return all;
    }

    async function scanKeywords(recentText) {
        if (!cachedEntries.length) await refreshIndex();
        const lm = getLoreMeta();
        if (!lm) return [];
        lm.keywordIds = scanKeywordMatches(cachedEntries, recentText);
        saveMetadataDebounced();
        return getActiveEntries();
    }

    function getActiveEntries() {
        const lm = getLoreMeta();
        if (!lm || !cachedEntries.length) return [];
        const cfg = getConfig();
        return selectActiveLoreEntries({
            allEntries: cachedEntries,
            pinnedIds: lm.pinnedIds,
            agentIds: [...new Set([...(lm.decisionIds || []), ...(lm.agentIds || [])])],
            keywordIds: lm.keywordIds,
            maxActivations: cfg.lorebook?.maxActivations ?? 12,
        });
    }

    function setDecisionActiveIds(ids = []) {
        const lm = getLoreMeta();
        if (!lm) return [];
        lm.decisionIds = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean))];
        saveMetadataDebounced();
        return getActiveEntries();
    }

    function togglePin(entryId) {
        const lm = getLoreMeta();
        if (!lm) return;
        const set = new Set(lm.pinnedIds || []);
        if (set.has(entryId)) set.delete(entryId);
        else set.add(entryId);
        lm.pinnedIds = [...set];
        saveMetadataDebounced();
        onUpdated?.();
    }

    async function appendChronicleNotes(notes) {
        if (!notes?.length || typeof loadWorldInfo !== 'function') return;
        const overlayName = getOverlayBookName();
        let data = await loadWorldInfo(overlayName).catch(() => null);
        if (!data) {
            if (typeof createNewWorldInfo === 'function') {
                await createNewWorldInfo(overlayName, { interactive: false }).catch(() => {});
                data = await loadWorldInfo(overlayName).catch(() => null);
            }
        }
        if (!data) return;
        for (const n of notes) {
            const entry = createWorldInfoEntry(overlayName, data);
            if (!entry) continue;
            entry.comment = String(n.title || 'Chronicle');
            entry.key = Array.isArray(n.keys) ? n.keys.map(String) : [entry.comment];
            entry.content = String(n.content || '');
        }
        await saveWorldInfo(overlayName, data, true).catch(() => {});
        await refreshIndex();
    }

    async function runAgentPass(recentText) {
        const ctx = getContext();
        const chatId = ctx?.chatId;
        if (!chatId) return null;
        const canCommit = createChatCommitGuard(chatId, () => getContext()?.chatId);
        const cfg = getConfig();

        await refreshIndex();
        if (!cachedEntries.length) return { ok: true, activated: 0 };

        const lm = getLoreMeta();
        const messages = buildLorebookAgentMessages({
            allEntries: cachedEntries,
            recentText,
            activeIds: lm?.agentIds || [],
            maxActivations: cfg.lorebook?.maxActivations ?? 12,
        });

        const raw = chatCommitResult(
            canCommit,
            await sendLlmRequest({
                profileId: cfg.workers?.overrides?.lorebookAgent || cfg.workers?.defaultClerkProfileId || '',
                messages,
                maxTokens: cfg.workers?.maxTokens || 4000,
            })
        );

        const parsed = parseLorebookCommit(raw);
        if (!parsed.ok) return { ok: false, error: parsed.error };

        if (lm) {
            const set = new Set(lm.agentIds || []);
            for (const id of parsed.activate) set.add(id);
            for (const id of parsed.deactivate) set.delete(id);
            lm.agentIds = [...set];
            saveMetadataDebounced();
        }
        if (parsed.chronicleNotes.length) {
            await appendChronicleNotes(parsed.chronicleNotes);
        }
        onUpdated?.();
        return { ok: true, activated: parsed.activate.length, notes: parsed.chronicleNotes.length };
    }

    async function upsertCategoryEntry({ category = 'Lore', title = 'Entry', keys = [], content = '' } = {}) {
        if (typeof loadWorldInfo !== 'function') return { ok: false, error: 'WorldInfo API unavailable' };
        const bookName = getCategoryBookName(category);
        const data = await ensureBook(bookName);
        if (!data) return { ok: false, error: `Could not open or create book "${bookName}"` };

        const entriesObj = data.entries || (data.entries = {});
        const normTitle = String(title || 'Entry').trim().toLowerCase();
        let existing = Object.values(entriesObj).find(
            e => String(e?.comment || '').trim().toLowerCase() === normTitle
        );

        const nextKeys = Array.isArray(keys) && keys.length
            ? [...new Set(keys.map(k => String(k).trim()).filter(Boolean))]
            : [String(title || 'Entry')];

        let updated = false;
        if (existing) {
            existing.key = [...new Set([...(Array.isArray(existing.key) ? existing.key : []), ...nextKeys])];
            existing.content = String(content || existing.content || '');
            updated = true;
        } else {
            const entry = createWorldInfoEntry(bookName, data);
            if (!entry) return { ok: false, error: 'Failed to create entry' };
            entry.comment = String(title || 'Entry');
            entry.key = nextKeys;
            entry.content = String(content || '');
            existing = entry;
        }

        await saveWorldInfo(bookName, data, true).catch(() => {});
        await refreshIndex();
        onUpdated?.();
        return { ok: true, bookName, updated, title: existing.comment };
    }

    async function snapshotBooks(msgIndex) {
        if (typeof loadWorldInfo !== 'function') return null;
        const lm = getLoreMeta();
        if (!lm) return null;
        const key = String(msgIndex ?? (getContext()?.chat?.length ?? 0));
        const snap = {};
        for (const bookName of getAllCampaignBookNames()) {
            const data = await loadWorldInfo(bookName).catch(() => null);
            if (data) {
                snap[bookName] = JSON.parse(JSON.stringify(data));
            }
        }
        lm.rollbackHistory[key] = {
            savedAt: Date.now(),
            books: snap,
        };
        // Keep last 30 snapshots to prevent metadata bloat
        const keys = Object.keys(lm.rollbackHistory);
        if (keys.length > 30) {
            for (const oldKey of keys.slice(0, keys.length - 30)) {
                delete lm.rollbackHistory[oldKey];
            }
        }
        saveMetadataDebounced();
        return { ok: true, msgIndex: key, bookCount: Object.keys(snap).length };
    }

    async function rollbackLorebookToMessage(msgIndex) {
        if (typeof saveWorldInfo !== 'function') return { ok: false, error: 'WorldInfo API unavailable' };
        const lm = getLoreMeta();
        const key = String(msgIndex);
        const record = lm?.rollbackHistory?.[key];
        if (!record || !record.books) {
            return { ok: false, error: `No lorebook snapshot found for message ${key}` };
        }
        let restored = 0;
        for (const [bookName, data] of Object.entries(record.books)) {
            await saveWorldInfo(bookName, JSON.parse(JSON.stringify(data)), true).catch(() => {});
            restored++;
        }
        await refreshIndex();
        onUpdated?.();
        return { ok: true, msgIndex: key, restored };
    }

    async function branchCampaignBooks(newPrefix) {
        if (!newPrefix || typeof loadWorldInfo !== 'function') {
            return { ok: false, error: 'New campaign prefix is required' };
        }
        const safePrefix = String(newPrefix).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24);
        const sourceBooks = getAllCampaignBookNames();
        const targetBooks = getAllCampaignBookNames(safePrefix);
        const cloned = [];

        for (let i = 0; i < sourceBooks.length; i++) {
            const srcName = sourceBooks[i];
            const dstName = targetBooks[i];
            const srcData = await loadWorldInfo(srcName).catch(() => null);
            if (!srcData) continue;
            await ensureBook(dstName);
            await saveWorldInfo(dstName, JSON.parse(JSON.stringify(srcData)), true).catch(() => {});
            cloned.push({ from: srcName, to: dstName });
        }

        return { ok: true, prefix: safePrefix, cloned };
    }

    return {
        refreshIndex,
        scanKeywords,
        getActiveEntries,
        getAllEntries: () => cachedEntries,
        getPinnedIds: () => getLoreMeta()?.pinnedIds || [],
        getKeywordIds: () => getLoreMeta()?.keywordIds || [],
        setDecisionActiveIds,
        togglePin,
        runAgentPass,
        upsertCategoryEntry,
        snapshotBooks,
        rollbackLorebookToMessage,
        branchCampaignBooks,
        getCategoryBookName,
        getAllCampaignBookNames,
    };
}
