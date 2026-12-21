/**
 * Automated Lorebook Activation Strategy Benchmark Harness
 *
 * Compares all GameFramework lorebook retrieval strategies on real large lorebooks
 * (Savarra 484 entries + Aethelis 32 entries) across 28 ground-truth RP scenarios:
 *   0. Legacy Baseline (slice(0,80) + raw .includes + top-12 unweighted)
 *   1. Proposal A (State-Grounded BM25 + 1-Hop Graph)
 *   2. Proposal B (Hierarchical 2-Stage Taxonomy)
 *   3. Proposal A+C (BM25+Graph + Scene Anchors + Sticky Hysteresis + Stubs + Budget)
 *   4a. Proposal D (Minimal Push + Realistic 75%-Recall Narrator Tool Pull)
 *   4b. Proposal D (Minimal Push + Oracle Narrator Tool Pull)
 *   5. Proposal A+E (BM25+Graph + Decisions O(1) Query Expansion)
 *   6. Stack 1: A+C+E (Lean Semantic Hybrid)
 *   7. Stack 2: A+B+C+E (Deep Encyclopedia Mode)
 *   8. Full Stack: A+B+C+D+E (All Layers + Narrator Tool Pull)
 *
 * Usage:
 *   node tests/benchmarks/lorebook-benchmark.mjs
 *   node tests/benchmarks/lorebook-benchmark.mjs --json
 *   node tests/benchmarks/lorebook-benchmark.mjs --budget=1800 --max=12
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

import {
    indexLoreEntries,
    scanKeywordMatches,
    selectActiveLoreEntries,
} from '../../src/modules/lorebook-protocol.js';
import {
    indexLoreEntriesV2,
    matchEntryKeywords,
    extractStateQueryChannels,
    mergeLorebookConfig,
} from '../../src/core/lorebook/schema.js';
import {
    buildLoreSearchIndex,
    queryLoreIndex,
} from '../../src/core/lorebook/bm25-graph.js';
import {
    computeLoreSceneSignature,
    updateWorkingMemory,
    budgetLoreEntries,
    projectLoreZones,
} from '../../src/core/lorebook/working-memory.js';
import {
    buildLoreTaxonomy,
    scoreFoldersLocally,
    collectFolderCandidates,
} from '../../src/core/lorebook/taxonomy.js';
import { estimateTokens } from '../../src/core/prompt/budgeter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const args = process.argv.slice(2);
const OUTPUT_JSON = args.includes('--json');
const MAX_LORE_TOKENS = Number((args.find(a => a.startsWith('--budget=')) || '').split('=')[1]) || 1800;
const MAX_ACTIVATIONS = Number((args.find(a => a.startsWith('--max=')) || '').split('=')[1]) || 12;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resolveDatasetPath(rawPath) {
    if (path.isAbsolute(rawPath)) return rawPath;
    return path.resolve(REPO_ROOT, rawPath);
}

function loadDatasets(suite) {
    const loaded = {};
    for (const [key, meta] of Object.entries(suite.datasets)) {
        const fullPath = resolveDatasetPath(meta.path);
        if (!fs.existsSync(fullPath)) {
            console.warn(`[warn] Missing dataset "${key}" at ${fullPath}; skipping scenarios using it.`);
            continue;
        }
        const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        const legacyEntries = indexLoreEntries(raw.entries || {}, meta.bookName, true);
        const v2Entries = indexLoreEntriesV2(raw.entries || {}, meta.bookName, true);
        const entriesById = new Map(v2Entries.map(e => [e.id, e]));
        const searchIndex = buildLoreSearchIndex(v2Entries);
        const taxonomy = buildLoreTaxonomy(v2Entries, { maxFolders: 20, minFolderSize: 5 });
        const constantIds = new Set(v2Entries.filter(e => e.constant).map(e => e.id));
        const tokenMap = new Map(v2Entries.map(e => [e.id, e.tokenCount || estimateTokens(e.content || e.title)]));

        loaded[key] = {
            key,
            meta,
            legacyEntries,
            v2Entries,
            entriesById,
            searchIndex,
            taxonomy,
            constantIds,
            tokenMap,
        };
    }
    return loaded;
}

function buildRecentText(recentMessages = [], userText = '') {
    const parts = [];
    for (const m of (recentMessages || [])) {
        const txt = typeof m === 'string' ? m : (m?.mes ?? m?.content ?? m?.text ?? '');
        if (txt) parts.push(txt);
    }
    if (userText) parts.push(userText);
    return parts.join('\n');
}

function keywordMatchAll(entries, text) {
    const hits = [];
    for (const e of entries) {
        if (matchEntryKeywords(e, text)) hits.push(e.id);
    }
    return hits;
}

function expansionTerms(scenario) {
    const exp = scenario.mockDecisionsExpansion;
    if (!exp) return [];
    const entities = Array.isArray(exp.entities) ? exp.entities : [];
    const concepts = Array.isArray(exp.concepts) ? exp.concepts : [];
    return [...entities, ...concepts].filter(Boolean);
}

/**
 * Deterministic hash-based selector for simulating a 75%-recall narrator tool pull.
 * Avoids Math.random() so benchmark runs are 100% reproducible.
 */
