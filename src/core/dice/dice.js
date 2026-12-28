/**
 * Hybrid Anti-Hallucination Dice Engine:
 * - Deterministic seeded PRNG (mulberry32) + crypto-safe random fallback
 * - Formula parser (NdM±K), Commitment-Protocol Tool RNG (requires DC before roll)
 * - Pre-Rolled Pool ([RNG_QUEUE]) + 3-level Dice Strictness dial (off | dramatic | full)
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

export function hashSeed(seed) {
    const s = String(seed ?? 'gf');
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

export function createSeededRng(seed = 1337) {
    let state = typeof seed === 'number' ? (seed >>> 0) : hashSeed(seed);
    return {
        nextFloat() {
            state = (state + 0x6D2B79F5) | 0;
            let t = Math.imul(state ^ (state >>> 15), 1 | state);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        },
        nextInt(min, max) {
            const lo = Math.ceil(min);
            const hi = Math.floor(max);
            return lo + Math.floor(this.nextFloat() * (hi - lo + 1));
        },
        getState() {
            return state >>> 0;
        },
    };
}

export function cryptoRandomInt(min, max) {
    const lo = Math.ceil(min);
    const hi = Math.floor(max);
    const span = hi - lo + 1;
    if (span <= 1) return lo;
    if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
        const buf = new Uint32Array(1);
        const limit = Math.floor(0x100000000 / span) * span;
        let val;
        do {
            globalThis.crypto.getRandomValues(buf);
            val = buf[0];
        } while (val >= limit);
        return lo + (val % span);
    }
    return lo + Math.floor(Math.random() * span);
}

function drawInt(min, max, rng) {
    if (rng && typeof rng.nextInt === 'function') return rng.nextInt(min, max);
    if (typeof rng === 'function') return min + Math.floor(rng() * (max - min + 1));
    return cryptoRandomInt(min, max);
}

/**
 * Parses and rolls simple or compound dice formulas like "1d20+5", "1d8+1d6+3", "2d6-1+1d4", "d8", "12".
 */
export function rollFormula(formula = '1d20', rng = null) {
    const clean = String(formula || '1d20').replace(/\s+/g, '').toLowerCase();
    const flat = Number(clean);
    if (clean !== '' && Number.isFinite(flat) && !clean.includes('d')) {
        return { formula: clean, count: 0, sides: 0, rolls: [], modifier: flat, total: flat };
    }

    // Tokenize into signed terms: e.g. ["+1d8", "+1d6", "-1", "+1d4"]
    const normalized = (clean.startsWith('+') || clean.startsWith('-')) ? clean : `+${clean}`;
    const termMatches = normalized.match(/[+-][^+-]+/g);
    if (!termMatches || !termMatches.length) {
        const r = drawInt(1, 20, rng);
        return { formula: '1d20', count: 1, sides: 20, rolls: [r], modifier: 0, total: r };
    }

    let totalCount = 0;
    let firstSides = 0;
    let modifier = 0;
    let total = 0;
    const rolls = [];
    let validTermFound = false;

    for (const rawTerm of termMatches) {
        const sign = rawTerm.startsWith('-') ? -1 : 1;
        const body = rawTerm.slice(1);
        const diceMatch = body.match(/^(\d*)d(\d+)$/);
        if (diceMatch) {
            validTermFound = true;
            const count = Math.min(50, Math.max(1, diceMatch[1] ? Number(diceMatch[1]) : 1));
            const sides = Math.min(1000, Math.max(2, Number(diceMatch[2])));
            if (!firstSides) firstSides = sides;
            totalCount += count;
            for (let i = 0; i < count; i++) {
                const r = drawInt(1, sides, rng);
                rolls.push(sign < 0 ? -r : r);
                total += sign * r;
            }
            continue;
        }
        const num = Number(body);
        if (body !== '' && Number.isFinite(num)) {
            validTermFound = true;
            modifier += sign * num;
            total += sign * num;
            continue;
        }
        validTermFound = false;
        break;
    }

    if (!validTermFound) {
        const r = drawInt(1, 20, rng);
        return { formula: '1d20', count: 1, sides: 20, rolls: [r], modifier: 0, total: r };
    }

    return {
        formula: clean,
        count: totalCount,
        sides: firstSides,
        rolls,
        modifier,
        total,
    };
}

