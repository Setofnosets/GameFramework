/**
 * Non-Destructive Lorebook Agent Protocol:
 * - Preserves 100% backwards-compatible legacy exports.
 * - Re-exports the v2 core engine (Proposals A, B, C) from src/core/lorebook/.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { parseClerkResponse } from './clerk-protocol.js';

export {
    DEFAULT_LOREBOOK_CONFIG,
    SELECTIVE_LOGIC,
    hashEntryContent,
    indexLoreEntriesV2,
    mergeLorebookConfig,
    findMatchingKeys,
    matchEntryKeywords,
    extractStateQueryChannels,
} from '../core/lorebook/schema.js';

export {
    tokenizeLoreText,
    buildLoreSearchIndex,
    queryLoreIndex,
    isScoreDistributionAmbiguous,
} from '../core/lorebook/bm25-graph.js';

export {
    computeLoreSceneSignature,
    updateWorkingMemory,
    budgetLoreEntries,
    projectLoreZones,
} from '../core/lorebook/working-memory.js';

export {
    summarizeEntryCard,
    buildLoreTaxonomy,
    buildTaxonomySummaryMessages,
    parseTaxonomySummaryResponse,
    buildFolderRoutingQuestions,
    applyFolderRoutingAnswers,
    scoreFoldersLocally,
    collectFolderCandidates,
} from '../core/lorebook/taxonomy.js';

export function indexLoreEntries(rawEntries = [], bookName = 'External', readOnly = true) {
    const list = Array.isArray(rawEntries) ? rawEntries : Object.values(rawEntries || {});
    return list
        .filter(e => e && !e.disable && (e.content || e.comment))
        .map((e, idx) => ({
            id: `${bookName}::${e.uid ?? idx}`,
            uid: e.uid ?? idx,
            bookName,
            readOnly: Boolean(readOnly),
            title: String(e.comment || (Array.isArray(e.key) ? e.key[0] : '') || `Entry ${idx}`),
            keys: Array.isArray(e.key) ? e.key.map(String).filter(Boolean) : [],
            content: String(e.content || '').trim(),
        }));
}

export function scanKeywordMatches(entries = [], recentText = '') {
    const hay = String(recentText || '').toLowerCase();
    if (!hay) return [];
    const matched = [];
    for (const e of entries) {
        const hit = (e.keys || []).some(k => {
            const needle = k.toLowerCase().trim();
            return needle.length >= 2 && hay.includes(needle);
        });
        if (hit) matched.push(e.id);
    }
    return matched;
}

/**
 * Enforces activation budget in priority order: pinned > agent > keyword.
 */
export function selectActiveLoreEntries({
    allEntries = [],
    pinnedIds = [],
    agentIds = [],
    keywordIds = [],
    maxActivations = 12,
} = {}) {
    const byId = new Map(allEntries.map(e => [e.id, e]));
    const budget = Math.max(1, Number(maxActivations) || 12);
    const chosen = [];
    const seen = new Set();

    const addFrom = (ids, source) => {
        for (const id of ids || []) {
            if (chosen.length >= budget) break;
            if (seen.has(id) || !byId.has(id)) continue;
            seen.add(id);
            chosen.push({ ...byId.get(id), activationSource: source });
        }
    };

    addFrom(pinnedIds, 'pinned');
    addFrom(agentIds, 'agent');
    addFrom(keywordIds, 'keyword');
    return chosen;
}

export function buildLorebookAgentMessages({ allEntries = [], recentText = '', activeIds = [], maxActivations = 12 }) {
    const indexLines = allEntries.slice(0, 80).map(
        e => `- [${e.id}] (${e.readOnly ? 'EXTERNAL-RO' : 'CAMPAIGN'}) ${e.title} | keys: ${e.keys.slice(0, 5).join(', ')}`
    );
    const sys = [
        'You are the GameFramework Non-Destructive Lorebook Agent.',
        `Select up to ${maxActivations} relevant entry IDs to activate for the next turn, and optionally record new dynamic chronicle notes.`,
        'CRITICAL: Never request overwriting EXTERNAL-RO entries; any new developments about them go into "chronicleNotes" (written to the separate overlay chronicle book).',
        'Output ONLY valid JSON: { "activate": ["id1"], "deactivate": ["id2"], "chronicleNotes": [{ "title": "Topic", "keys": ["kw"], "content": "concise factual update" }] }',
    ].join('\n');

    const user = [
        'INDEXED LOREBOOK ENTRIES:',
        indexLines.join('\n') || '(none)',
        '',
        `CURRENTLY ACTIVE: ${activeIds.join(', ') || '(none)'}`,
        '',
        'RECENT STORY CONTEXT:',
        String(recentText || '').slice(0, 2500),
    ].join('\n');

    return [
        { role: 'system', content: sys },
        { role: 'user', content: user },
    ];
}

export function parseLorebookCommit(raw) {
    const parsed = parseClerkResponse(raw);
    if (!parsed.ok) return { ok: false, error: parsed.parseError };
    const u = parsed.updates;
    return {
        ok: true,
        activate: Array.isArray(u.activate) ? u.activate.map(String) : [],
        deactivate: Array.isArray(u.deactivate) ? u.deactivate.map(String) : [],
        chronicleNotes: Array.isArray(u.chronicleNotes) ? u.chronicleNotes.filter(n => n && n.title && n.content) : [],
    };
}

export function projectLoreForPrompt(activeEntries = []) {
    if (!activeEntries.length) return null;
    const full = activeEntries.map(e => `[${e.title}${e.readOnly ? ' (Card Lore)' : ''}]: ${e.content}`).join('\n');
    const compact = activeEntries.slice(0, 5).map(e => `[${e.title}]: ${e.content.slice(0, 180)}`).join('\n');
    return {
        fullText: `<Active_Lorebook>\n${full}\n</Active_Lorebook>`,
        compactText: `<Active_Lorebook>\n${compact}\n</Active_Lorebook>`,
    };
}
