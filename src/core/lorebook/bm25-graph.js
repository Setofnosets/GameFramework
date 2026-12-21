/**
 * Proposal A: State-Grounded Field-Weighted BM25 + Static 1-Hop Cross-Reference Graph.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

const STOP_WORDS = new Set([
    'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her', 'was',
    'one', 'our', 'out', 'day', 'get', 'has', 'him', 'his', 'how', 'its', 'may', 'new',
    'now', 'old', 'see', 'two', 'way', 'who', 'did', 'she', 'use', 'any', 'got', 'let',
    'put', 'say', 'too', 'that', 'this', 'with', 'from', 'have', 'were', 'been', 'they',
    'their', 'there', 'what', 'when', 'where', 'which', 'while', 'will', 'would', 'could',
    'should', 'about', 'above', 'after', 'again', 'into', 'just', 'like', 'more', 'most',
    'must', 'only', 'other', 'over', 'said', 'same', 'some', 'such', 'than', 'then',
    'them', 'these', 'those', 'through', 'under', 'very', 'your', 'also', 'back', 'even',
    'here', 'make', 'much', 'own', 'still', 'take', 'well', 'does', 'done', 'down', 'each',
    'few', 'first', 'going', 'good', 'great', 'know', 'last', 'long', 'look', 'made',
    'many', 'might', 'need', 'next', 'off', 'once', 'part', 'shall', 'since', 'something',
    'around', 'before', 'being', 'below', 'between', 'both', 'during', 'either', 'every',
    'never', 'often', 'quite', 'rather', 'seem', 'seems', 'seemed', 'without', 'within',
    'against', 'already', 'always', 'among', 'another', 'around', 'because', 'become',
    'char', 'user', 'entry', 'lore', 'note', 'notes', 'page', 'info', 'general',
    'an', 'as', 'at', 'be', 'by', 'do', 'go', 'he', 'if', 'in', 'is', 'it', 'me',
    'my', 'no', 'of', 'on', 'or', 'so', 'to', 'up', 'us', 'we',
]);

const FIELD_WEIGHTS = Object.freeze({
    title: 3.0,
    keys: 2.5,
    secondaryKeys: 1.5,
    content: 1.0,
});

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const REGEX_KEY_RE = /^\/(.+)\/([gimsuy]*)$/;

/**
 * Lightweight deterministic English suffix stemmer.
 */
function stemToken(word) {
    let w = word;
    if (w.length <= 3) return w;

    if (w.endsWith('ies') && w.length > 4) {
        return w.slice(0, -3) + 'y';
    }
    if (w.endsWith('ves') && w.length > 4) {
        return w.slice(0, -3) + 'f';
    }
    if (w.endsWith('sses')) {
        return w.slice(0, -2);
    }
    if ((w.endsWith('ches') || w.endsWith('shes') || w.endsWith('xes') || w.endsWith('zes')) && w.length > 4) {
        return w.slice(0, -2);
    }
    if (w.endsWith('ation') && w.length > 7) {
        w = w.slice(0, -5);
    } else if (w.endsWith('tion') && w.length > 6) {
        w = w.slice(0, -3);
    } else if (w.endsWith('ment') && w.length > 6) {
        w = w.slice(0, -4);
    } else if (w.endsWith('ness') && w.length > 6) {
        w = w.slice(0, -4);
    } else if (w.endsWith('ing') && w.length > 5) {
        w = w.slice(0, -3);
        if (w.length >= 3 && w[w.length - 1] === w[w.length - 2] && !'lsz'.includes(w[w.length - 1])) {
            w = w.slice(0, -1);
        }
    } else if (w.endsWith('ed') && w.length > 4) {
        w = w.slice(0, -2);
        if (w.length >= 3 && w[w.length - 1] === w[w.length - 2] && !'lsz'.includes(w[w.length - 1])) {
            w = w.slice(0, -1);
        }
    } else if (w.endsWith('ly') && w.length > 4) {
        w = w.slice(0, -2);
    } else if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is') && w.length > 3) {
        w = w.slice(0, -1);
    }

    return w;
}

