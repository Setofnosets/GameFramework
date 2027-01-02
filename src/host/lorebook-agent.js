/**
 * Non-Destructive Lorebook Agent Host Controller (v2 Unified Pipeline):
 * - Unified book loading: resolveActiveLorebookNames() + embedded character_book + managedBooks + campaign overlay books.
 * - Never mutates external card entries: writes dynamic chronicle notes strictly to `GF_<prefix>_Chronicle`.
 * - Integrates Proposals A (BM25 + 1-Hop Graph), B (Hierarchical Taxonomy), C (Working Memory + Hysteresis + Budgeting + Two-Zone Projection),
 *   D (Narrator On-Demand Tools SearchLorebook/ReadLoreEntry), and E (Decisions Expansion + Ambiguity Rerank).
 * - Persists Working Memory and AI Summary Cache in `chatMetadata.gf_lore_state`.
 */

import { stripDialogueColors } from '../core/entities/dialogue-color.js';
import {
    getContext,
    loadWorldInfo,
    saveWorldInfo,
    createNewWorldInfo,
    createWorldInfoEntry,
    deleteWorldInfo,
    sendLlmRequest,
    saveMetadataDebounced,
    world_names,
    worldInfoModule,
    chat_metadata,
} from './st.js';
import { createChatCommitGuard, chatCommitResult } from './pass-affinity.js';
import { resolveActiveLorebookNames, indexEmbeddedCharacterBook } from './class-compiler.js';
import {
    indexLoreEntriesV2,
    mergeLorebookConfig,
    matchEntryKeywords,
    extractStateQueryChannels,
} from '../core/lorebook/schema.js';
import {
    buildLoreSearchIndex,
    queryLoreIndex,
    isScoreDistributionAmbiguous,
    tokenizeLoreText,
} from '../core/lorebook/bm25-graph.js';
import {
    computeLoreSceneSignature,
    updateWorkingMemory,
    budgetLoreEntries,
    projectLoreZones,
} from '../core/lorebook/working-memory.js';
import {
    buildLoreTaxonomy,
    scoreFoldersLocally,
    collectFolderCandidates,
    summarizeEntryCard,
} from '../core/lorebook/taxonomy.js';
import {
    selectActiveLoreEntries,
    buildLorebookAgentMessages,
    parseLorebookCommit,
} from '../modules/lorebook-protocol.js';

export const LOREBOOK_CATEGORIES = ['NPCs', 'Locations', 'Factions', 'Quests', 'Lore'];

function safeOpt(fn, fallback = undefined) {
    try {
        const v = fn();
        return v === undefined ? fallback : v;
    } catch {
        return fallback;
    }
}

function normalizeEmbeddedV2Entries(character) {
    const book = character?.data?.character_book;
    if (!book?.entries) return [];
    const bookName = book.name || `${character.name || 'Character'} (embedded)`;
    const rawList = (Array.isArray(book.entries) ? book.entries : Object.values(book.entries))
        .filter(e => e && typeof e === 'object')
        .map((e, idx) => ({
            ...e,
            uid: e.uid ?? e.id ?? idx,
            key: Array.isArray(e.keys) ? e.keys : (Array.isArray(e.key) ? e.key : []),
            keysecondary: Array.isArray(e.secondary_keys) ? e.secondary_keys : (Array.isArray(e.keysecondary) ? e.keysecondary : []),
            comment: e.comment || e.name || '',
            content: e.content || '',
            disable: e.enabled === false || Boolean(e.disable),
            constant: Boolean(e.constant),
            order: e.insertion_order ?? e.order ?? 100,
        }));
    const indexed = indexLoreEntriesV2(rawList, bookName, true, { includeDisabled: false });
    if (indexed.length) return indexed;
    // Fallback to class-compiler helper if unusual shape
    const legacy = indexEmbeddedCharacterBook(character);
    return indexLoreEntriesV2(legacy, bookName, true);
}