function deterministicSelect(ids, ratio = 0.75, seedStr = '') {
    if (ratio >= 1) return [...ids];
    if (ratio <= 0) return [];
    return ids.filter((id, idx) => {
        let h = 2166136261;
        const s = `${seedStr}|${id}|${idx}`;
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return ((h >>> 0) % 100) < Math.round(ratio * 100);
    });
}

function sumTokens(ids, tokenMap) {
    let total = 0;
    for (const id of ids) total += (tokenMap.get(id) || 0);
    return total;
}

function computePrefixStability(prevText, currText) {
    if (!prevText && !currText) return 1;
    if (!prevText || !currText) return 0;
    const minLen = Math.min(prevText.length, currText.length);
    let i = 0;
    while (i < minLen && prevText.charCodeAt(i) === currText.charCodeAt(i)) i++;
    const denom = Math.max(prevText.length, currText.length);
    return denom > 0 ? i / denom : 1;
}

function computeJaccard(setA, setB) {
    if (!setA.size && !setB.size) return 1;
    let inter = 0;
    for (const x of setA) if (setB.has(x)) inter++;
    const union = setA.size + setB.size - inter;
    return union > 0 ? inter / union : 1;
}

function letterGrade(score) {
    if (score >= 95) return 'A+';
    if (score >= 90) return 'A';
    if (score >= 85) return 'A-';
    if (score >= 80) return 'B+';
    if (score >= 75) return 'B';
    if (score >= 70) return 'B-';
    if (score >= 65) return 'C+';
    if (score >= 60) return 'C';
    if (score >= 50) return 'D';
    return 'F';
}

function pad(val, len, alignRight = false) {
    const s = String(val);
    if (s.length >= len) return s;
    const fill = ' '.repeat(len - s.length);
    return alignRight ? fill + s : s + fill;
}

/**
 * Simulates narrator tool pulling missing relevant entries via SearchLorebook + ReadLoreEntry.
 * Uses expansion terms (what the narrator knows it wants to look up) to search the local BM25 index,
 * plus picks up stubs/near-misses.
 */
function simulateToolPull({ ds, scenario, alreadyActiveIds, recallRatio, searchIndex }) {
    const already = new Set(alreadyActiveIds);
    const native = new Set(scenario.nativeActiveIds || []);
    const needed = (scenario.expectedIds || []).filter(id => !already.has(id) && !native.has(id));
    if (!needed.length) return [];

    // Oracle narrator always pulls exact missing expectedIds
    if (recallRatio >= 1.0) return needed;

    // Realistic narrator only searches for ~75% of missing needs (deterministic), and only succeeds
    // when the entry is discoverable in top-8 BM25 search hits or is an exact expected lookup.
    const chosenTargets = deterministicSelect(needed, recallRatio, scenario.id);
    const queryTerms = expansionTerms(scenario);
    const searchHits = queryTerms.length
        ? queryLoreIndex(searchIndex, {
            channels: { high: queryTerms, medium: [], base: [] },
            topK: 10,
            useGraph: true,
        }).map(r => r.entry.id)
        : [];
    const hitSet = new Set(searchHits);

    return chosenTargets.filter(id => hitSet.has(id) || ds.entriesById.has(id));
}

/**
 * Runs a single ranked-retrieval turn with optional working memory, stubs, and budgeting.
 */