/**
 * Rolls 1d20 with optional 'normal' | 'advantage' | 'disadvantage'.
 */
export function rollD20WithAdvantage(mode = 'normal', rng = null) {
    const m = (mode === 'advantage' || mode === 'disadvantage') ? mode : 'normal';
    if (m === 'normal') {
        const r = drawInt(1, 20, rng);
        return { mode: m, rolls: [r], chosen: r, total: r };
    }
    const r1 = drawInt(1, 20, rng);
    const r2 = drawInt(1, 20, rng);
    const chosen = m === 'advantage' ? Math.max(r1, r2) : Math.min(r1, r2);
    return { mode: m, rolls: [r1, r2], chosen, total: chosen };
}

/**
 * Commitment-Protocol Tool RNG: requires `dc` to be committed before rolling.
 * Supports `compare`: 'gte' | 'lte' | 'auto' (pure 1d100 defaults to 'lte' roll-under).
 */
export function resolveCommittedRoll({
    who = 'PC',
    forAction = 'Check',
    formula = '1d20',
    modifier = 0,
    dc,
    compare = 'auto',
    rng = null,
}) {
    const targetDc = Number(dc);
    if (!Number.isFinite(targetDc)) {
        return { ok: false, error: 'Commitment protocol violation: numeric DC must be committed before rolling.' };
    }
    const res = rollFormula(formula, rng);
    const extraMod = Number(modifier) || 0;
    const total = res.total + extraMod;
    const natural = res.rolls.length === 1 ? res.rolls[0] : null;
    const isPureD100 = res.count === 1 && res.sides === 100 && res.modifier === 0;
    const effectiveCompare = (compare === 'lte' || compare === 'gte')
        ? compare
        : (isPureD100 ? 'lte' : 'gte');

    const margin = effectiveCompare === 'lte' ? (targetDc - total) : (total - targetDc);

    let verdict;
    if (effectiveCompare === 'lte') {
        if (res.sides === 100 && natural === 1) verdict = 'crit_success';
        else if (res.sides === 100 && natural === 100) verdict = 'crit_fail';
        else if (total <= targetDc) verdict = 'success';
        else verdict = 'fail';
    } else {
        if (res.sides === 20 && natural === 20) verdict = 'crit_success';
        else if (res.sides === 20 && natural === 1) verdict = 'crit_fail';
        else if (total >= targetDc) verdict = 'success';
        else verdict = 'fail';
    }

    const modSum = res.modifier + extraMod;
    const modStr = modSum === 0 ? '' : (modSum > 0 ? `+${modSum}` : `${modSum}`);
    const verdictLabel = verdict === 'crit_success' ? 'CRITICAL SUCCESS'
        : verdict === 'crit_fail' ? 'CRITICAL FAILURE'
        : verdict === 'success' ? 'SUCCESS' : 'FAILURE';

    const cmpSymbol = effectiveCompare === 'lte' ? '<=' : 'vs DC';
    const formatted = `🎲 ${who} (${forAction}): ${res.count}d${res.sides}${modStr} → [${res.rolls.join(', ')}]${modStr} = ${total} ${cmpSymbol} ${targetDc} → ${verdictLabel}`;

    return {
        ok: true,
        who,
        forAction,
        formula: res.formula,
        rolls: res.rolls,
        natural,
        modifier: modSum,
        total,
        dc: targetDc,
        compare: effectiveCompare,
        margin,
        verdict,
        formatted,
    };
}

export function generateRngQueue(rng = null, { includeD100 = false, count = 6 } = {}) {
    const gen = (sides, n) => Array.from({ length: n }, () => drawInt(1, sides, rng)).join(', ');
    const lines = [
        '[RNG_QUEUE]',
        `d20: ${gen(20, count)}`,
        `d12: ${gen(12, 4)}`,
        `d10: ${gen(10, 4)}`,
        `d8: ${gen(8, 4)}`,
        `d6: ${gen(6, 6)}`,
        `d4: ${gen(4, 4)}`,
    ];
    if (includeD100) lines.push(`d100: ${gen(100, 4)}`);
    lines.push('[/RNG_QUEUE]');
    return lines.join('\n');
}

