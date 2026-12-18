/**
 * Scanner for inline *(Class ...)* / _(Class ...)_ narrator annotations AND hidden HTML comment
 * hook tags <!-- Ambition hook ... --> / <!-- Lineage hook ... -->.
 * Supports optional [CharName] target prefixes, [step-id] tags, Class reclaimed,
 * and all 19 Race / Evolution / Transformation / Lineage events.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { CLASS_MASTERY_TICK_AMOUNTS } from './constants.js';

function clean(s) {
    return String(s || '').trim().replace(/^[—–\-:.\s]+|[.\s]+$/g, '').trim();
}

function parseTickAmount(raw) {
    const s = String(raw || '').toLowerCase().trim();
    if (s === 'minor') return CLASS_MASTERY_TICK_AMOUNTS.minor;
    if (s === 'moderate') return CLASS_MASTERY_TICK_AMOUNTS.moderate;
    if (s === 'major') return CLASS_MASTERY_TICK_AMOUNTS.major;
    const n = Number(s.replace(/^\+/, ''));
    return Number.isFinite(n) && n > 0 ? Math.min(50, Math.round(n)) : CLASS_MASTERY_TICK_AMOUNTS.minor;
}

function parseHookBody(body, { isLineage = false } = {}) {
    const prefix = isLineage ? 'Lineage' : 'Ambition';
    const closeRe = new RegExp(`^${prefix}\\s+hook\\s+(?:closed|resolved|retired|expired|dismissed|dropped)(?:\\s*\\[([^\\]]+)\\])?\\s*:\\s*(.+)$`, 'i');
    const plantRe = new RegExp(`^${prefix}\\s+hook(?:\\s*\\[([^\\]]+)\\])?\\s*:\\s*(.+)$`, 'i');

    let hit = body.match(closeRe);
    if (hit) {
        const targetCharacter = clean(hit[1]);
        const rest = hit[2].trim();
        let className = '';
        let stepId = '';
        let summary = rest;
        const m = rest.match(/^(?:([^[\]—–\-]+?)\s*)?\[([^\]]+)\]\s*(?:[—–\-]\s*)?(.*)$/);
        if (m) {
            className = clean(m[1]);
            stepId = clean(m[2]);
            summary = clean(m[3]);
        } else {
            const parts = rest.split(/\s*[—–\-]\s*/);
            if (parts.length >= 2) {
                className = clean(parts[0]);
                summary = clean(parts.slice(1).join(' — '));
            }
        }
        return {
            type: isLineage ? 'lineage_hook_closed' : 'ambition_hook_closed',
            targetCharacter,
            className,
            stepId,
            summary,
            reason: summary || 'Closed',
        };
    }

    hit = body.match(plantRe);
    if (hit) {
        const targetCharacter = clean(hit[1]);
        const rest = hit[2].trim();
        let className = '';
        let stepId = '';
        let summary = rest;
        const m = rest.match(/^(?:([^[\]—–\-]+?)\s*)?\[([^\]]+)\]\s*(?:[—–\-]\s*)?(.+)$/);
        if (m) {
            className = clean(m[1]);
            stepId = clean(m[2]);
            summary = clean(m[3]);
        } else {
            const parts = rest.split(/\s*[—–\-]\s*/);
            if (parts.length >= 2) {
                className = clean(parts[0]);
                summary = clean(parts.slice(1).join(' — '));
            }
        }
        if (!summary) return null;
        return {
            type: isLineage ? 'lineage_hook' : 'ambition_hook',
            targetCharacter,
            className,
            stepId,
            summary,
        };
    }
    return null;
}

