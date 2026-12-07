/**
 * Balanced-paren line scanner for Combat-Multihog's 13 inline *(Class ...)* narrator annotations.
 * Tolerates *...* / _..._, -> / => / →, and - / – / —.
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

/**
 * Parses all 13 Combat-Multihog class system inline annotations in exact order of appearance.
 */
export function parseClassSystemAnnotations(text) {
    const events = [];
    const lines = String(text || '').split('\n');

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        // Extract inner text of *(...)* or _(...)_
        const m = line.match(/^[*_]\(([\s\S]+)\)[*_]$/);
        if (!m) continue;
        const body = m[1].trim();

        let hit;
        // 1. mastery_progress: Class mastery progress: <Class> +<minor|moderate|major|N> — <reason>
        if ((hit = body.match(/^Class\s+mastery\s+progress\s*:\s*([^+]+?)\s*\+\s*(\w+)(?:\s*[—–\-]\s*(.+))?$/i))) {
            events.push({ type: 'mastery_progress', className: clean(hit[1]), amount: parseTickAmount(hit[2]), reason: clean(hit[3]) });
            continue;
        }
        // 2. mastery_achieved
        if ((hit = body.match(/^Class\s+mastery(?:\s+achieved)?\s*:\s*([^.]+?)(?:\.\s*Mastery\s+achieved)?$/i)) && /achieved/i.test(body)) {
            events.push({ type: 'mastery_achieved', className: clean(hit[1]) });
            continue;
        }
        // 3. forced_class_change
        if ((hit = body.match(/^Forced\s+class\s+change\s*:\s*(.+?)\s*(?:→|->|=>)\s*([^.]+?)(?:\.\s*Cause\s*:\s*(.+))?$/i))) {
            events.push({ type: 'forced_class_change', oldClass: clean(hit[1]), newClass: clean(hit[2]), cause: clean(hit[3]) });
            continue;
        }
        // 4. class_change
        if ((hit = body.match(/^Class\s+change\s*:\s*(.+?)\s*(?:→|->|=>)\s*([^.]+?)(?:\.\s*Reason\s*:\s*(.+))?$/i))) {
            events.push({ type: 'class_change', oldClass: clean(hit[1]), newClass: clean(hit[2]), reason: clean(hit[3]) });
            continue;
        }
        // 5. hybrid_formed
        if ((hit = body.match(/^Hybrid\s+class\s+formed\s*:\s*([^—–\-]+?)\s*[—–\-]\s*combines\s+(.+?)\s+and\s+([^.]+?)(?:\.\s*Reason\s*:\s*(.+))?$/i))) {
            events.push({ type: 'hybrid_formed', name: clean(hit[1]), parents: [clean(hit[2]), clean(hit[3])], reason: clean(hit[4]) });
            continue;
        }
        // 6. potential_hybrid
        if ((hit = body.match(/^Potential\s+hybrid\s+discovered\s*:\s*([^—–\-]+?)\s*[—–\-]\s*combines\s+(.+?)\s+and\s+([^.]+?)(?:\.\s*Condition\s*:\s*(.+))?$/i))) {
            events.push({ type: 'potential_hybrid', name: clean(hit[1]), parents: [clean(hit[2]), clean(hit[3])], condition: clean(hit[4]) });
            continue;
        }
        // 7. option_revealed
        if ((hit = body.match(/^Class\s+option\s+revealed\s*:\s*([^—–\-]+?)\s*[—–\-]\s*(Promotion\s*Path|Promotion|Hybrid|Discoverable)(?:\.\s*Condition\s*:\s*(.+))?$/i))) {
            const rawKind = hit[2].toLowerCase();
            const kind = rawKind.startsWith('prom') ? 'promotion' : rawKind.startsWith('hyb') ? 'hybrid' : 'discoverable';
            events.push({ type: 'option_revealed', name: clean(hit[1]), kind, condition: clean(hit[3]) });
            continue;
        }
        // 8. option_lost
        if ((hit = body.match(/^Class\s+option\s+lost\s*:\s*([^.]+?)(?:\.\s*Reason\s*:\s*(.+))?$/i))) {
            events.push({ type: 'option_lost', name: clean(hit[1]), reason: clean(hit[2]) });
            continue;
        }
        // 9. option_updated
        if ((hit = body.match(/^Class\s+option\s+updated\s*:\s*([^.]+?)(?:\.\s*New\s+condition\s*:\s*(.+))?$/i))) {
            events.push({ type: 'option_updated', name: clean(hit[1]), condition: clean(hit[2]) });
            continue;
        }
        // 10. option_ready
        if ((hit = body.match(/^Class\s+option\s+(?:ready|unlocked)\s*:\s*([^.]+?)(?:\.\s*Reason\s*:\s*(.+))?$/i))) {
            events.push({ type: 'option_ready', name: clean(hit[1]), reason: clean(hit[2]) });
            continue;
        }
        // 11. ambition_set
        if ((hit = body.match(/^Ambition\s+set\s*:\s*(.+)$/i))) {
            events.push({ type: 'ambition_set', targetName: clean(hit[1]) });
            continue;
        }
        // 12. ambition_cleared
        if ((hit = body.match(/^Ambition\s+cleared(?:\s*:\s*(.+))?$/i))) {
            events.push({ type: 'ambition_cleared', targetName: clean(hit[1]) });
            continue;
        }
        // 13. ambition_progress
        if ((hit = body.match(/^Ambition\s+progress\s*:\s*([^.]+?)(?:\.\s*Milestone\s*:\s*(.+))?$/i))) {
            events.push({ type: 'ambition_progress', targetName: clean(hit[1]), milestone: clean(hit[2]) });
            continue;
        }
    }

    return events;
}
