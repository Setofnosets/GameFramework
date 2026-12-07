/**
 * Smart Context Budgeter & Token Estimator.
 * Progressively compacts or omits lower-priority Dynamic Zone sections to stay under maxTokens.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

export function estimateTokens(text, customTokenizer = null) {
    const s = String(text || '');
    if (!s) return 0;
    if (typeof customTokenizer === 'function') {
        try {
            const n = customTokenizer(s);
            if (Number.isFinite(n) && n >= 0) return n;
        } catch { /* fallback to heuristic */ }
    }
    // Calibrated ~3.8 chars per token for English/XML/JSON prose
    return Math.ceil(s.length / 3.8);
}

/**
 * @param {Array<{
 *   id: string,
 *   label: string,
 *   priority: number, // higher = kept longer (10 = critical, 1 = first to compact/omit)
 *   fullText: string,
 *   compactText?: string,
 *   minimalText?: string,
 *   required?: boolean,
 * }>} sections
 * @param {number} maxTokens
 * @param {(text: string) => number} [tokenizer]
 */
export function applyContextBudget(sections, maxTokens = 1600, tokenizer = null) {
    const budget = Math.max(100, Number(maxTokens) || 1600);
    const items = (sections || [])
        .filter(s => s && String(s.fullText || '').trim())
        .map(s => ({
            ...s,
            activeTier: 'full',
            activeText: String(s.fullText),
            tokens: estimateTokens(s.fullText, tokenizer),
            reason: 'Included (full)',
        }));

    const total = () => items.reduce((sum, x) => sum + x.tokens, 0);

    // Sort indices by ascending priority (lowest priority compacted first)
    const byLowPriority = items
        .map((item, idx) => ({ idx, priority: item.priority ?? 5 }))
        .sort((a, b) => a.priority - b.priority);

    // Pass 1: degrade full -> compact
    if (total() > budget) {
        for (const { idx } of byLowPriority) {
            if (total() <= budget) break;
            const item = items[idx];
            if (item.compactText && item.activeTier === 'full') {
                const t = estimateTokens(item.compactText, tokenizer);
                if (t < item.tokens) {
                    item.activeTier = 'compact';
                    item.activeText = item.compactText;
                    item.tokens = t;
                    item.reason = 'Compacted to fit token budget';
                }
            }
        }
    }

    // Pass 2: degrade compact/full -> minimal
    if (total() > budget) {
        for (const { idx } of byLowPriority) {
            if (total() <= budget) break;
            const item = items[idx];
            if (item.minimalText && item.activeTier !== 'minimal') {
                const t = estimateTokens(item.minimalText, tokenizer);
                if (t < item.tokens) {
                    item.activeTier = 'minimal';
                    item.activeText = item.minimalText;
                    item.tokens = t;
                    item.reason = 'Minimized to fit token budget';
                }
            }
        }
    }

    // Pass 3: omit non-required lowest priority sections
    if (total() > budget) {
        for (const { idx } of byLowPriority) {
            if (total() <= budget) break;
            const item = items[idx];
            if (!item.required && item.activeTier !== 'omitted') {
                item.activeTier = 'omitted';
                item.activeText = '';
                item.tokens = 0;
                item.reason = 'Omitted (exceeded token budget)';
            }
        }
    }

    const included = items.filter(x => x.activeTier !== 'omitted');
    const compacted = items.filter(x => x.activeTier === 'compact' || x.activeTier === 'minimal');
    const omitted = items.filter(x => x.activeTier === 'omitted');

    return {
        items,
        included,
        compacted,
        omitted,
        totalTokens: total(),
        budget,
    };
}