function parseSingleAnnotation(rawBody) {
    const body = String(rawBody || '').trim();
    if (!body) return null;

    // Hidden or defensive italicized hook tags
    const hookEv = parseHookBody(body, { isLineage: false }) || parseHookBody(body, { isLineage: true });
    if (hookEv) return hookEv;

    let hit;
    // 1. mastery_progress
    if ((hit = body.match(/^Class\s+mastery\s+progress(?:\s*\[([^\]]+)\])?\s*:\s*([^+]+?)\s*\+\s*(\w+)(?:\s*[—–\-]\s*(.+))?$/i))) {
        return { type: 'mastery_progress', targetCharacter: clean(hit[1]), className: clean(hit[2]), amount: parseTickAmount(hit[3]), reason: clean(hit[4]) };
    }
    // 2. mastery_achieved
    if ((hit = body.match(/^Class\s+mastery(?:\s+achieved)?(?:\s*\[([^\]]+)\])?\s*:\s*([^.]+?)(?:\.\s*Mastery\s+achieved)?$/i)) && /achieved/i.test(body)) {
        return { type: 'mastery_achieved', targetCharacter: clean(hit[1]), className: clean(hit[2]) };
    }
    // 3. forced_class_change
    if ((hit = body.match(/^Forced\s+class\s+change(?:\s*\[([^\]]+)\])?\s*:\s*(.+?)\s*(?:→|->|=>)\s*([^.]+?)(?:\.\s*Cause\s*:\s*(.+))?$/i))) {
        return { type: 'forced_class_change', targetCharacter: clean(hit[1]), oldClass: clean(hit[2]), newClass: clean(hit[3]), cause: clean(hit[4]) };
    }
    // 4. class_change
    if ((hit = body.match(/^Class\s+change(?:\s*\[([^\]]+)\])?\s*:\s*(.+?)\s*(?:→|->|=>)\s*([^.]+?)(?:\.\s*Reason\s*:\s*(.+))?$/i))) {
        return { type: 'class_change', targetCharacter: clean(hit[1]), oldClass: clean(hit[2]), newClass: clean(hit[3]), reason: clean(hit[4]) };
    }
    // 4a. first class picked: *(Class chosen: Apprentice)*
    if ((hit = body.match(/^Class\s+(?:chosen|gained|granted|assigned|acquired|selected|set)(?:\s*\[([^\]]+)\])?\s*:\s*([^.]+?)(?:\.\s*Reason\s*:\s*(.+))?$/i))) {
        return { type: 'class_change', targetCharacter: clean(hit[1]), oldClass: '', newClass: clean(hit[2]), reason: clean(hit[3]) };
    }
    // 4b. class_reclaimed
    if ((hit = body.match(/^Class\s+reclaimed(?:\s*\[([^\]]+)\])?\s*:\s*([^.]+?)(?:\.\s*Reason\s*:\s*(.+))?$/i))) {
        return { type: 'class_reclaimed', targetCharacter: clean(hit[1]), className: clean(hit[2]), reason: clean(hit[3]) };
    }
    // 5. hybrid_formed
    if ((hit = body.match(/^Hybrid\s+class\s+formed(?:\s*\[([^\]]+)\])?\s*:\s*([^—–\-]+?)\s*[—–\-]\s*combines\s+(.+?)\s+and\s+([^.]+?)(?:\.\s*Reason\s*:\s*(.+))?$/i))) {
        return { type: 'hybrid_formed', targetCharacter: clean(hit[1]), name: clean(hit[2]), parents: [clean(hit[3]), clean(hit[4])], reason: clean(hit[5]) };
    }
    // 6. potential_hybrid
    if ((hit = body.match(/^Potential\s+hybrid\s+discovered(?:\s*\[([^\]]+)\])?\s*:\s*([^—–\-]+?)\s*[—–\-]\s*combines\s+(.+?)\s+and\s+([^.]+?)(?:\.\s*Condition\s*:\s*(.+))?$/i))) {
        return { type: 'potential_hybrid', targetCharacter: clean(hit[1]), name: clean(hit[2]), parents: [clean(hit[3]), clean(hit[4])], condition: clean(hit[5]) };
    }
    // 7. option_revealed
    if ((hit = body.match(/^Class\s+option\s+revealed(?:\s*\[([^\]]+)\])?\s*:\s*([^—–\-]+?)\s*[—–\-]\s*(Promotion\s*Path|Promotion|Hybrid|Discoverable)(?:\.\s*Condition\s*:\s*(.+))?$/i))) {
        const rawKind = hit[3].toLowerCase();
        const kind = rawKind.startsWith('prom') ? 'promotion' : rawKind.startsWith('hyb') ? 'hybrid' : 'discoverable';
        return { type: 'option_revealed', targetCharacter: clean(hit[1]), name: clean(hit[2]), kind, condition: clean(hit[4]) };
    }
    // 8. option_lost
    if ((hit = body.match(/^Class\s+option\s+lost(?:\s*\[([^\]]+)\])?\s*:\s*([^.]+?)(?:\.\s*Reason\s*:\s*(.+))?$/i))) {
        return { type: 'option_lost', targetCharacter: clean(hit[1]), name: clean(hit[2]), reason: clean(hit[3]) };
    }
    // 9. option_updated
    if ((hit = body.match(/^Class\s+option\s+updated(?:\s*\[([^\]]+)\])?\s*:\s*([^.]+?)(?:\.\s*New\s+condition\s*:\s*(.+))?$/i))) {
        return { type: 'option_updated', targetCharacter: clean(hit[1]), name: clean(hit[2]), condition: clean(hit[3]) };
    }
    // 10. option_ready
    if ((hit = body.match(/^Class\s+option\s+(?:ready|unlocked)(?:\s*\[([^\]]+)\])?\s*:\s*([^.]+?)(?:\.\s*Reason\s*:\s*(.+))?$/i))) {
        return { type: 'option_ready', targetCharacter: clean(hit[1]), name: clean(hit[2]), reason: clean(hit[3]) };
    }
    // 11. ambition_set
    if ((hit = body.match(/^Ambition\s+set(?:\s*\[([^\]]+)\])?\s*:\s*(.+)$/i))) {
        return { type: 'ambition_set', targetCharacter: clean(hit[1]), targetName: clean(hit[2]) };
    }
    // 12. ambition_cleared
    if ((hit = body.match(/^Ambition\s+cleared(?:\s*\[([^\]]+)\])?(?:\s*:\s*(.+))?$/i))) {
        return { type: 'ambition_cleared', targetCharacter: clean(hit[1]), targetName: clean(hit[2]) };
    }
    // 13. ambition_progress (with optional [step-id])
    if ((hit = body.match(/^Ambition\s+progress(?:\s*\[([^\]]+)\])?\s*:\s*(.+)$/i))) {
        const targetCharacter = clean(hit[1]);
        const rest = hit[2].trim();
        let targetName = '';
        let stepId = '';
        let milestone = '';
        const withStep = rest.match(/^([^[\].]+?)\s*\[([^\]]+)\]\s*(?:\.\s*Milestone\s*:\s*|[—–\-]\s*)(.+)$/i);
        if (withStep) {
            targetName = clean(withStep[1]);
            stepId = clean(withStep[2]);
            milestone = clean(withStep[3]);
        } else {
            const legacy = rest.match(/^([^.]+?)(?:\.\s*Milestone\s*:\s*(.+))?$/i);
            targetName = clean(legacy?.[1] || rest);
            milestone = clean(legacy?.[2] || '');
        }
        return { type: 'ambition_progress', targetCharacter, targetName, stepId, milestone };
    }

    // ── Race, Evolution, Transformation & Lineage Annotations ────────────────
    if ((hit = body.match(/^(?:Race|Species)(?:\s*\[([^\]]+)\])?\s*:\s*(.+)$/i))) {
        return { type: 'race_set', targetCharacter: clean(hit[1]), raceName: clean(hit[2]) };
    }
    if ((hit = body.match(/^Bloodline\s+awakened(?:\s*\[([^\]]+)\])?\s*:\s*([^—–\-]+?)(?:\s*[—–\-]\s*(.+))?$/i))) {
        return { type: 'bloodline_awakened', targetCharacter: clean(hit[1]), raceName: clean(hit[2]), reason: clean(hit[3]) };
    }
    if ((hit = body.match(/^Race\s+evolution(?:\s*\[([^\]]+)\])?\s*:\s*(.+?)\s*(?:→|->|=>)\s*([^.]+?)(?:\.\s*Reason\s*:\s*(.+))?$/i))) {
        return { type: 'race_evolution', targetCharacter: clean(hit[1]), oldRace: clean(hit[2]), newRace: clean(hit[3]), reason: clean(hit[4]) };
    }
    if ((hit = body.match(/^Forced\s+race\s+change(?:\s*\[([^\]]+)\])?\s*:\s*(.+?)\s*(?:→|->|=>)\s*([^.]+?)(?:\.\s*Cause\s*:\s*(.+))?$/i))) {
        return { type: 'forced_race_change', targetCharacter: clean(hit[1]), oldRace: clean(hit[2]), newRace: clean(hit[3]), cause: clean(hit[4]) };
    }
    if ((hit = body.match(/^Race\s+reclaimed(?:\s*\[([^\]]+)\])?\s*:\s*([^.]+?)(?:\.\s*Reason\s*:\s*(.+))?$/i))) {
        return { type: 'race_reclaimed', targetCharacter: clean(hit[1]), raceName: clean(hit[2]), reason: clean(hit[3]) };
    }
    if ((hit = body.match(/^Evolution\s+option\s+(revealed|ready|updated|lost)(?:\s*\[([^\]]+)\])?\s*:\s*([^.]+?)(?:\.\s*(?:New\s+condition|Condition|Reason)\s*:\s*(.+))?$/i))) {
        const sub = hit[1].toLowerCase();
        return { type: `evolution_${sub}`, targetCharacter: clean(hit[2]), name: clean(hit[3]), condition: sub === 'lost' ? '' : clean(hit[4]), reason: sub === 'lost' || sub === 'ready' ? clean(hit[4]) : '' };
    }
    if ((hit = body.match(/^Transformation\s+(discovered|unlocked|lost|active|ended)(?:\s*\[([^\]]+)\])?(?:\s*:\s*([^.]+?)(?:\.\s*(?:Condition|Reason)\s*:\s*(.+))?)?$/i))) {
        const sub = hit[1].toLowerCase();
        return { type: `transformation_${sub}`, targetCharacter: clean(hit[2]), name: clean(hit[3]), condition: sub === 'discovered' ? clean(hit[4]) : '', reason: sub === 'lost' ? clean(hit[4]) : '' };
    }
    if ((hit = body.match(/^Lineage\s+ambition\s+set(?:\s*\[([^\]]+)\])?\s*:\s*(.+)$/i))) {
        return { type: 'lineage_ambition_set', targetCharacter: clean(hit[1]), targetName: clean(hit[2]) };
    }
    if ((hit = body.match(/^Lineage\s+ambition\s+cleared(?:\s*\[([^\]]+)\])?(?:\s*:\s*(.+))?$/i))) {
        return { type: 'lineage_ambition_cleared', targetCharacter: clean(hit[1]), targetName: clean(hit[2]) };
    }
    if ((hit = body.match(/^Lineage\s+ambition\s+progress(?:\s*\[([^\]]+)\])?\s*:\s*(.+)$/i))) {
        const targetCharacter = clean(hit[1]);
        const rest = hit[2].trim();
        let targetName = '';
        let stepId = '';
        let milestone = '';
        const withStep = rest.match(/^([^[\].]+?)\s*\[([^\]]+)\]\s*(?:\.\s*Milestone\s*:\s*|[—–\-]\s*)(.+)$/i);
        if (withStep) {
            targetName = clean(withStep[1]);
            stepId = clean(withStep[2]);
            milestone = clean(withStep[3]);
        } else {
            const legacy = rest.match(/^([^.]+?)(?:\.\s*Milestone\s*:\s*(.+))?$/i);
            targetName = clean(legacy?.[1] || rest);
            milestone = clean(legacy?.[2] || '');
        }
        return { type: 'lineage_ambition_progress', targetCharacter, targetName, stepId, milestone };
    }

    return null;
}

/**
 * Parses all class, ambition, hook, companion, and lineage annotations in exact order of appearance.
 */
export function parseClassSystemAnnotations(text) {
    const src = String(text || '');
    const found = [];

    // 1. HTML comment hook tags: <!-- ... -->
    const commentRe = /<!--([\s\S]*?)-->/g;
    let cm;
    while ((cm = commentRe.exec(src)) !== null) {
        const inner = cm[1].trim();
        const ev = parseHookBody(inner, { isLineage: false }) || parseHookBody(inner, { isLineage: true });
        if (ev) found.push({ index: cm.index, event: ev });
    }

    // 2. Italicized parenthesized annotations: *(...)* or _(...)_
    const parenRe = /[*_]\(([^\n()]+(?:\([^()\n]*\)[^\n()]*)*)\)[*_]/g;
    let pm;
    while ((pm = parenRe.exec(src)) !== null) {
        const ev = parseSingleAnnotation(pm[1]);
        if (ev) found.push({ index: pm.index, event: ev });
    }

    found.sort((a, b) => a.index - b.index);
    return found.map(x => x.event);
}