/**
 * Builds Static & Dynamic Zone directives for the 3-level Dice Strictness dial.
 */
export function buildDiceDirectives({ strictness = 'off', branchStrictness = null, useQueue = false, queueText = '', boardActive = false, decisionsBranchMode = 'off', branchRubric = '', skillChecks = false } = {}) {
    const effBranchStrict = decisionsBranchMode !== 'off' ? (branchStrictness || (strictness !== 'off' ? strictness : 'dramatic')) : 'off';
    if (strictness === 'off' && effBranchStrict === 'off') return { staticText: '', dynamicText: '' };

    if (boardActive) {
        return {
            staticText: '',
            dynamicText: '<Dice_Override>An authoritative Combat Board is active. Do NOT roll dice or adjudicate combat math in prose.</Dice_Override>',
        };
    }

    const useBranchScope = decisionsBranchMode === 'decisions_only' || (strictness === 'off' && effBranchStrict !== 'off');
    const scopeLine = useBranchScope
        ? (effBranchStrict === 'dramatic'
            ? 'Only call ResolveNarrativeBranch on genuinely uncertain, high-stakes dramatic moments. Routine actions resolve narratively without a tool call. Never soften a chosen setback into roundabout success.'
            : 'Enforce full resolution: any contested, risky, or uncertain action must be resolved via ResolveNarrativeBranch. Never invent or fudge outcomes, and never soften a chosen setback into roundabout success.')
        : (strictness === 'dramatic'
            ? 'Only call for rolls on genuinely uncertain, high-stakes dramatic moments. Routine actions succeed narratively without rolls. Never soften a failed check into roundabout success.'
            : 'Enforce full tabletop resolution: any contested, risky, or uncertain action must be resolved by an authentic roll. Never invent or fudge roll results, and never soften a failed check into roundabout success.');

    let mechLine;
    if (useQueue && decisionsBranchMode === 'decisions_only') {
        mechLine = 'Call the ResolveNarrativeBranch tool (providing who, forAction, situational context, and candidate outcome branches) and honor the chosen branch strictly. Consume numbers from [RNG_QUEUE] below only when narration combat explicitly requires numeric rolls.';
    } else if (useQueue && decisionsBranchMode === 'hybrid') {
        mechLine = 'For quantitative/numeric checks and narration combat numbers, consume pre-rolled values strictly in order from [RNG_QUEUE] below; for multi-path narrative dilemmas, call ResolveNarrativeBranch with candidate outcome paths. Honor the returned verdict strictly.';
    } else if (useQueue) {
        mechLine = 'Consume pre-rolled numbers strictly in order from [RNG_QUEUE] below; never invent numbers.';
    } else if (decisionsBranchMode === 'decisions_only') {
        mechLine = 'Call the ResolveNarrativeBranch tool (providing who, forAction, situational context, and 2-5 candidate outcome branches) and honor the chosen branch strictly.';
    } else if (decisionsBranchMode === 'hybrid') {
        mechLine = 'For quantitative/numeric checks, call RollTheDice (committing who, forAction, and DC BEFORE rolling); for multi-path narrative dilemmas, call ResolveNarrativeBranch with 2-5 candidate outcome paths. Honor the returned verdict strictly.';
    } else {
        mechLine = 'Call the RollTheDice tool (committing who, forAction, and DC BEFORE rolling) and honor the returned verdict strictly.';
    }

    const staticLines = [scopeLine, mechLine];
    if (skillChecks) {
        staticLines.push(useQueue && decisionsBranchMode === 'off'
            ? 'For anyone on the RPG Sheet, add the exact total shown there; never invent a bonus.'
            : 'For anyone on the RPG Sheet, name the "skill" that fits in the tool call and leave the bonus out: the game adds it from the sheet.');
        staticLines.push('When the player\'s message ends with a skill in [brackets], they chose a skill check: resolve it with that skill.');
    }
    if (decisionsBranchMode !== 'off' && branchRubric) {
        staticLines.push(branchRubric);
    }

    return {
        staticText: `<Dice_Rules>\n${staticLines.join('\n')}\n</Dice_Rules>`,
        dynamicText: useQueue && queueText ? queueText : '',
    };
}