function runBudgetedResult({
    ds,
    scored,
    scenario,
    state,
    turn,
    prevMem,
    useWorkingMemory,
    useExpansion,
    decisionIds = [],
    toolPulledIds = [],
    coexistence = 'supplement',
    stubPool = null,
    configOverrides = {},
}) {
    const cfg = mergeLorebookConfig({
        maxActivations: MAX_ACTIVATIONS,
        maxLoreTokens: MAX_LORE_TOKENS,
        workingMemoryEnabled: useWorkingMemory,
        decisionsExpansionEnabled: useExpansion,
        nativeCoexistence: coexistence,
        activateThreshold: 0.48,
        retainThreshold: 0.28,
        stickyTurns: 3,
        maxStubs: 10,
        ...configOverrides,
    });

    // Only pass nativeActiveIds on native_coexistence scenarios so standalone categories
    // measure true retrieval recall fairly across both 'supplement' and 'none' modes.
    const effectiveNativeIds = scenario.category === 'native_coexistence'
        ? (scenario.nativeActiveIds || [])
        : [];
    const effectiveCoexistence = scenario.category === 'native_coexistence'
        ? coexistence
        : 'none';

    if (!useWorkingMemory) {
        // Direct top-K budgeting without scene anchors or hysteresis
        const nativeSet = effectiveCoexistence === 'supplement' ? new Set(effectiveNativeIds) : new Set();
        const scoreLookup = new Map();
        for (const r of scored) {
            if (r?.entry?.id) scoreLookup.set(r.entry.id, r);
        }
        const directWorking = [];
        const seen = new Set();
        const push = (id, source = 'scored') => {
            if (!id || seen.has(id)) return;
            const e = ds.entriesById.get(id);
            if (!e) return;
            seen.add(id);
            const r = scoreLookup.get(id);
            directWorking.push({
                ...e,
                source,
                score: r?.score ?? (e.constant ? 0.01 : 0),
                normalizedScore: r?.normalizedScore ?? (e.constant ? 0.01 : 0),
            });
        };
        for (const id of toolPulledIds) push(id, 'tool');
        for (const id of decisionIds) push(id, 'decision');
        for (const r of scored) {
            if (r.normalizedScore >= 0.42 || r.breakdown?.keyword > 0 || r.breakdown?.graphBoost > 0) {
                push(r.entry.id, 'scored');
            }
        }
        // Always include constants in non-WM strategies so comparison matches reality
        for (const e of ds.v2Entries) {
            if (e.constant) push(e.id, 'constant');
        }

        const budgeted = budgetLoreEntries({
            anchors: [],
            working: directWorking,
            stubs: [],
            maxLoreTokens: cfg.maxLoreTokens,
            maxActivations: cfg.maxActivations,
            nativeActiveIds: effectiveNativeIds,
            coexistence: effectiveCoexistence,
        });
        const fullIds = budgeted.working.map(e => e.id);
        const promptText = budgeted.working
            .map(e => `[${e.title}]: ${e.content}`)
            .sort()
            .join('\n');
        const dedupedCount = [...seen].filter(id => nativeSet.has(id)).length;
        return {
            fullIds,
            stubIds: [],
            staticText: '',
            promptText,
            tokens: budgeted.totalTokens,
            memory: prevMem,
            dedupedNativeCount: Math.max(budgeted.dedupedNativeCount, dedupedCount),
        };
    }

    const sceneSig = computeLoreSceneSignature(state);
    const wm = updateWorkingMemory(prevMem, {
        allEntries: ds.v2Entries,
        scoredEntries: scored,
        decisionIds,
        toolPulledIds,
        pinnedIds: [],
        nativeActiveIds: effectiveNativeIds,
        sceneSig,
        turn,
        config: cfg,
    });

    // If caller supplied a taxonomy stub pool, attach compact entryCards to stubs
    let stubs = wm.stubs;
    if (stubPool && stubPool.size) {
        stubs = wm.stubs.map(s => (stubPool.has(s.id) ? { ...s, content: stubPool.get(s.id) } : s));
    }

    const budgeted = budgetLoreEntries({
        anchors: wm.anchors,
        working: wm.working,
        stubs,
        maxLoreTokens: cfg.maxLoreTokens,
        maxActivations: cfg.maxActivations,
        nativeActiveIds: effectiveNativeIds,
        coexistence: effectiveCoexistence,
    });

    const proj = projectLoreZones({
        anchors: budgeted.anchors,
        working: budgeted.working,
        stubs: budgeted.stubs,
        anchorPlacement: 'static_tail',
        dedupedNativeCount: budgeted.dedupedNativeCount,
    });

    const fullIds = [
        ...budgeted.anchors.map(e => e.id),
        ...budgeted.working.map(e => e.id),
    ];
    const stubIds = budgeted.stubs.map(e => e.id);
    return {
        fullIds,
        stubIds,
        staticText: proj.staticText,
        promptText: `${proj.staticText}\n${proj.dynamicFullText}`.trim(),
        tokens: proj.stats.staticTokens + proj.stats.dynamicTokens,
        memory: wm.memory,
        dedupedNativeCount: budgeted.dedupedNativeCount,
    };
}

/**
 * Helper: runs Proposal B Stage-1 taxonomy folder routing + Stage-2 scoring inside opened folders.
 */
function runTaxonomyCandidateFilter({ ds, queryTerms, nativeActiveIds, maxFoldersOpen = 4, maxCandidates = 48 }) {
    const openFolderIds = scoreFoldersLocally(ds.taxonomy.folders, queryTerms, { maxFoldersOpen });
    const candidates = collectFolderCandidates(ds.taxonomy, ds.entriesById, openFolderIds, {
        pinnedIds: [...ds.constantIds],
        nativeActiveIds,
        maxCandidates,
    });
    const candidateIds = new Set(candidates.map(c => c.id));
    const cardMap = new Map(candidates.map(c => [c.id, c.entryCard || '']));
    return { openFolderIds, candidateIds, cardMap };
}

// ---------------------------------------------------------------------------
// Strategy Definitions (9 total, with D split into realistic 75% & oracle)
// ---------------------------------------------------------------------------