/**
 * Extracts raw lowercase word tokens (preserving order, removing possessives).
 */
function rawWordTokens(text) {
    const s = String(text ?? '').toLowerCase();
    if (!s) return [];
    const matches = s.match(/[a-z0-9]+(?:'s)?/g);
    if (!matches) return [];
    const out = [];
    for (let i = 0; i < matches.length; i++) {
        const w = matches[i].endsWith("'s") ? matches[i].slice(0, -2) : matches[i];
        if (w.length >= 2) out.push(w);
    }
    return out;
}

/**
 * Tokenizes, filters stop-words, and applies lightweight suffix stemming.
 */
export function tokenizeLoreText(text = '') {
    const words = rawWordTokens(text);
    const out = [];
    for (let i = 0; i < words.length; i++) {
        const w = words[i];
        if (STOP_WORDS.has(w)) continue;
        const stem = stemToken(w);
        if (stem.length >= 2 && !STOP_WORDS.has(stem)) {
            out.push(stem);
        }
    }
    return out;
}

function tokenizeKeyArray(keys = []) {
    if (!Array.isArray(keys) || !keys.length) return [];
    const cleaned = [];
    for (const k of keys) {
        const s = String(k ?? '').trim();
        if (!s || REGEX_KEY_RE.test(s)) continue;
        cleaned.push(s);
    }
    return tokenizeLoreText(cleaned.join(' '));
}

function countTermFreqs(tokens) {
    const map = new Map();
    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        map.set(t, (map.get(t) || 0) + 1);
    }
    return map;
}

/**
 * Builds an in-memory field-weighted BM25 inverted index and a static 1-hop cross-reference graph.
 */
export function buildLoreSearchIndex(entries = []) {
    const list = Array.isArray(entries) ? entries : [];
    const N = list.length;
    const entriesById = new Map();
    const docLengths = new Float64Array(N);
    const dfMap = new Map();
    const postings = new Map();
    const contentRawTokens = new Array(N);
    let totalDocLen = 0;

    for (let docIdx = 0; docIdx < N; docIdx++) {
        const entry = list[docIdx];
        entriesById.set(entry.id, entry);

        const titleTokens = tokenizeLoreText(entry.title);
        const keyTokens = tokenizeKeyArray(entry.keys);
        const secKeyTokens = tokenizeKeyArray(entry.secondaryKeys);
        const rawContent = rawWordTokens(entry.content);
        contentRawTokens[docIdx] = rawContent;

        const contentTokens = [];
        for (let i = 0; i < rawContent.length; i++) {
            const w = rawContent[i];
            if (STOP_WORDS.has(w)) continue;
            const st = stemToken(w);
            if (st.length >= 2 && !STOP_WORDS.has(st)) contentTokens.push(st);
        }

        const dl = FIELD_WEIGHTS.title * titleTokens.length
            + FIELD_WEIGHTS.keys * keyTokens.length
            + FIELD_WEIGHTS.secondaryKeys * secKeyTokens.length
            + FIELD_WEIGHTS.content * contentTokens.length;
        docLengths[docIdx] = dl;
        totalDocLen += dl;

        const weightedTf = new Map();
        const addWeighted = (tokens, weight) => {
            for (let i = 0; i < tokens.length; i++) {
                const t = tokens[i];
                weightedTf.set(t, (weightedTf.get(t) || 0) + weight);
            }
        };
        addWeighted(titleTokens, FIELD_WEIGHTS.title);
        addWeighted(keyTokens, FIELD_WEIGHTS.keys);
        addWeighted(secKeyTokens, FIELD_WEIGHTS.secondaryKeys);
        addWeighted(contentTokens, FIELD_WEIGHTS.content);

        for (const [term, wTf] of weightedTf) {
            dfMap.set(term, (dfMap.get(term) || 0) + 1);
            let plist = postings.get(term);
            if (!plist) {
                plist = [];
                postings.set(term, plist);
            }
            plist.push({ docIdx, wTf });
        }
    }

    const avgDocLen = N > 0 ? Math.max(1, totalDocLen / N) : 1;
    const idf = new Map();
    for (const [term, df] of dfMap) {
        // Lucene BM25 IDF — always strictly positive
        idf.set(term, Math.log(1 + (N - df + 0.5) / (df + 0.5)));
    }

    // --- Static 1-hop cross-reference adjacency graph ---
    // Filter out overly generic keys/terms appearing in > 15% of corpus (min 2 so tiny test sets work).
    const maxGenericDf = Math.max(2, Math.floor(N * 0.15));
    const singleTermTargets = new Map(); // rawToken -> Set<targetIdx>
    const phraseTargets = new Map();     // firstRawToken -> Array<{ targetIdx, tokens }>

    const registerRefPhrase = (phraseText, targetIdx) => {
        const s = String(phraseText ?? '').trim();
        if (!s || REGEX_KEY_RE.test(s)) return;
        const words = rawWordTokens(s);
        if (!words.length) return;

        if (words.length === 1) {
            const w = words[0];
            if (w.length < 3 || STOP_WORDS.has(w)) return;
            const st = stemToken(w);
            if ((dfMap.get(st) || 0) > maxGenericDf) return;
            let set = singleTermTargets.get(st);
            if (!set) {
                set = new Set();
                singleTermTargets.set(st, set);
            }
            set.add(targetIdx);
        } else {
            // Skip phrases made entirely of stop words
            const meaningful = words.filter(w => !STOP_WORDS.has(w) && w.length >= 3);
            if (!meaningful.length) return;
            // If every meaningful token is overly generic and phrase is only 2 tokens, still allow
            // exact multi-word phrase match unless first meaningful token is extremely common (> 40%).
            const anchor = words[0];
            let bucket = phraseTargets.get(anchor);
            if (!bucket) {
                bucket = [];
                phraseTargets.set(anchor, bucket);
            }
            // Avoid registering exact duplicate phrase for the same target
            const joined = words.join(' ');
            if (!bucket.some(item => item.targetIdx === targetIdx && item.key === joined)) {
                bucket.push({ targetIdx, tokens: words, key: joined });
            }
        }
    };

    for (let targetIdx = 0; targetIdx < N; targetIdx++) {
        const entry = list[targetIdx];
        if (entry.excludeRecursion) continue;
        // Strip bracket/category prefix like "NPC: " or "Faction: " when registering title phrase
        const cleanTitle = String(entry.title || '').replace(/^[A-Za-z][A-Za-z\s]{1,18}:\s+/, '').trim();
        if (cleanTitle) registerRefPhrase(cleanTitle, targetIdx);
        if (Array.isArray(entry.keys)) {
            for (const k of entry.keys) registerRefPhrase(k, targetIdx);
        }
    }

    const graph = new Map();
    for (let srcIdx = 0; srcIdx < N; srcIdx++) {
        const srcEntry = list[srcIdx];
        if (srcEntry.preventRecursion) continue;
        const words = contentRawTokens[srcIdx];
        if (!words || !words.length) continue;

        const neighbors = new Set();
        for (let i = 0; i < words.length; i++) {
            const w = words[i];
            if (!STOP_WORDS.has(w) && w.length >= 3) {
                const st = stemToken(w);
                const targets = singleTermTargets.get(st);
                if (targets) {
                    for (const tIdx of targets) {
                        if (tIdx !== srcIdx) neighbors.add(list[tIdx].id);
                    }
                }
            }

            const pBucket = phraseTargets.get(w);
            if (pBucket) {
                for (let b = 0; b < pBucket.length; b++) {
                    const cand = pBucket[b];
                    if (cand.targetIdx === srcIdx) continue;
                    const pTokens = cand.tokens;
                    if (i + pTokens.length > words.length) continue;
                    let matched = true;
                    for (let j = 1; j < pTokens.length; j++) {
                        if (words[i + j] !== pTokens[j]) {
                            matched = false;
                            break;
                        }
                    }
                    if (matched) neighbors.add(list[cand.targetIdx].id);
                }
            }
        }

        if (neighbors.size > 0) {
            graph.set(srcEntry.id, [...neighbors]);
        }
    }

    return {
        entries: list,
        entriesById,
        docCount: N,
        docLengths,
        avgDocLen,
        dfMap,
        idf,
        postings,
        graph,
        maxGenericDf,
    };
}

/**
 * Adds tokens from a text array into a query term-weight map.
 */
function registerQueryTerms(termMap, texts, weight, category) {
    const list = Array.isArray(texts) ? texts : (texts ? [texts] : []);
    const localCounts = countTermFreqs(tokenizeLoreText(list.join(' ')));
    for (const [term, count] of localCounts) {
        const sublinear = Math.min(1.5, 1 + 0.15 * (count - 1));
        const effWeight = weight * sublinear;
        const prev = termMap.get(term);
        if (!prev) {
            termMap.set(term, {
                weight: effWeight,
                category,
                baseContrib: category === 'base' ? effWeight : Math.min(effWeight, 0.9),
                boostContrib: category === 'base' ? 0 : Math.max(0, effWeight - 0.9),
            });
        } else if (effWeight > prev.weight) {
            prev.weight = effWeight;
            if (category !== 'base') {
                prev.category = category;
                prev.baseContrib = Math.max(prev.baseContrib, Math.min(effWeight, 0.9));
                prev.boostContrib = Math.max(prev.boostContrib, effWeight - prev.baseContrib);
            }
        }
    }
}

/**
 * Queries the BM25 + 1-hop cross-reference index using weighted state channels,
 * optional expanded terms (Proposal E), keyword hits, and native-WI graph seeds.
 */
export function queryLoreIndex(index, {
    channels = {},
    extraTerms = [],
    keywordHits = [],
    nativeActiveIds = [],
    topK = 24,
    useGraph = true,
    graphDamping = 0.35,
} = {}) {
    if (!index || !index.docCount) return [];

    const N = index.docCount;
    const ch = (channels && typeof channels === 'object') ? channels : {};
    const termMap = new Map();

    // Order from lowest to highest priority so stronger channels elevate weight
    registerQueryTerms(termMap, ch.base, 0.55, 'base');
    registerQueryTerms(termMap, ch.medium, 1.25, 'medium');
    registerQueryTerms(termMap, extraTerms, 1.85, 'extra');
    registerQueryTerms(termMap, ch.high, 2.0, 'high');

    const bm25Scores = new Float64Array(N);
    const stateBoosts = new Float64Array(N);
    const keywordBoosts = new Float64Array(N);
    const graphBoosts = new Float64Array(N);
    const matchedTerms = Array.from({ length: N }, () => []);

    const { avgDocLen, docLengths, idf, postings, entries, entriesById, graph } = index;

    for (const [term, info] of termMap) {
        const plist = postings.get(term);
        if (!plist) continue;
        const termIdf = idf.get(term) || 0;
        if (termIdf <= 0) continue;

        for (let i = 0; i < plist.length; i++) {
            const { docIdx, wTf } = plist[i];
            const dl = docLengths[docIdx];
            const denom = wTf + BM25_K1 * (1 - BM25_B + BM25_B * (dl / avgDocLen));
            const rawBm25 = termIdf * ((wTf * (BM25_K1 + 1)) / denom);

            bm25Scores[docIdx] += rawBm25 * info.baseContrib;
            if (info.boostContrib > 0) {
                stateBoosts[docIdx] += rawBm25 * info.boostContrib;
            }
            matchedTerms[docIdx].push(term);
        }
    }

    // Apply direct ST keyword-match boost
    const normFloor = Math.min(4.0, Math.max(1.5, Math.log(1 + N) * 0.7));
    const kwBoostValue = Math.max(2.0, normFloor * 0.75);
    const kwSet = new Set(Array.isArray(keywordHits) ? keywordHits : []);
    const idToIdx = new Map();
    for (let i = 0; i < N; i++) {
        idToIdx.set(entries[i].id, i);
        if (kwSet.has(entries[i].id)) {
            keywordBoosts[i] = kwBoostValue;
        }
    }

    // Build pre-graph scores for seed selection
    const preScores = new Float64Array(N);
    const seedCandidates = [];
    for (let i = 0; i < N; i++) {
        const s = keywordBoosts[i] + bm25Scores[i] + stateBoosts[i];
        preScores[i] = s;
        if (s > 0) seedCandidates.push({ docIdx: i, score: s });
    }
    seedCandidates.sort((a, b) => b.score - a.score);

    // 1-hop cross-reference graph propagation (also seeded by nativeActiveIds!)
    if (useGraph && graphDamping > 0 && graph && graph.size > 0) {
        const seedWeights = new Map();
        const maxSeedScore = seedCandidates[0]?.score || 0;
        const topSeeds = seedCandidates.slice(0, 8);
        for (const s of topSeeds) {
            seedWeights.set(entries[s.docIdx].id, s.score);
        }
        // Always include keyword hits as graph seeds
        for (const id of kwSet) {
            const idx = idToIdx.get(id);
            if (idx !== undefined) {
                seedWeights.set(id, Math.max(seedWeights.get(id) || 0, preScores[idx], kwBoostValue));
            }
        }
        // Include native ST-activated entries as graph seeds
        const nativeSeedStrength = Math.max(maxSeedScore * 0.85, normFloor);
        for (const id of (Array.isArray(nativeActiveIds) ? nativeActiveIds : [])) {
            if (!entriesById.has(id)) continue;
            seedWeights.set(id, Math.max(seedWeights.get(id) || 0, nativeSeedStrength));
        }

        const capPerNode = Math.max(maxSeedScore, nativeSeedStrength) * Math.min(1.0, graphDamping * 2);
        for (const [seedId, seedScore] of seedWeights) {
            const neighbors = graph.get(seedId);
            if (!neighbors) continue;
            const delta = seedScore * graphDamping;
            for (let j = 0; j < neighbors.length; j++) {
                const nIdx = idToIdx.get(neighbors[j]);
                if (nIdx === undefined) continue;
                graphBoosts[nIdx] = Math.min(capPerNode, graphBoosts[nIdx] + delta);
            }
        }
    }

    // Collect final scored entries
    const scored = [];
    let maxScore = 0;
    for (let i = 0; i < N; i++) {
        const total = keywordBoosts[i] + bm25Scores[i] + stateBoosts[i] + graphBoosts[i];
        if (total <= 0) continue;
        if (total > maxScore) maxScore = total;
        scored.push({
            entry: entries[i],
            score: total,
            normalizedScore: 0,
            breakdown: {
                keyword: keywordBoosts[i],
                bm25: bm25Scores[i],
                stateBoost: stateBoosts[i],
                graphBoost: graphBoosts[i],
                matchedTerms: matchedTerms[i],
            },
        });
    }

    const denom = Math.max(maxScore, normFloor);
    for (let i = 0; i < scored.length; i++) {
        scored[i].normalizedScore = Math.min(1, Math.max(0, scored[i].score / denom));
    }

    scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const orderDiff = (b.entry.order ?? 100) - (a.entry.order ?? 100);
        if (orderDiff !== 0) return orderDiff;
        return a.entry.id.localeCompare(b.entry.id);
    });

    if (topK > 0 && scored.length > topK) {
        return scored.slice(0, topK);
    }
    return scored;
}

/**
 * Returns true when the top candidate scores are tightly clustered (Proposal E Pass-2 rerank trigger).
 */
export function isScoreDistributionAmbiguous(results = [], { topN = 8, spreadThreshold = 0.25 } = {}) {
    if (!Array.isArray(results) || results.length < 2) return false;
    const positive = results.filter(r => (r?.normalizedScore ?? 0) > 0);
    if (positive.length < 2) return false;

    const slice = positive.slice(0, Math.max(2, Number(topN) || 8));
    const topScore = slice[0].normalizedScore;
    if (topScore < 0.1) return false;

    const tailScore = slice[slice.length - 1].normalizedScore;
    return (topScore - tailScore) <= spreadThreshold;
}