export function createLorebookAgentController({ getConfig, onUpdated }) {
    let cachedEntries = [];
    let searchIndex = null;
    let taxonomy = null;
    let nativeActiveIds = [];
    let lastScored = [];
    let lastAmbiguous = false;
    let lastBudgeted = null;
    let lastPromptZones = null;
    let pendingToolPulledIds = [];
    let lastTurnStats = null;

    function getLoreMeta() {
        const meta = getContext()?.chatMetadata;
        if (!meta) return null;
        if (!meta.gf_lore_state) {
            meta.gf_lore_state = {
                pinnedIds: [],
                agentIds: [],
                decisionIds: [],
                keywordIds: [],
                toolPulledIds: [],
                nativeActiveIds: [],
                externalBook: '',
                rollbackHistory: {},
                workingMemory: {},
                aiSummaryCache: {},
                lastTurnStats: null,
                createdBooks: [],
            };
        }
        const lm = meta.gf_lore_state;
        if (!Array.isArray(lm.pinnedIds)) lm.pinnedIds = [];
        if (!Array.isArray(lm.agentIds)) lm.agentIds = [];
        if (!Array.isArray(lm.decisionIds)) lm.decisionIds = [];
        if (!Array.isArray(lm.keywordIds)) lm.keywordIds = [];
        if (!Array.isArray(lm.toolPulledIds)) lm.toolPulledIds = [];
        if (!Array.isArray(lm.nativeActiveIds)) lm.nativeActiveIds = [];
        if (!Array.isArray(lm.createdBooks)) lm.createdBooks = [];
        if (!lm.rollbackHistory) lm.rollbackHistory = {};
        if (!lm.workingMemory || typeof lm.workingMemory !== 'object') lm.workingMemory = {};
        if (!lm.aiSummaryCache || typeof lm.aiSummaryCache !== 'object') lm.aiSummaryCache = {};
        return lm;
    }

    function getLoreCfg() {
        return mergeLorebookConfig(getConfig()?.lorebook);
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

    function resetCache() {
        cachedEntries = [];
        searchIndex = null;
        taxonomy = null;
        nativeActiveIds = [];
        lastScored = [];
        lastAmbiguous = false;
        lastBudgeted = null;
        lastPromptZones = null;
        pendingToolPulledIds = [];
        lastTurnStats = null;
    }

    function ensureTaxonomy(force = false) {
        if (!cachedEntries.length) return null;
        if (!taxonomy || force) {
            const lm = getLoreMeta();
            taxonomy = buildLoreTaxonomy(cachedEntries, {
                maxFolders: 20,
                minFolderSize: 5,
                aiSummaryCache: lm?.aiSummaryCache || {},
            });
        }
        return taxonomy;
    }

    function recordCreatedBook(bookName) {
        if (!/^GF_/i.test(String(bookName || ''))) return;
        const lm = getLoreMeta();
        if (!lm) return;
        if (!lm.createdBooks.includes(bookName)) {
            lm.createdBooks.push(bookName);
            saveMetadataDebounced();
        }
    }

    function getExistingCampaignBookNames(customPrefix = null) {
        const lm = getLoreMeta();
        const candidates = [
            ...getAllCampaignBookNames(customPrefix),
            ...((lm?.createdBooks || []).filter(n => /^GF_/i.test(String(n || '')))),
        ];
        const unique = [...new Set(candidates.filter(Boolean))];
        if (!Array.isArray(world_names)) return [];
        const existing = new Set(world_names);
        return unique.filter(name => existing.has(name));
    }

    async function deleteCampaignBooks({ customPrefix = null, bookNames = null } = {}) {
        const rawTargets = Array.isArray(bookNames) && bookNames.length
            ? bookNames.filter(n => /^GF_/i.test(String(n || '')))
            : getExistingCampaignBookNames(customPrefix);
        const uniqueTargets = [...new Set(rawTargets.filter(Boolean))];
        if (!uniqueTargets.length) return { ok: true, deleted: [] };

        const existingSet = Array.isArray(world_names) ? new Set(world_names) : null;
        const targets = existingSet ? uniqueTargets.filter(n => existingSet.has(n)) : uniqueTargets;
        if (!targets.length) return { ok: true, deleted: [] };

        const deleted = [];
        if (typeof deleteWorldInfo === 'function') {
            for (const name of targets) {
                try {
                    const ok = await deleteWorldInfo(name);
                    if (ok !== false) deleted.push(name);
                } catch { /* ignore individual deletion failure */ }
            }
        }

        const lm = getLoreMeta();
        if (lm && deleted.length) {
            const delSet = new Set(deleted);
            lm.createdBooks = (lm.createdBooks || []).filter(n => !delSet.has(n));
            saveMetadataDebounced();
        }
        resetCache();
        await refreshIndex().catch(() => {});
        onUpdated?.();
        return { ok: true, deleted };
    }

    async function ensureBook(bookName) {
        if (typeof loadWorldInfo !== 'function') return null;
        let data = await loadWorldInfo(bookName).catch(() => null);
        if (!data && typeof createNewWorldInfo === 'function') {
            await createNewWorldInfo(bookName, { interactive: false }).catch(() => {});
            data = await loadWorldInfo(bookName).catch(() => null);
            if (data) recordCreatedBook(bookName);
        }
        return data;
    }

    async function refreshIndex() {
        const ctx = getContext();
        const character = ctx?.characters?.[ctx?.characterId] || null;
        const loreCfg = getLoreCfg();
        const campaignBookNames = new Set(getAllCampaignBookNames());
        const managedBookNames = new Set(loreCfg.managedBooks || []);

        const wi = safeOpt(() => worldInfoModule, {}) || {};
        const metaKey = safeOpt(() => wi.METADATA_KEY, 'world_info') || 'world_info';
        const chatMeta = ctx?.chatMetadata || safeOpt(() => chat_metadata, {}) || {};
        const activeBookNames = resolveActiveLorebookNames({
            character,
            charLore: safeOpt(() => wi.world_info?.charLore, []) || [],
            chatBook: chatMeta?.[metaKey] || '',
            globalBooks: safeOpt(() => wi.selected_world_info, []) || [],
            available: Array.isArray(world_names) ? world_names : [],
        });

        const all = [];
        const seenIds = new Set();
        const loadedBooks = new Set();
        const pushEntries = (entries) => {
            for (const e of entries) {
                if (!e || !e.id || seenIds.has(e.id)) continue;
                seenIds.add(e.id);
                all.push(e);
            }
        };

        if (typeof loadWorldInfo === 'function') {
            // 1. Active ST books (read-only)
            for (const bookName of activeBookNames) {
                if (loadedBooks.has(bookName)) continue;
                loadedBooks.add(bookName);
                const isCampaignOrManaged = campaignBookNames.has(bookName) || managedBookNames.has(bookName);
                try {
                    const data = await loadWorldInfo(bookName);
                    if (data?.entries) {
                        pushEntries(indexLoreEntriesV2(data.entries, bookName, !isCampaignOrManaged, {
                            includeDisabled: isCampaignOrManaged && loreCfg.includeDisabledInManaged,
                        }));
                    }
                } catch { /* ignore missing book */ }
            }

            // 2. Managed books (explicitly configured)
            for (const bookName of managedBookNames) {
                if (loadedBooks.has(bookName)) continue;
                loadedBooks.add(bookName);
                try {
                    const data = await loadWorldInfo(bookName);
                    if (data?.entries) {
                        pushEntries(indexLoreEntriesV2(data.entries, bookName, false, {
                            includeDisabled: loreCfg.includeDisabledInManaged,
                        }));
                    }
                } catch { /* ignore missing book */ }
            }

            // 3. Campaign overlay books
            for (const bookName of campaignBookNames) {
                if (loadedBooks.has(bookName)) continue;
                loadedBooks.add(bookName);
                try {
                    const book = await loadWorldInfo(bookName);
                    if (book?.entries) {
                        pushEntries(indexLoreEntriesV2(book.entries, bookName, false, {
                            includeDisabled: loreCfg.includeDisabledInManaged,
                        }));
                    }
                } catch { /* book not created yet */ }
            }
        }

        // 4. Embedded character card lorebook (V2 character_book)
        if (character) {
            pushEntries(normalizeEmbeddedV2Entries(character));
        }

        cachedEntries = all;
        searchIndex = all.length ? buildLoreSearchIndex(all) : null;
        taxonomy = (all.length && loreCfg.taxonomyEnabled) ? buildLoreTaxonomy(all, {
            maxFolders: 20,
            minFolderSize: 5,
            aiSummaryCache: getLoreMeta()?.aiSummaryCache || {},
        }) : null;

        const lm = getLoreMeta();
        if (lm) {
            lm.externalBook = character?.data?.extensions?.world || activeBookNames[0] || '';
        }
        return all;
    }

    async function ensureIndexed() {
        if (!cachedEntries.length) {
            await refreshIndex();
        }
        return cachedEntries;
    }

    /**
     * Records entries activated natively by SillyTavern's World Info scanner (`WORLD_INFO_ACTIVATED`).
     * Supports raw ST entry arrays (`{ world, uid, comment, key }`) or string entry IDs.
     */
    function recordNativeWorldInfoActivated(rawEntries = []) {
        const list = Array.isArray(rawEntries) ? rawEntries : [];
        const ids = new Set();
        const byUidTitle = new Map();
        for (const e of cachedEntries) {
            byUidTitle.set(`${String(e.uid)}::${e.title.toLowerCase()}`, e.id);
        }

        for (const item of list) {
            if (typeof item === 'string') {
                if (item.trim()) ids.add(item.trim());
                continue;
            }
            if (!item || typeof item !== 'object') continue;
            if (item.id && cachedEntries.some(e => e.id === item.id)) {
                ids.add(item.id);
                continue;
            }
            const worldName = String(item.world || item.bookName || '').trim();
            const uid = item.uid ?? item.id;
            if (worldName && uid !== undefined) {
                const candidate = `${worldName}::${uid}`;
                if (searchIndex?.entriesById?.has(candidate) || cachedEntries.some(e => e.id === candidate)) {
                    ids.add(candidate);
                    continue;
                }
            }
            const title = String(item.comment || item.title || '').trim().toLowerCase();
            if (uid !== undefined && title) {
                const match = byUidTitle.get(`${String(uid)}::${title}`);
                if (match) {
                    ids.add(match);
                    continue;
                }
            }
            // Match solely by uid when unambiguous across indexed external books
            if (uid !== undefined) {
                const matches = cachedEntries.filter(e => String(e.uid) === String(uid));
                if (matches.length === 1) ids.add(matches[0].id);
            }
        }

        nativeActiveIds = [...ids];
        const lm = getLoreMeta();
        if (lm) {
            lm.nativeActiveIds = nativeActiveIds;
            saveMetadataDebounced();
        }
        return nativeActiveIds;
    }

    function getNativeActiveIds() {
        const lm = getLoreMeta();
        return nativeActiveIds.length ? [...nativeActiveIds] : [...(lm?.nativeActiveIds || [])];
    }

    function getTaxonomyFolders() {
        if (!cachedEntries.length) return [];
        const tax = ensureTaxonomy();
        return tax?.folders || [];
    }

    /**
     * Full unified per-turn lorebook evaluation pipeline (Proposals A + B + C + D + E).
     */
    async function evaluateTurn({
        state = {},
        recentMessages = [],
        userText = '',
        expandedTerms = [],
        openedFolderIds = [],
        decisionIds = null,
        turn = 0,
        nativeIdsOverride = null,
    } = {}) {
        await ensureIndexed();
        const cfg = getLoreCfg();
        const lm = getLoreMeta();
        const pinnedIds = lm?.pinnedIds || [];
        const activeNativeIds = Array.isArray(nativeIdsOverride) ? nativeIdsOverride : getNativeActiveIds();
        const toolIds = [...new Set([...(pendingToolPulledIds || []), ...(lm?.toolPulledIds || [])])];
        pendingToolPulledIds = [];

        if (!cachedEntries.length) {
            lastScored = [];
            lastAmbiguous = false;
            lastBudgeted = { anchors: [], working: [], stubs: [], droppedIds: [], totalTokens: 0, dedupedNativeCount: 0 };
            lastPromptZones = null;
            return { anchors: [], working: [], stubs: [], scored: [], ambiguous: false, promptZones: null, budgeted: lastBudgeted, stats: {} };
        }

        // Match ST keywords across recent + user text
        const recentProse = [
            ...(Array.isArray(recentMessages) ? recentMessages.map(m => stripDialogueColors(typeof m === 'string' ? m : (m?.mes ?? m?.content ?? ''))) : []),
            String(userText || ''),
        ].join('\n');
        const keywordHits = [];
        for (const e of cachedEntries) {
            if (matchEntryKeywords(e, recentProse)) keywordHits.push(e.id);
        }
        if (lm) lm.keywordIds = keywordHits;

        const effectiveDecisionIds = Array.isArray(decisionIds)
            ? [...new Set(decisionIds.map(String).filter(Boolean))]
            : (lm?.decisionIds || []);
        if (lm && Array.isArray(decisionIds)) {
            lm.decisionIds = effectiveDecisionIds;
        }

        // Legacy strategy fallback
        if (cfg.strategy === 'legacy') {
            const legacyActive = selectActiveLoreEntries({
                allEntries: cachedEntries,
                pinnedIds,
                agentIds: [...new Set([...effectiveDecisionIds, ...(lm?.agentIds || [])])],
                keywordIds: keywordHits,
                maxActivations: cfg.maxActivations,
            });
            const anchors = legacyActive.filter(e => e.constant || pinnedIds.includes(e.id))
                .map(e => ({ ...e, tier: 'anchor', anchorKind: pinnedIds.includes(e.id) ? 'pinned' : 'constant' }));
            const working = legacyActive.filter(e => !e.constant && !pinnedIds.includes(e.id))
                .map(e => ({ ...e, tier: 'working', source: e.activationSource || 'keyword' }));
            lastScored = [];
            lastAmbiguous = false;
            lastBudgeted = budgetLoreEntries({
                anchors,
                working,
                stubs: [],
                maxLoreTokens: cfg.maxLoreTokens,
                maxActivations: cfg.maxActivations,
                nativeActiveIds: activeNativeIds,
                coexistence: cfg.nativeCoexistence,
            });
            lastPromptZones = projectLoreZones({
                ...lastBudgeted,
                anchorPlacement: cfg.anchorPlacement,
            });
            lastTurnStats = { ...lastPromptZones.stats, strategy: 'legacy', ambiguous: false };
            if (lm) {
                lm.lastTurnStats = lastTurnStats;
                saveMetadataDebounced();
            }
            return { ...lastBudgeted, scored: [], ambiguous: false, promptZones: lastPromptZones, budgeted: lastBudgeted, stats: lastTurnStats };
        }

        // Build state-grounded query channels (Proposal A)
        const channels = cfg.useStateChannels
            ? extractStateQueryChannels(state, recentMessages, userText)
            : { high: userText ? [userText] : [], medium: [], base: recentMessages.slice(-4).map(m => stripDialogueColors(typeof m === 'string' ? m : (m?.mes ?? m?.content ?? ''))) };

        // Optional Stage-1/Stage-2 Taxonomy candidate scoping (Proposal B)
        let candidateFilterSet = null;
        if (cfg.taxonomyEnabled) {
            const tax = ensureTaxonomy();
            if (tax?.folders?.length) {
                let openIds = Array.isArray(openedFolderIds) && openedFolderIds.length ? openedFolderIds : [];
                if (!openIds.length) {
                    const qTerms = tokenizeLoreText([
                        ...channels.high,
                        ...channels.medium,
                        ...expandedTerms,
                    ].join(' '));
                    const routed = scoreFoldersLocally(tax.folders, qTerms, { maxFoldersOpen: cfg.maxFoldersOpen });
                    openIds = routed.map(f => f.id || f);
                }
                const collected = collectFolderCandidates(tax, searchIndex?.entriesById || new Map(cachedEntries.map(e => [e.id, e])), openIds, {
                    pinnedIds,
                    nativeActiveIds: activeNativeIds,
                    maxCandidates: Math.max(24, cfg.maxActivations * 4),
                });
                if (collected.length) {
                    candidateFilterSet = new Set(collected.map(c => c.id));
                    // Ensure keyword hits & constants & tool/decision pulls are always eligible
                    for (const id of [...keywordHits, ...pinnedIds, ...toolIds, ...effectiveDecisionIds]) {
                        candidateFilterSet.add(id);
                    }
                }
            }
        }

        if (!searchIndex) searchIndex = buildLoreSearchIndex(cachedEntries);
        let scored = queryLoreIndex(searchIndex, {
            channels,
            extraTerms: Array.isArray(expandedTerms) ? expandedTerms : [],
            keywordHits,
            nativeActiveIds: activeNativeIds,
            topK: candidateFilterSet ? Math.max(48, cfg.maxActivations * 4) : 32,
            useGraph: cfg.useCrossRefGraph,
            graphDamping: cfg.graphDamping,
        });

        if (candidateFilterSet) {
            scored = scored.filter(r => candidateFilterSet.has(r.entry.id));
        }

        lastScored = scored;
        lastAmbiguous = isScoreDistributionAmbiguous(scored, { topN: Math.min(8, cfg.ambiguityRerankCap || 10) });

        // Working Memory + Hysteresis (Proposal C)
        const sceneSig = computeLoreSceneSignature(state);
        let wmResult;
        if (cfg.workingMemoryEnabled) {
            wmResult = updateWorkingMemory(lm?.workingMemory || {}, {
                allEntries: cachedEntries,
                scoredEntries: scored,
                decisionIds: effectiveDecisionIds,
                toolPulledIds: toolIds,
                pinnedIds,
                nativeActiveIds: activeNativeIds,
                sceneSig,
                turn,
                config: cfg,
            });
            if (lm) {
                lm.workingMemory = wmResult.memory;
                // Keep only currently active tool-pulled entries in metadata
                lm.toolPulledIds = wmResult.working.filter(w => w.source === 'tool').map(w => w.id);
            }
        } else {
            const anchors = cachedEntries
                .filter(e => e.constant || pinnedIds.includes(e.id))
                .map(e => ({ ...e, tier: 'anchor', anchorKind: pinnedIds.includes(e.id) ? 'pinned' : 'constant' }));
            const anchorIds = new Set(anchors.map(a => a.id));
            const working = scored
                .filter(r => !anchorIds.has(r.entry.id) && r.normalizedScore >= cfg.activateThreshold)
                .map(r => ({ ...r.entry, tier: 'working', score: r.score, normalizedScore: r.normalizedScore, source: effectiveDecisionIds.includes(r.entry.id) ? 'decision' : 'score' }));
            wmResult = { anchors, working, stubs: [], memory: lm?.workingMemory || {}, stats: {} };
        }

        lastBudgeted = budgetLoreEntries({
            anchors: wmResult.anchors,
            working: wmResult.working,
            stubs: wmResult.stubs,
            maxLoreTokens: cfg.maxLoreTokens,
            maxActivations: cfg.maxActivations,
            nativeActiveIds: activeNativeIds,
            coexistence: cfg.nativeCoexistence,
        });

        lastPromptZones = projectLoreZones({
            ...lastBudgeted,
            anchorPlacement: cfg.anchorPlacement,
        });

        lastTurnStats = {
            ...lastPromptZones.stats,
            ...wmResult.stats,
            strategy: cfg.strategy,
            ambiguous: lastAmbiguous,
            maxLoreTokens: cfg.maxLoreTokens,
            expandedTermsCount: Array.isArray(expandedTerms) ? expandedTerms.length : 0,
        };

        if (lm) {
            lm.lastTurnStats = lastTurnStats;
            saveMetadataDebounced();
        }

        return {
            anchors: lastBudgeted.anchors,
            working: lastBudgeted.working,
            stubs: lastBudgeted.stubs,
            scored,
            ambiguous: lastAmbiguous,
            promptZones: lastPromptZones,
            budgeted: lastBudgeted,
            stats: lastTurnStats,
        };
    }

    /**
     * Applies Pass-2 Decisions ambiguity rerank selections on top of the current turn's scored pool.
     */
    async function applyRerankResults(rerankedIds = [], { state = {}, recentMessages = [], userText = '', turn = 0 } = {}) {
        const clean = [...new Set((Array.isArray(rerankedIds) ? rerankedIds : []).map(String).filter(Boolean))];
        if (!clean.length) return lastBudgeted ? { ...lastBudgeted, promptZones: lastPromptZones } : null;
        return evaluateTurn({
            state,
            recentMessages,
            userText,
            decisionIds: clean,
            turn,
        });
    }

    /**
     * Proposal D `SearchLorebook` tool backend: fast local BM25+graph search with optional category/folder filter.
     */
    async function searchLocal(query = '', { category = '', limit = 5 } = {}) {
        await ensureIndexed();
        if (!cachedEntries.length) return [];
        if (!searchIndex) searchIndex = buildLoreSearchIndex(cachedEntries);
        const cap = Math.max(1, Math.min(8, Number(limit) || 5));

        const results = queryLoreIndex(searchIndex, {
            channels: { high: [String(query || '')], medium: [], base: [] },
            topK: cap * 3,
            useGraph: true,
            graphDamping: 0.25,
        });

        const catNorm = String(category || '').trim().toLowerCase();
        const filtered = catNorm
            ? results.filter(r =>
                String(r.entry.group || '').toLowerCase().includes(catNorm)
                || String(r.entry.bookName || '').toLowerCase().includes(catNorm)
                || String(r.entry.title || '').toLowerCase().includes(catNorm)
            )
            : results;

        const lm = getLoreMeta();
        return filtered.slice(0, cap).map(r => ({
            id: r.entry.id,
            title: r.entry.title,
            bookName: r.entry.bookName,
            readOnly: r.entry.readOnly,
            score: Number(r.normalizedScore.toFixed(3)),
            preview: summarizeEntryCard(r.entry, { maxChars: 140, aiSummaryCache: lm?.aiSummaryCache }),
            content: r.entry.content,
        }));
    }

    /**
     * Proposal D `ReadLoreEntry` tool backend: returns canonical full entry text and promotes IDs into Working Memory.
     */
    async function readAndPinEntries(ids = []) {
        await ensureIndexed();
        const wanted = [...new Set((Array.isArray(ids) ? ids : [ids]).map(String).filter(Boolean))];
        if (!wanted.length) return [];
        const byId = searchIndex?.entriesById || new Map(cachedEntries.map(e => [e.id, e]));
        const found = [];
        const lm = getLoreMeta();
        const toolSet = new Set(lm?.toolPulledIds || []);

        for (const id of wanted) {
            const entry = byId.get(id);
            if (!entry) continue;
            found.push({
                id: entry.id,
                title: entry.title,
                bookName: entry.bookName,
                readOnly: entry.readOnly,
                content: entry.content,
                tokenCount: entry.tokenCount,
            });
            toolSet.add(entry.id);
            pendingToolPulledIds.push(entry.id);
        }

        if (lm && found.length) {
            lm.toolPulledIds = [...toolSet];
            saveMetadataDebounced();
        }
        return found;
    }

    async function scanKeywords(recentText) {
        await ensureIndexed();
        const lm = getLoreMeta();
        if (!lm) return [];
        lm.keywordIds = cachedEntries.filter(e => matchEntryKeywords(e, recentText)).map(e => e.id);
        saveMetadataDebounced();
        return getActiveEntries();
    }

    function getActiveEntries() {
        if (lastBudgeted) {
            return [
                ...lastBudgeted.anchors.map(e => ({ ...e, tier: 'anchor', activationSource: e.anchorKind || 'anchor' })),
                ...lastBudgeted.working.map(e => ({ ...e, tier: 'working', activationSource: e.source || 'working' })),
            ];
        }
        const lm = getLoreMeta();
        if (!lm || !cachedEntries.length) return [];
        const cfg = getLoreCfg();
        return selectActiveLoreEntries({
            allEntries: cachedEntries,
            pinnedIds: lm.pinnedIds,
            agentIds: [...new Set([...(lm.decisionIds || []), ...(lm.agentIds || [])])],
            keywordIds: lm.keywordIds,
            maxActivations: cfg.maxActivations,
        });
    }

    function getActiveStubs() {
        return lastBudgeted?.stubs || [];
    }

    function getPromptZones() {
        return lastPromptZones;
    }

    function getLastTurnStats() {
        return lastTurnStats || getLoreMeta()?.lastTurnStats || null;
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
        recordCreatedBook(overlayName);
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

    /**
     * Decoupled post-turn Chronicle Writer: records new story facts strictly to `GF_<prefix>_Chronicle`
     * without mutating external card books or interfering with pre-turn activation rankings.
     */
    async function runChroniclePass(recentText) {
        const ctx = getContext();
        const chatId = ctx?.chatId;
        if (!chatId) return null;
        const canCommit = createChatCommitGuard(chatId, () => getContext()?.chatId);
        const cfg = getConfig();

        await ensureIndexed();
        if (!cachedEntries.length) return { ok: true, notes: 0 };

        const lm = getLoreMeta();
        const messages = buildLorebookAgentMessages({
            allEntries: getActiveEntries().length ? getActiveEntries() : cachedEntries.slice(0, 40),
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

        if (parsed.chronicleNotes.length) {
            await appendChronicleNotes(parsed.chronicleNotes);
        }
        onUpdated?.();
        return { ok: true, activated: 0, notes: parsed.chronicleNotes.length };
    }

    async function runAgentPass(recentText) {
        return runChroniclePass(recentText);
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
        ensureIndexed,
        resetCache,
        recordNativeWorldInfoActivated,
        getNativeActiveIds,
        getTaxonomyFolders,
        evaluateTurn,
        applyRerankResults,
        searchLocal,
        readAndPinEntries,
        scanKeywords,
        getActiveEntries,
        getActiveStubs,
        getPromptZones,
        getLastTurnStats,
        getAllEntries: () => cachedEntries,
        getPinnedIds: () => getLoreMeta()?.pinnedIds || [],
        getKeywordIds: () => getLoreMeta()?.keywordIds || [],
        setDecisionActiveIds,
        togglePin,
        runChroniclePass,
        runAgentPass,
        upsertCategoryEntry,
        snapshotBooks,
        rollbackLorebookToMessage,
        branchCampaignBooks,
        getCategoryBookName,
        getAllCampaignBookNames,
        getExistingCampaignBookNames,
        deleteCampaignBooks,
    };
}