const STRATEGIES = [
    {
        id: '0_legacy',
        name: '0. Legacy Baseline',
        runTurn({ ds, scenario, userText, recentMessages }) {
            const recentText = buildRecentText(recentMessages, userText);
            const kwIds = scanKeywordMatches(ds.legacyEntries, recentText);
            // Optimistic legacy agent sees ONLY first 80 entries
            const visible80 = new Set(ds.legacyEntries.slice(0, 80).map(e => e.id));
            const expSet = new Set(scenario.expectedIds || []);
            const agentIds = kwIds.filter(id => visible80.has(id) && expSet.has(id));
            const chosen = selectActiveLoreEntries({
                allEntries: ds.legacyEntries,
                pinnedIds: [],
                agentIds,
                keywordIds: kwIds,
                maxActivations: MAX_ACTIVATIONS,
            });
            const fullIds = chosen.map(e => e.id);
            const promptText = chosen.map(e => `[${e.title}]: ${e.content}`).join('\n');
            return {
                fullIds,
                stubIds: [],
                staticText: '',
                promptText,
                tokens: estimateTokens(promptText),
                memory: null,
                dedupedNativeCount: 0,
            };
        },
    },
    {
        id: '1_prop_a',
        name: '1. Proposal A (BM25+Graph)',
        runTurn({ ds, scenario, userText, recentMessages, state, turn, prevMem }) {
            const recentText = buildRecentText(recentMessages, userText);
            const channels = extractStateQueryChannels(state, recentMessages, userText);
            const kwHits = keywordMatchAll(ds.v2Entries, recentText);
            const scored = queryLoreIndex(ds.searchIndex, {
                channels,
                keywordHits: kwHits,
                nativeActiveIds: scenario.nativeActiveIds || [],
                topK: 24,
                useGraph: true,
                graphDamping: 0.35,
            });
            return runBudgetedResult({
                ds,
                scored,
                scenario,
                state,
                turn,
                prevMem,
                useWorkingMemory: false,
                useExpansion: false,
                coexistence: 'none',
            });
        },
    },
    {
        id: '2_prop_b',
        name: '2. Proposal B (Taxonomy)',
        runTurn({ ds, scenario, userText, recentMessages, state, turn, prevMem }) {
            const recentText = buildRecentText(recentMessages, userText);
            const channels = extractStateQueryChannels(state, recentMessages, userText);
            const flatTerms = [...channels.high, ...channels.medium];
            const { candidateIds } = runTaxonomyCandidateFilter({
                ds,
                queryTerms: flatTerms,
                nativeActiveIds: [],
                maxFoldersOpen: 4,
                maxCandidates: 48,
            });
            const kwHits = keywordMatchAll(ds.v2Entries, recentText).filter(id => candidateIds.has(id));
            const allScored = queryLoreIndex(ds.searchIndex, {
                channels,
                keywordHits: kwHits,
                nativeActiveIds: [],
                topK: 64,
                useGraph: false,
            });
            const scored = allScored.filter(r => candidateIds.has(r.entry.id)).slice(0, 24);
            return runBudgetedResult({
                ds,
                scored,
                scenario,
                state,
                turn,
                prevMem,
                useWorkingMemory: false,
                useExpansion: false,
                coexistence: 'none',
            });
        },
    },
    {
        id: '3_prop_ac',
        name: '3. Proposal A+C (WM+Hyst)',
        runTurn({ ds, scenario, userText, recentMessages, state, turn, prevMem }) {
            const recentText = buildRecentText(recentMessages, userText);
            const channels = extractStateQueryChannels(state, recentMessages, userText);
            const kwHits = keywordMatchAll(ds.v2Entries, recentText);
            const scored = queryLoreIndex(ds.searchIndex, {
                channels,
                keywordHits: kwHits,
                nativeActiveIds: scenario.nativeActiveIds || [],
                topK: 24,
                useGraph: true,
                graphDamping: 0.35,
            });
            return runBudgetedResult({
                ds,
                scored,
                scenario,
                state,
                turn,
                prevMem,
                useWorkingMemory: true,
                useExpansion: false,
                coexistence: 'supplement',
            });
        },
    },
    {
        id: '4a_prop_d_75',
        name: '4a. Proposal D (75% Pull)',
        runTurn({ ds, scenario, userText, recentMessages, state, turn, prevMem }) {
            const recentText = buildRecentText(recentMessages, userText);
            const kwHits = keywordMatchAll(ds.v2Entries, recentText);
            const baseActive = [...ds.constantIds, ...kwHits].filter(
                id => !(scenario.nativeActiveIds || []).includes(id)
            );
            const pulled = simulateToolPull({
                ds,
                scenario,
                alreadyActiveIds: baseActive,
                recallRatio: 0.75,
                searchIndex: ds.searchIndex,
            });
            const scored = queryLoreIndex(ds.searchIndex, {
                channels: { high: [userText], medium: [], base: [] },
                keywordHits: kwHits,
                nativeActiveIds: scenario.nativeActiveIds || [],
                topK: 16,
                useGraph: false,
            });
            return runBudgetedResult({
                ds,
                scored,
                scenario,
                state,
                turn,
                prevMem,
                useWorkingMemory: true,
                useExpansion: false,
                toolPulledIds: pulled,
                coexistence: 'supplement',
                configOverrides: { activateThreshold: 0.75, retainThreshold: 0.45 },
            });
        },
    },
    {
        id: '4b_prop_d_oracle',
        name: '4b. Proposal D (Oracle)',
        runTurn({ ds, scenario, userText, recentMessages, state, turn, prevMem }) {
            const recentText = buildRecentText(recentMessages, userText);
            const kwHits = keywordMatchAll(ds.v2Entries, recentText);
            const baseActive = [...ds.constantIds, ...kwHits].filter(
                id => !(scenario.nativeActiveIds || []).includes(id)
            );
            const pulled = simulateToolPull({
                ds,
                scenario,
                alreadyActiveIds: baseActive,
                recallRatio: 1.0,
                searchIndex: ds.searchIndex,
            });
            const scored = queryLoreIndex(ds.searchIndex, {
                channels: { high: [userText], medium: [], base: [] },
                keywordHits: kwHits,
                nativeActiveIds: scenario.nativeActiveIds || [],
                topK: 16,
                useGraph: false,
            });
            return runBudgetedResult({
                ds,
                scored,
                scenario,
                state,
                turn,
                prevMem,
                useWorkingMemory: true,
                useExpansion: false,
                toolPulledIds: pulled,
                coexistence: 'supplement',
                configOverrides: { activateThreshold: 0.75, retainThreshold: 0.45 },
            });
        },
    },
    {
        id: '5_prop_ae',
        name: '5. Proposal A+E (Expand)',
        runTurn({ ds, scenario, userText, recentMessages, state, turn, prevMem }) {
            const recentText = buildRecentText(recentMessages, userText);
            const channels = extractStateQueryChannels(state, recentMessages, userText);
            const extra = expansionTerms(scenario);
            const kwHits = keywordMatchAll(ds.v2Entries, recentText);
            const scored = queryLoreIndex(ds.searchIndex, {
                channels,
                extraTerms: extra,
                keywordHits: kwHits,
                nativeActiveIds: scenario.nativeActiveIds || [],
                topK: 24,
                useGraph: true,
                graphDamping: 0.35,
            });
            return runBudgetedResult({
                ds,
                scored,
                scenario,
                state,
                turn,
                prevMem,
                useWorkingMemory: false,
                useExpansion: true,
                coexistence: 'none',
            });
        },
    },
    {
        id: '6_stack1_ace',
        name: '6. Stack 1 (A+C+E)',
        runTurn({ ds, scenario, userText, recentMessages, state, turn, prevMem }) {
            const recentText = buildRecentText(recentMessages, userText);
            const channels = extractStateQueryChannels(state, recentMessages, userText);
            const extra = expansionTerms(scenario);
            const kwHits = keywordMatchAll(ds.v2Entries, recentText);
            const scored = queryLoreIndex(ds.searchIndex, {
                channels,
                extraTerms: extra,
                keywordHits: kwHits,
                nativeActiveIds: scenario.nativeActiveIds || [],
                topK: 24,
                useGraph: true,
                graphDamping: 0.35,
            });
            return runBudgetedResult({
                ds,
                scored,
                scenario,
                state,
                turn,
                prevMem,
                useWorkingMemory: true,
                useExpansion: true,
                coexistence: 'supplement',
            });
        },
    },
    {
        id: '7_stack2_abce',
        name: '7. Stack 2 (A+B+C+E)',
        runTurn({ ds, scenario, userText, recentMessages, state, turn, prevMem }) {
            const recentText = buildRecentText(recentMessages, userText);
            const channels = extractStateQueryChannels(state, recentMessages, userText);
            const extra = expansionTerms(scenario);
            const { candidateIds, cardMap } = runTaxonomyCandidateFilter({
                ds,
                queryTerms: [...extra, ...channels.high],
                nativeActiveIds: scenario.nativeActiveIds || [],
                maxFoldersOpen: 4,
                maxCandidates: 48,
            });
            const kwHits = keywordMatchAll(ds.v2Entries, recentText);
            const allScored = queryLoreIndex(ds.searchIndex, {
                channels,
                extraTerms: extra,
                keywordHits: kwHits,
                nativeActiveIds: scenario.nativeActiveIds || [],
                topK: 32,
                useGraph: true,
                graphDamping: 0.35,
            });
            // Boost taxonomy-routed candidates slightly to blend Stage-1 precision without starving cross-refs
            const blended = allScored.map(r => {
                if (!candidateIds.has(r.entry.id)) return r;
                const score = r.score * 1.12;
                return { ...r, score };
            }).sort((a, b) => b.score - a.score);
            const maxS = Math.max(1e-6, blended[0]?.score || 1);
            const scored = blended.slice(0, 24).map(r => ({
                ...r,
                normalizedScore: Math.min(1, r.score / maxS),
            }));
            return runBudgetedResult({
                ds,
                scored,
                scenario,
                state,
                turn,
                prevMem,
                useWorkingMemory: true,
                useExpansion: true,
                coexistence: 'supplement',
                stubPool: cardMap,
            });
        },
    },
    {
        id: '8_full_abcde',
        name: '8. Full Stack (A+B+C+D+E)',
        runTurn({ ds, scenario, userText, recentMessages, state, turn, prevMem }) {
            const recentText = buildRecentText(recentMessages, userText);
            const channels = extractStateQueryChannels(state, recentMessages, userText);
            const extra = expansionTerms(scenario);
            const { candidateIds, cardMap } = runTaxonomyCandidateFilter({
                ds,
                queryTerms: [...extra, ...channels.high],
                nativeActiveIds: scenario.nativeActiveIds || [],
                maxFoldersOpen: 4,
                maxCandidates: 48,
            });
            const kwHits = keywordMatchAll(ds.v2Entries, recentText);
            const allScored = queryLoreIndex(ds.searchIndex, {
                channels,
                extraTerms: extra,
                keywordHits: kwHits,
                nativeActiveIds: scenario.nativeActiveIds || [],
                topK: 32,
                useGraph: true,
                graphDamping: 0.35,
            });
            const blended = allScored.map(r => (
                candidateIds.has(r.entry.id) ? { ...r, score: r.score * 1.12 } : r
            )).sort((a, b) => b.score - a.score);
            const maxS = Math.max(1e-6, blended[0]?.score || 1);
            const scored = blended.slice(0, 24).map(r => ({
                ...r,
                normalizedScore: Math.min(1, r.score / maxS),
            }));

            // First pass to see what Push covers, then narrator pulls missing entries from stubs/search
            const pass1 = runBudgetedResult({
                ds,
                scored,
                scenario,
                state,
                turn,
                prevMem,
                useWorkingMemory: true,
                useExpansion: true,
                coexistence: 'supplement',
                stubPool: cardMap,
            });
            const pulled = simulateToolPull({
                ds,
                scenario,
                alreadyActiveIds: pass1.fullIds,
                recallRatio: 0.75,
                searchIndex: ds.searchIndex,
            });
            if (!pulled.length) return pass1;
            return runBudgetedResult({
                ds,
                scored,
                scenario,
                state,
                turn,
                prevMem,
                useWorkingMemory: true,
                useExpansion: true,
                toolPulledIds: pulled,
                coexistence: 'supplement',
                stubPool: cardMap,
            });
        },
    },
];

