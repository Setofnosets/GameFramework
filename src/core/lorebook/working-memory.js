/**
 * Proposal C: Scene-Anchored Working Memory, Schmitt-Trigger Hysteresis,
 * Per-Entry Token Budgeting, Native-WI Deduplication & Two-Zone Projection.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { estimateTokens } from '../prompt/budgeter.js';
import { DEFAULT_LOREBOOK_CONFIG, mergeLorebookConfig } from './schema.js';

function normPart(val) {
    return String(val ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function stableSortByOrderThenId(entries) {
    return [...entries].sort((a, b) => {
        const orderDiff = (b.order ?? 100) - (a.order ?? 100);
        if (orderDiff !== 0) return orderDiff;
        return String(a.id).localeCompare(String(b.id));
    });
}

/**
 * Computes a stable normalized scene signature: `location|presentCastSorted|arcPhase`.
 */
export function computeLoreSceneSignature(state = {}) {
    const world = state?.world || {};
    const location = normPart(world.location);
    const arcPhase = normPart(world.arcPhase);

    const castObj = world.cast && typeof world.cast === 'object' ? world.cast : {};
    const castList = Array.isArray(castObj) ? castObj : Object.values(castObj);
    const presentNames = [];
    for (const c of castList) {
        if (!c || typeof c !== 'object') continue;
        if (String(c.presence || '').toLowerCase() === 'present' && c.name) {
            presentNames.push(normPart(c.name));
        }
    }
    presentNames.sort();

    return `${location}|${presentNames.join(',')}|${arcPhase}`;
}

/**
 * Updates Tier 1 (Scene Anchors), Tier 2 (Sticky Working Memory with Schmitt-trigger hysteresis),
 * and Tier 3 (Peripheral <Lore_Index> Stubs).
 */