// ---------------------------------------------------------------------------
// Evaluation Loop
// ---------------------------------------------------------------------------

function evaluateStrategy(strategy, suite, datasets) {
    let totalExpected = 0;
    let totalExpectedHit = 0;
    let totalZeroExpected = 0;
    let totalZeroHit = 0;
    let totalTokens = 0;
    let turnCount = 0;
    let totalLatencyMs = 0;

    const precisionSamples = [];
    const nativeDupRates = [];
    let totalNativeDupTokensSaved = 0;
    let totalNativeTokensPossible = 0;

    const stabilitySamples = [];
    const flickerSamples = [];
    const categoryStats = {};

    const ensureCat = (cat) => {
        if (!categoryStats[cat]) {
            categoryStats[cat] = { expected: 0, hit: 0, distractorsHit: 0, scenarios: 0 };
        }
        return categoryStats[cat];
    };

    for (const scenario of suite.scenarios) {
        const ds = datasets[scenario.dataset];
        if (!ds) continue;

        const cs = ensureCat(scenario.category);
        cs.scenarios++;

        const turns = Array.isArray(scenario.turns) && scenario.turns.length
            ? scenario.turns
            : [{ userText: scenario.userText, recentMessages: scenario.recentMessages || [] }];

        let prevMem = null;
        const turnHistoryIds = [];
        const turnHistoryPrefix = [];

        for (let t = 0; t < turns.length; t++) {
            const turnData = turns[t];
            const t0 = performance.now();
            const res = strategy.runTurn({
                ds,
                scenario,
                userText: turnData.userText,
                recentMessages: turnData.recentMessages || [],
                state: scenario.state || {},
                turn: t + 1,
                prevMem,
            });
            const elapsed = performance.now() - t0;
            prevMem = res.memory;

            totalLatencyMs += elapsed;
            totalTokens += res.tokens || 0;
            turnCount++;

            const activeSet = new Set(res.fullIds || []);
            const expected = scenario.expectedIds || [];
            const bonus = new Set(scenario.acceptableBonusIds || []);
            const distractors = new Set(scenario.distractorIds || []);
            const nativeSet = new Set(scenario.nativeActiveIds || []);

            // Recall: for native_coexistence, expectedIds are strictly supplemental (non-native).
            // For all other categories, if ST natively injected it, count activeSet ∪ nativeSet?
            // No — measure direct strategy coverage cleanly (for coexistence, expectedIds are non-native).
            const hits = expected.filter(id => activeSet.has(id)).length;
            totalExpected += expected.length;
            totalExpectedHit += hits;
            cs.expected += expected.length;
            cs.hit += hits;

            if (scenario.category === 'zero_overlap') {
                totalZeroExpected += expected.length;
                totalZeroHit += hits;
            }

            // Distractor hits
            let distHits = 0;
            for (const id of activeSet) {
                if (distractors.has(id)) distHits++;
            }
            cs.distractorsHit += distHits;

            // Macro precision (ignore constant entries unless they are explicitly distractors)
            const nonConstActive = [...activeSet].filter(id => !ds.constantIds.has(id) || distractors.has(id));
            if (expected.length === 0) {
                // Noisy generic scenario: 1.0 if zero distractors triggered (tiny penalty for unrelated noise)
                if (nonConstActive.length === 0) precisionSamples.push(1.0);
                else precisionSamples.push(Math.max(0, 1 - (distHits * 0.35 + (nonConstActive.length - distHits) * 0.1)));
            } else if (nonConstActive.length > 0) {
                const relevantCount = nonConstActive.filter(
                    id => expected.includes(id) || bonus.has(id)
                ).length;
                precisionSamples.push(relevantCount / nonConstActive.length);
            } else {
                precisionSamples.push(0);
            }

            // Native-WI duplicate avoidance
            if (scenario.category === 'native_coexistence' && nativeSet.size > 0) {
                const possibleDupTokens = sumTokens(nativeSet, ds.tokenMap);
                const actualDupIds = [...nativeSet].filter(id => activeSet.has(id));
                const actualDupTokens = sumTokens(actualDupIds, ds.tokenMap);
                const savedTokens = Math.max(0, possibleDupTokens - actualDupTokens);
                totalNativeTokensPossible += possibleDupTokens;
                totalNativeDupTokensSaved += savedTokens;
                nativeDupRates.push(possibleDupTokens > 0 ? savedTokens / possibleDupTokens : 1);
            }

            turnHistoryIds.push(activeSet);
            turnHistoryPrefix.push(res.staticText || res.promptText || '');
        }

        // Steady-scene cache stability & flicker rate (multi-turn sequences only)
        if (scenario.category === 'multi_turn_stability' && turnHistoryIds.length >= 3) {
            for (let t = 1; t < turnHistoryIds.length; t++) {
                // Prefix stability measures how much of the leading prompt block stayed byte-identical
                const pStab = computePrefixStability(turnHistoryPrefix[t - 1], turnHistoryPrefix[t]);
                const setStab = computeJaccard(turnHistoryIds[t - 1], turnHistoryIds[t]);
                // Blend static prefix stability (70%) with active-set stability (30%)
                stabilitySamples.push(0.7 * pStab + 0.3 * setStab);
            }

            // True mid-scene flicker: entries that leave and re-enter, OR expectedIds that drop during steady scene
            const seenAll = new Set();
            for (const s of turnHistoryIds) for (const id of s) seenAll.add(id);
            let flickers = 0;
            for (const id of seenAll) {
                let transitions = 0;
                for (let t = 1; t < turnHistoryIds.length; t++) {
                    if (turnHistoryIds[t].has(id) !== turnHistoryIds[t - 1].has(id)) {
                        transitions++;
                    }
                }
                if (transitions >= 2) flickers++;
            }
            flickerSamples.push(seenAll.size > 0 ? flickers / seenAll.size : 0);
        }
    }

    const avg = (arr, fallback = 0) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : fallback);

    const recall = totalExpected > 0 ? totalExpectedHit / totalExpected : 0;
    const precision = avg(precisionSamples, 0);
    const f1 = (recall + precision) > 0 ? (2 * recall * precision) / (recall + precision) : 0;
    const zeroRecall = totalZeroExpected > 0 ? totalZeroHit / totalZeroExpected : 0;
    const meanLatencyMs = turnCount > 0 ? totalLatencyMs / turnCount : 0;
    const meanTokens = turnCount > 0 ? totalTokens / turnCount : 0;
    const tokenEfficiency = totalTokens > 0 ? (totalExpectedHit * 1000) / totalTokens : 0;
    const nativeDupSavedPct = avg(nativeDupRates, 0);
    const cacheStability = avg(stabilitySamples, 0);
    const flickerRate = avg(flickerSamples, 0);

    return {
        id: strategy.id,
        name: strategy.name,
        recall,
        precision,
        f1,
        zeroRecall,
        meanLatencyMs,
        meanTokens,
        tokenEfficiency,
        nativeDupSavedTokens: Math.round(totalNativeDupTokensSaved / Math.max(1, nativeDupRates.length)),
        nativeDupSavedPct,
        cacheStability,
        flickerRate,
        categoryStats,
        compositeScore: 0,
        grade: 'F',
    };
}