export function updateWorkingMemory(prevMem = {}, {
    allEntries = [],
    scoredEntries = [],
    decisionIds = [],
    toolPulledIds = [],
    pinnedIds = [],
    nativeActiveIds = [],
    sceneSig = '',
    turn = 0,
    config = {},
} = {}) {
    const cfg = mergeLorebookConfig(config);
    const stickyTurns = Math.max(1, Number(cfg.stickyTurns) || 3);
    const activateThreshold = Number.isFinite(Number(cfg.activateThreshold)) ? Number(cfg.activateThreshold) : 0.60;
    const retainThreshold = Number.isFinite(Number(cfg.retainThreshold)) ? Number(cfg.retainThreshold) : 0.35;
    const maxStubs = Math.max(0, Number(cfg.maxStubs) ?? 10);
    const maxSceneAnchors = Math.max(1, Math.min(4, Math.floor((Number(cfg.maxActivations) || 12) / 3)));

    const entriesById = new Map();
    for (const e of allEntries) {
        if (e && e.id) entriesById.set(e.id, e);
    }

    const scoreMap = new Map();
    for (const r of scoredEntries) {
        const id = r?.entry?.id ?? r?.id;
        if (id) scoreMap.set(id, r);
    }

    const pinnedSet = new Set(Array.isArray(pinnedIds) ? pinnedIds : []);
    const decisionSet = new Set(Array.isArray(decisionIds) ? decisionIds : []);
    const toolSet = new Set(Array.isArray(toolPulledIds) ? toolPulledIds : []);
    const nativeSet = new Set(Array.isArray(nativeActiveIds) ? nativeActiveIds : []);

    const prev = (prevMem && typeof prevMem === 'object') ? prevMem : {};
    const prevSceneSig = String(prev.sceneSig || '');
    const sceneChanged = sceneSig !== prevSceneSig || !Array.isArray(prev.anchorIds);
    const prevWorking = (prev.working && typeof prev.working === 'object') ? prev.working : {};
    const prevCooldowns = (prev.cooldowns && typeof prev.cooldowns === 'object') ? prev.cooldowns : {};

    // Prune expired cooldowns
    const cooldowns = {};
    for (const [id, until] of Object.entries(prevCooldowns)) {
        if (Number(until) > turn) cooldowns[id] = Number(until);
    }

    // --- Tier 1: Scene Anchors ---
    const pinnedAnchorIds = new Set();
    const constantAnchorIds = new Set();
    for (const e of allEntries) {
        if (pinnedSet.has(e.id)) pinnedAnchorIds.add(e.id);
        else if (e.constant) constantAnchorIds.add(e.id);
    }
    const fixedAnchorIds = new Set([...pinnedAnchorIds, ...constantAnchorIds]);

    let sceneAnchorIds;
    if (sceneChanged) {
        const candidates = [];
        for (const r of scoredEntries) {
            const e = r?.entry || entriesById.get(r?.id);
            if (!e || fixedAnchorIds.has(e.id)) continue;
            if (e.delay && e.delay > turn) continue;
            const norm = r.normalizedScore ?? 0;
            const stateBoost = r.breakdown?.stateBoost ?? 0;
            if (stateBoost > 0 && norm >= activateThreshold) {
                candidates.push({ entry: e, norm, score: r.score ?? 0, stateBoost });
            }
        }
        candidates.sort((a, b) => (b.norm - a.norm) || (b.score - a.score) || (b.stateBoost - a.stateBoost) || ((b.entry.order ?? 100) - (a.entry.order ?? 100)) || String(a.entry.id).localeCompare(String(b.entry.id)));
        sceneAnchorIds = candidates
            .slice(0, maxSceneAnchors)
            .map(c => c.entry.id);
    } else {
        sceneAnchorIds = prev.anchorIds.filter(id => entriesById.has(id) && !fixedAnchorIds.has(id));
    }

    const anchorIdSet = new Set([...fixedAnchorIds, ...sceneAnchorIds]);
    const anchors = stableSortByOrderThenId(
        [...anchorIdSet]
            .map(id => entriesById.get(id))
            .filter(Boolean)
    ).map(e => {
        const sr = scoreMap.get(e.id);
        const anchorKind = pinnedAnchorIds.has(e.id)
            ? 'pinned'
            : (constantAnchorIds.has(e.id) ? 'constant' : 'scene');
        return {
            ...e,
            tier: 'anchor',
            anchorKind,
            score: sr?.score ?? 0,
            normalizedScore: sr?.normalizedScore ?? 0,
        };
    });

    // --- Tier 2: Sticky Working Memory (Schmitt-trigger hysteresis) ---
    const workingState = {};
    const workingList = [];
    let expiredCount = 0;
    let enteredCount = 0;
    let retainedCount = 0;

    // 2a. Evaluate existing working entries first
    for (const [id, meta] of Object.entries(prevWorking)) {
        if (anchorIdSet.has(id)) continue;
        const entry = entriesById.get(id);
        if (!entry) {
            expiredCount++;
            continue;
        }

        const entrySticky = (entry.sticky && entry.sticky > 0) ? entry.sticky : stickyTurns;
        const lastTurn = Number.isFinite(Number(meta.lastTurn)) ? Number(meta.lastTurn) : (turn - 1);
        const elapsed = turn > lastTurn ? (turn - lastTurn) : 0;
        const remainingTtl = Math.max(0, (Number(meta.ttl) || 0) - elapsed);
        const scoreRec = scoreMap.get(id);
        const normScore = scoreRec?.normalizedScore ?? 0;

        if (toolSet.has(id) || decisionSet.has(id)) {
            const nextTtl = entrySticky;
            workingState[id] = {
                ttl: nextTtl,
                lastTurn: turn,
                enteredTurn: meta.enteredTurn ?? turn,
                source: toolSet.has(id) ? 'tool' : 'decision',
                lastScore: Math.max(normScore, meta.lastScore ?? 0),
            };
            workingList.push({
                ...entry,
                tier: 'working',
                ttl: nextTtl,
                score: scoreRec?.score ?? 0,
                normalizedScore: normScore,
                source: workingState[id].source,
            });
            retainedCount++;
            continue;
        }

        if (normScore >= activateThreshold) {
            // Strong re-hit refreshes sticky TTL
            workingState[id] = {
                ttl: entrySticky,
                lastTurn: turn,
                enteredTurn: meta.enteredTurn ?? turn,
                source: meta.source || 'score',
                lastScore: normScore,
            };
            workingList.push({
                ...entry,
                tier: 'working',
                ttl: entrySticky,
                score: scoreRec?.score ?? 0,
                normalizedScore: normScore,
                source: workingState[id].source,
            });
            retainedCount++;
        } else if (normScore >= retainThreshold || remainingTtl > 0) {
            // Schmitt-trigger retain band or active sticky TTL
            const nextTtl = remainingTtl;
            workingState[id] = {
                ttl: nextTtl,
                lastTurn: turn,
                enteredTurn: meta.enteredTurn ?? turn,
                source: meta.source || 'score',
                lastScore: normScore,
            };
            workingList.push({
                ...entry,
                tier: 'working',
                ttl: nextTtl,
                score: scoreRec?.score ?? 0,
                normalizedScore: normScore,
                source: workingState[id].source,
            });
            retainedCount++;
        } else {
            // Expired cleanly; honor entry-level cooldown if set
            expiredCount++;
            if (entry.cooldown && entry.cooldown > 0) {
                cooldowns[id] = turn + entry.cooldown;
            }
        }
    }

    // 2b. Force-enter tool-pulled & decision entries not already in anchors/working
    const forceEnter = (ids, source) => {
        for (const id of ids) {
            if (anchorIdSet.has(id) || workingState[id]) continue;
            const entry = entriesById.get(id);
            if (!entry) continue;
            const entrySticky = (entry.sticky && entry.sticky > 0) ? entry.sticky : stickyTurns;
            const scoreRec = scoreMap.get(id);
            workingState[id] = {
                ttl: entrySticky,
                lastTurn: turn,
                enteredTurn: turn,
                source,
                lastScore: scoreRec?.normalizedScore ?? 1.0,
            };
            workingList.push({
                ...entry,
                tier: 'working',
                ttl: entrySticky,
                score: scoreRec?.score ?? 0,
                normalizedScore: scoreRec?.normalizedScore ?? 1.0,
                source,
            });
            enteredCount++;
            // Clear cooldown if narrator explicitly pulled it via tool
            if (source === 'tool') delete cooldowns[id];
        }
    };
    forceEnter(toolSet, 'tool');
    forceEnter(decisionSet, 'decision');

    // 2c. Enter newly qualifying high-score entries (respecting cooldown & delay)
    for (const r of scoredEntries) {
        const entry = r?.entry || entriesById.get(r?.id);
        if (!entry || anchorIdSet.has(entry.id) || workingState[entry.id]) continue;
        if ((cooldowns[entry.id] ?? -1) > turn) continue;
        if (entry.delay && entry.delay > turn) continue;

        const normScore = r.normalizedScore ?? 0;
        if (normScore >= activateThreshold) {
            const entrySticky = (entry.sticky && entry.sticky > 0) ? entry.sticky : stickyTurns;
            workingState[entry.id] = {
                ttl: entrySticky,
                lastTurn: turn,
                enteredTurn: turn,
                source: 'score',
                lastScore: normScore,
            };
            workingList.push({
                ...entry,
                tier: 'working',
                ttl: entrySticky,
                score: r.score ?? 0,
                normalizedScore: normScore,
                source: 'score',
            });
            enteredCount++;
        }
    }

    // Sort working entries deterministically: tool/decision first, then normalizedScore desc, then order desc, then id asc
    const sourceRank = (s) => (s === 'tool' ? 2 : (s === 'decision' ? 1 : 0));
    workingList.sort((a, b) => {
        const srDiff = sourceRank(b.source) - sourceRank(a.source);
        if (srDiff !== 0) return srDiff;
        const nDiff = (b.normalizedScore ?? 0) - (a.normalizedScore ?? 0);
        if (Math.abs(nDiff) > 1e-9) return nDiff;
        const oDiff = (b.order ?? 100) - (a.order ?? 100);
        if (oDiff !== 0) return oDiff;
        return String(a.id).localeCompare(String(b.id));
    });

    // --- Tier 3: Peripheral <Lore_Index> Stubs ---
    const stubCandidates = [];
    for (const r of scoredEntries) {
        const entry = r?.entry || entriesById.get(r?.id);
        if (!entry || anchorIdSet.has(entry.id) || workingState[entry.id]) continue;
        if ((cooldowns[entry.id] ?? -1) > turn) continue;
        if (entry.delay && entry.delay > turn) continue;

        const normScore = r.normalizedScore ?? 0;
        if (normScore >= retainThreshold && normScore < activateThreshold) {
            if (nativeSet.has(entry.id) && cfg.nativeCoexistence === 'supplement') continue;
            stubCandidates.push({
                ...entry,
                tier: 'stub',
                score: r.score ?? 0,
                normalizedScore: normScore,
            });
        }
    }
    stubCandidates.sort((a, b) => {
        const nDiff = (b.normalizedScore ?? 0) - (a.normalizedScore ?? 0);
        if (Math.abs(nDiff) > 1e-9) return nDiff;
        return String(a.id).localeCompare(String(b.id));
    });
    const stubs = maxStubs > 0 ? stubCandidates.slice(0, maxStubs) : [];

    const memory = {
        sceneSig: String(sceneSig || ''),
        anchorIds: sceneAnchorIds,
        working: workingState,
        cooldowns,
        lastTurn: turn,
    };

    return {
        anchors,
        working: workingList,
        stubs,
        memory,
        stats: {
            sceneChanged,
            expiredCount,
            enteredCount,
            retainedCount,
        },
    };
}