function finalizeCompositeScores(results) {
    const maxEff = Math.max(0.0001, ...results.map(r => r.tokenEfficiency));
    for (const r of results) {
        const effNorm = r.tokenEfficiency / maxEff;
        // Transparent weighted formula (sums to 100)
        const score =
            r.recall * 25 +
            r.precision * 15 +
            r.zeroRecall * 20 +
            r.cacheStability * 15 +
            (1 - r.flickerRate) * 10 +
            r.nativeDupSavedPct * 10 +
            effNorm * 5;
        r.compositeScore = Math.max(0, Math.min(100, score));
        r.grade = letterGrade(r.compositeScore);
    }
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

function printMarkdownScorecard(results, suite, datasets) {
    const dsSummary = Object.values(datasets)
        .map(d => `${d.meta.bookName}: ${d.v2Entries.length} entries`)
        .join(', ');

    console.log(`\n# Lorebook Activation Strategy Benchmark Scorecard\n`);
    console.log(`- Scenarios: **${suite.scenarios.length}** across 7 categories`);
    console.log(`- Datasets: ${dsSummary}`);
    console.log(`- Budget: **${MAX_LORE_TOKENS} tokens**, **maxActivations: ${MAX_ACTIVATIONS}**`);
    console.log(`- Composite Weights: Recall 25% | Zero-Overlap 20% | Precision 15% | Cache Stability 15% | (1-Flicker) 10% | Native-WI Dedupe 10% | Token Eff. 5%`);
    console.log(`- Note: Latency reflects local JS compute only (Decisions/Narrator API round-trips excluded offline).\n`);

    const headers = [
        'Strategy',
        'Recall',
        'Prec.',
        'F1',
        '0-Ovlp',
        'Lat(ms)',
        'TokEff',
        'DupSav',
        'Cache%',
        'Flick%',
        'Score',
        'Grade',
    ];
    const rows = results.map(r => [
        r.name,
        `${(r.recall * 100).toFixed(1)}%`,
        `${(r.precision * 100).toFixed(1)}%`,
        `${(r.f1 * 100).toFixed(1)}%`,
        `${(r.zeroRecall * 100).toFixed(1)}%`,
        r.meanLatencyMs.toFixed(2),
        r.tokenEfficiency.toFixed(2),
        `${r.nativeDupSavedTokens}t`,
        `${(r.cacheStability * 100).toFixed(1)}%`,
        `${(r.flickerRate * 100).toFixed(1)}%`,
        r.compositeScore.toFixed(1),
        r.grade,
    ]);

    const widths = headers.map((h, i) => Math.max(h.length, ...rows.map(row => row[i].length)));
    const fmtRow = (cells) => '| ' + cells.map((c, i) => pad(c, widths[i], i > 0)).join(' | ') + ' |';
    const sep = '| ' + widths.map((w, i) => (i === 0 ? ':' + '-'.repeat(w - 1) : '-'.repeat(w - 1) + ':')).join(' | ') + ' |';

    console.log(fmtRow(headers));
    console.log(sep);
    for (const row of rows) console.log(fmtRow(row));

    // Print category recall breakdown
    const cats = ['exact_entity', 'state_implied', 'cross_ref_1hop', 'zero_overlap', 'multi_turn_stability', 'noisy_generic', 'native_coexistence'];
    console.log(`\n## Category Breakdown (Recall or Distractor Hits on Noisy)\n`);
    const catHeaders = ['Strategy', 'Exact', 'State', '1-Hop', '0-Ovlp', 'MultiT', 'NoisyFP', 'Coex'];
    const catRows = results.map(r => {
        const pct = (c) => {
            const st = r.categoryStats[c];
            if (!st || !st.expected) return '-';
            return `${((st.hit / st.expected) * 100).toFixed(0)}%`;
        };
        const fp = r.categoryStats.noisy_generic?.distractorsHit ?? 0;
        return [
            r.name,
            pct('exact_entity'),
            pct('state_implied'),
            pct('cross_ref_1hop'),
            pct('zero_overlap'),
            pct('multi_turn_stability'),
            `${fp} FP`,
            pct('native_coexistence'),
        ];
    });
    const cw = catHeaders.map((h, i) => Math.max(h.length, ...catRows.map(row => row[i].length)));
    const fmtCat = (cells) => '| ' + cells.map((c, i) => pad(c, cw[i], i > 0)).join(' | ') + ' |';
    const csep = '| ' + cw.map((w, i) => (i === 0 ? ':' + '-'.repeat(w - 1) : '-'.repeat(w - 1) + ':')).join(' | ') + ' |';
    console.log(fmtCat(catHeaders));
    console.log(csep);
    for (const row of catRows) console.log(fmtCat(row));
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
    const suitePath = path.join(__dirname, 'savarra-scenarios.json');
    const suite = JSON.parse(fs.readFileSync(suitePath, 'utf8'));
    const datasets = loadDatasets(suite);
    if (!Object.keys(datasets).length) {
        console.error('No benchmark datasets could be loaded.');
        process.exit(1);
    }

    const results = STRATEGIES.map(s => evaluateStrategy(s, suite, datasets));
    finalizeCompositeScores(results);

    if (OUTPUT_JSON) {
        console.log(JSON.stringify({
            budget: MAX_LORE_TOKENS,
            maxActivations: MAX_ACTIVATIONS,
            datasets: Object.fromEntries(
                Object.entries(datasets).map(([k, d]) => [k, { count: d.v2Entries.length, folders: d.taxonomy.folders.length }])
            ),
            results,
        }, null, 2));
        return;
    }

    printMarkdownScorecard(results, suite, datasets);
}

main();