function formatStubSnippet(content, maxLen = 90) {
    const clean = String(content || '').replace(/\s+/g, ' ').trim();
    if (clean.length <= maxLen) return clean;
    const cut = clean.slice(0, maxLen);
    const lastSpace = cut.lastIndexOf(' ');
    return (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim() + '...';
}

function formatStubLine(entry) {
    const snippet = formatStubSnippet(entry.content, 85);
    return `- [${entry.id}] ${entry.title}${snippet ? `: ${snippet}` : ''}`;
}

function entryTokenCost(entry) {
    if (Number.isFinite(Number(entry.tokenCount)) && Number(entry.tokenCount) > 0) {
        return Number(entry.tokenCount);
    }
    return estimateTokens(entry.content || entry.title);
}

function sortByRelevanceDesc(entries) {
    return [...entries].sort((a, b) => {
        const nDiff = (b.normalizedScore ?? 0) - (a.normalizedScore ?? 0);
        if (Math.abs(nDiff) > 1e-9) return nDiff;
        const sDiff = (b.score ?? 0) - (a.score ?? 0);
        if (Math.abs(sDiff) > 1e-9) return sDiff;
        const oDiff = (b.order ?? 100) - (a.order ?? 100);
        if (oDiff !== 0) return oDiff;
        return String(a.id).localeCompare(String(b.id));
    });
}

/**
 * Enforces native-WI deduplication, maxActivations (on full entries), and maxLoreTokens
 * per-entry while preventing large unpinned `constant` entries from starving scene/working/tool entries.
 * Selects by relevance score desc (never equal-order lexicographic ID), then stably sorts
 * kept anchors by `order` desc + `id` asc for prompt-cache prefix stability.
 */
export function budgetLoreEntries({
    anchors = [],
    working = [],
    stubs = [],
    maxLoreTokens = DEFAULT_LOREBOOK_CONFIG.maxLoreTokens,
    maxActivations = 12,
    nativeActiveIds = [],
    coexistence = 'supplement',
} = {}) {
    const tokenCap = Math.max(0, Number(maxLoreTokens) || 0);
    const actCap = Math.max(0, Number(maxActivations) || 0);
    const shouldDedupeNative = coexistence === 'supplement';
    const nativeSet = shouldDedupeNative ? new Set(Array.isArray(nativeActiveIds) ? nativeActiveIds : []) : new Set();

    const seen = new Set();
    const keptAnchors = [];
    const keptWorking = [];
    const keptStubs = [];
    const droppedIds = [];
    const deferredConstants = [];
    let usedTokens = 0;
    let fullCount = 0;
    let dedupedNativeCount = 0;

    // Partition anchors: pinned > scene > constant (untagged non-constant anchors act as scene anchors)
    const pinnedAnchors = [];
    const sceneAnchors = [];
    const constantAnchors = [];
    for (const a of anchors) {
        if (!a || !a.id) continue;
        if (a.anchorKind === 'pinned') pinnedAnchors.push(a);
        else if (a.anchorKind === 'constant' || (a.constant && a.anchorKind !== 'pinned')) constantAnchors.push(a);
        else sceneAnchors.push(a);
    }

    const sortedSceneAnchors = sortByRelevanceDesc(sceneAnchors);
    // For constants, prefer higher relevance and smaller token footprint so one 1400t constant doesn't eat the cap
    const sortedConstants = [...constantAnchors].sort((a, b) => {
        const nDiff = (b.normalizedScore ?? 0) - (a.normalizedScore ?? 0);
        if (Math.abs(nDiff) > 1e-9) return nDiff;
        const cDiff = entryTokenCost(a) - entryTokenCost(b);
        if (cDiff !== 0) return cDiff;
        const oDiff = (b.order ?? 100) - (a.order ?? 100);
        if (oDiff !== 0) return oDiff;
        return String(a.id).localeCompare(String(b.id));
    });

    const sourceRank = (s) => (s === 'tool' ? 2 : (s === 'decision' ? 1 : 0));
    const sortedWorking = [...working].sort((a, b) => {
        const srDiff = sourceRank(b.source) - sourceRank(a.source);
        if (srDiff !== 0) return srDiff;
        const nDiff = (b.normalizedScore ?? 0) - (a.normalizedScore ?? 0);
        if (Math.abs(nDiff) > 1e-9) return nDiff;
        const sDiff = (b.score ?? 0) - (a.score ?? 0);
        if (Math.abs(sDiff) > 1e-9) return sDiff;
        const oDiff = (b.order ?? 100) - (a.order ?? 100);
        if (oDiff !== 0) return oDiff;
        return String(a.id).localeCompare(String(b.id));
    });

    const explicitWorking = sortedWorking.filter(w => w && (w.source === 'tool' || w.source === 'decision'));
    const scoredWorking = sortedWorking.filter(w => w && w.source !== 'tool' && w.source !== 'decision');

    const tryAddFull = (entry, targetArr, { maxTok = tokenCap, maxCount = actCap, deferOnCap = false } = {}) => {
        if (!entry || !entry.id || seen.has(entry.id)) return false;
        if (nativeSet.has(entry.id)) {
            seen.add(entry.id);
            dedupedNativeCount++;
            return false;
        }
        const cost = entryTokenCost(entry);
        if (fullCount >= maxCount || usedTokens + cost > maxTok) {
            if (deferOnCap) {
                deferredConstants.push(entry);
            } else {
                seen.add(entry.id);
                droppedIds.push(entry.id);
            }
            return false;
        }
        seen.add(entry.id);
        targetArr.push(entry);
        fullCount++;
        usedTokens += cost;
        return true;
    };

    const hasDynamic = sortedWorking.length > 0 || sortedSceneAnchors.length > 0;
    const constTokenCap = hasDynamic ? Math.floor(tokenCap * 0.45) : tokenCap;
    const constActCap = hasDynamic ? Math.max(1, Math.floor(actCap * 0.5)) : actCap;

    // 1. User-pinned anchors always first
    for (const a of pinnedAnchors) tryAddFull(a, keptAnchors);
    // 2. Explicit narrator tool pulls & Decisions rerank/activations
    for (const w of explicitWorking) tryAddFull(w, keptWorking);
    // 3. Relevance-ranked scene anchors (fixes equal-order lexicographic eviction!)
    for (const a of sortedSceneAnchors) tryAddFull(a, keptAnchors);
    // 4. Relevance-ranked working memory entries
    for (const w of scoredWorking) tryAddFull(w, keptWorking);
    // 5. Unpinned constant entries (share-capped when dynamic entries exist; backfill remaining budget if slack remains)
    let constTokensUsed = 0;
    let constCountUsed = 0;
    for (const a of sortedConstants) {
        if (!a || !a.id || seen.has(a.id)) continue;
        if (nativeSet.has(a.id)) {
            seen.add(a.id);
            dedupedNativeCount++;
            continue;
        }
        const cost = entryTokenCost(a);
        if (constCountUsed >= constActCap || constTokensUsed + cost > constTokenCap || fullCount >= actCap || usedTokens + cost > tokenCap) {
            deferredConstants.push(a);
            continue;
        }
        seen.add(a.id);
        keptAnchors.push(a);
        fullCount++;
        usedTokens += cost;
        constCountUsed++;
        constTokensUsed += cost;
    }
    // 5b. Backfill any slack budget with deferred constants that still fit globally
    for (const a of deferredConstants) {
        tryAddFull(a, keptAnchors);
    }

    // 6. Peripheral <Lore_Index> stubs
    const sortedStubs = sortByRelevanceDesc(stubs);
    for (const s of sortedStubs) {
        if (!s || !s.id || seen.has(s.id)) continue;
        seen.add(s.id);
        if (nativeSet.has(s.id)) {
            dedupedNativeCount++;
            continue;
        }
        const stubCost = estimateTokens(formatStubLine(s));
        if (usedTokens + stubCost > tokenCap) {
            droppedIds.push(s.id);
            continue;
        }
        keptStubs.push(s);
        usedTokens += stubCost;
    }

    return {
        anchors: stableSortByOrderThenId(keptAnchors),
        working: keptWorking,
        stubs: keptStubs,
        droppedIds,
        totalTokens: usedTokens,
        dedupedNativeCount,
    };
}

function formatFullEntry(e) {
    const tag = e.readOnly ? ' (Card Lore)' : '';
    return `[${e.title}${tag}]: ${e.content}`;
}

function formatCompactEntry(e, maxChars = 180) {
    const clean = String(e.content || '').replace(/\s+/g, ' ').trim();
    const snippet = clean.length > maxChars ? clean.slice(0, maxChars).trim() + '...' : clean;
    return `[${e.title}]: ${snippet}`;
}

/**
 * Projects budgeted lore entries into two prompt zones (Static Anchors + Dynamic Working/Stubs)
 * with Full / Compact / Minimal tiers for smart context budgeting.
 */
export function projectLoreZones({
    anchors = [],
    working = [],
    stubs = [],
    anchorPlacement = 'static_tail',
    dedupedNativeCount = 0,
} = {}) {
    const moveAnchorsToDynamic = anchorPlacement === 'dynamic';

    const stableAnchors = stableSortByOrderThenId(anchors);
    const staticText = (!moveAnchorsToDynamic && stableAnchors.length)
        ? `<Lore_Anchors>\n${stableAnchors.map(formatFullEntry).join('\n')}\n</Lore_Anchors>`
        : '';

    const dynamicFullEntries = moveAnchorsToDynamic ? [...stableAnchors, ...working] : working;

    const fullParts = [];
    if (dynamicFullEntries.length) {
        fullParts.push(`<Active_Lorebook>\n${dynamicFullEntries.map(formatFullEntry).join('\n')}\n</Active_Lorebook>`);
    }
    if (stubs.length) {
        fullParts.push(`<Lore_Index>\n${stubs.map(formatStubLine).join('\n')}\n</Lore_Index>`);
    }
    const dynamicFullText = fullParts.join('\n\n');

    const compactParts = [];
    if (dynamicFullEntries.length) {
        const lines = dynamicFullEntries.slice(0, 6).map(e => formatCompactEntry(e, 180));
        compactParts.push(`<Active_Lorebook>\n${lines.join('\n')}\n</Active_Lorebook>`);
    }
    if (stubs.length) {
        const stubTitles = stubs.map(s => s.title).join(', ');
        compactParts.push(`<Lore_Index>Available: ${stubTitles}</Lore_Index>`);
    }
    const dynamicCompactText = compactParts.join('\n\n');

    const minParts = [];
    if (dynamicFullEntries.length) {
        minParts.push(`<Active_Lorebook>Active: ${dynamicFullEntries.map(e => e.title).join(', ')}</Active_Lorebook>`);
    }
    if (stubs.length) {
        minParts.push(`<Lore_Index>More: ${stubs.slice(0, 5).map(s => s.title).join(', ')}</Lore_Index>`);
    }
    const dynamicMinimalText = minParts.join('\n');

    return {
        staticText,
        dynamicFullText,
        dynamicCompactText,
        dynamicMinimalText,
        stats: {
            anchorCount: anchors.length,
            workingCount: working.length,
            stubCount: stubs.length,
            staticTokens: estimateTokens(staticText),
            dynamicTokens: estimateTokens(dynamicFullText),
            dedupedNativeCount,
        },
    };
}
