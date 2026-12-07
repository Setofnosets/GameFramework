/**
 * Author's Notebook module:
 * Tracks hidden story truths, reveal conditions, and prose-verified clues.
 * Model cannot mutate existing truth text — only add truths, add clues, or mark revealed/learned.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';

const STOP_WORDS = new Set([
    'that', 'this', 'with', 'from', 'have', 'were', 'been', 'they', 'their', 'there',
    'about', 'into', 'over', 'when', 'what', 'which', 'would', 'could', 'should', 'some',
    'more', 'only', 'very', 'just', 'than', 'then', 'them', 'also', 'after', 'before',
]);

/**
 * Deterministic prose clue verification: checks if distinctive 4+ char stems from clueText
 * actually appear in the story prose.
 */
export function verifyClueInProse(clueText, prose) {
    const p = String(prose || '').toLowerCase();
    if (!p) return false;
    const words = String(clueText || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(w => w.length >= 4 && !STOP_WORDS.has(w));
    if (!words.length) return false;
    const stems = [...new Set(words.map(w => w.slice(0, Math.min(w.length, 5))))];
    const hits = stems.filter(st => p.includes(st)).length;
    return hits >= Math.min(2, stems.length);
}

export const notebookModule = {
    id: 'notebook',
    label: "Author's Notebook",

    empty() {
        return {
            truths: [],
            nextId: 1,
        };
    },

    apply(prevState, delta, ctx = {}) {
        const state = deepClone(prevState || this.empty());
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        const maxTruths = ctx.config?.notebook?.maxTruths ?? 4;
        const seq = ctx.seq || 0;
        const prose = ctx.prose || '';

        if (Array.isArray(delta.addTruths)) {
            for (const item of delta.addTruths) {
                const activeCount = state.truths.filter(t => !t.revealed).length;
                if (activeCount >= maxTruths) {
                    notes.push(`Skipped new truth (cap ${maxTruths} reached)`);
                    break;
                }
                const truthText = String(item?.truth || '').trim();
                if (!truthText) continue;
                const id = `T${state.nextId++}`;
                state.truths.push({
                    id,
                    truth: truthText,
                    hiddenFrom: Array.isArray(item.hiddenFrom) ? item.hiddenFrom.map(String) : ['PC'],
                    when: String(item.when || '').trim(),
                    changes: String(item.changes || '').trim(),
                    clueIdeas: String(item.clueIdeas || '').trim(),
                    clues: [],
                    revealed: false,
                    revealedHow: null,
                    createdSeq: seq,
                });
                applied.push(`+${id}`);
            }
        }

        if (Array.isArray(delta.addClues)) {
            for (const c of delta.addClues) {
                const t = state.truths.find(x => x.id === c?.truthId && !x.revealed);
                const text = String(c?.text || '').trim();
                if (!t || !text) continue;
                const found = prose ? verifyClueInProse(text, prose) : true;
                t.clues.push({ text, seq, found });
                applied.push(`Clue ${t.id}${found ? '' : ' (unverified in prose)'}`);
                if (!found) notes.push(`Clue for ${t.id} not verified in prose`);
            }
        }

        if (Array.isArray(delta.revealTruths)) {
            for (const r of delta.revealTruths) {
                const id = typeof r === 'string' ? r : r?.truthId;
                const how = typeof r === 'string' ? 'out' : (r?.how || 'learned');
                const who = typeof r === 'object' && r?.who ? String(r.who).trim() : '';
                const t = state.truths.find(x => x.id === id);
                if (t && !t.revealed) {
                    if (who && how !== 'out') {
                        const whoLower = who.toLowerCase();
                        t.hiddenFrom = (t.hiddenFrom || []).filter(h => String(h).toLowerCase() !== whoLower);
                        if (t.hiddenFrom.length === 0) {
                            t.revealed = true;
                            t.revealedHow = how;
                            t.revealedSeq = seq;
                            applied.push(`Revealed ${t.id} (${how} by ${who})`);
                        } else {
                            applied.push(`Partial reveal ${t.id} -> ${who}`);
                        }
                    } else {
                        t.hiddenFrom = [];
                        t.revealed = true;
                        t.revealedHow = how;
                        t.revealedSeq = seq;
                        applied.push(`Revealed ${t.id} (${how})`);
                    }
                }
            }
        }

        if (delta.deleteTruthId) {
            const beforeLen = state.truths.length;
            state.truths = state.truths.filter(x => x.id !== delta.deleteTruthId);
            if (state.truths.length < beforeLen) {
                applied.push(`Deleted ${delta.deleteTruthId}`);
            }
        }

        if (delta.restoreTruthId) {
            const t = state.truths.find(x => x.id === delta.restoreTruthId);
            if (t && t.revealed) {
                t.revealed = false;
                t.revealedHow = null;
                if (!t.hiddenFrom || !t.hiddenFrom.length) t.hiddenFrom = ['PC'];
                applied.push(`Restored ${t.id}`);
            }
        }

        // User-only direct edit
        if (ctx.source === 'user' && delta.editTruth) {
            const t = state.truths.find(x => x.id === delta.editTruth.id);
            if (t) {
                if (typeof delta.editTruth.truth === 'string') t.truth = delta.editTruth.truth;
                if (typeof delta.editTruth.when === 'string') t.when = delta.editTruth.when;
                if (typeof delta.editTruth.changes === 'string') t.changes = delta.editTruth.changes;
                if (typeof delta.editTruth.clueIdeas === 'string') t.clueIdeas = delta.editTruth.clueIdeas;
                if (Array.isArray(delta.editTruth.hiddenFrom)) {
                    t.hiddenFrom = delta.editTruth.hiddenFrom.map(s => String(s || '').trim()).filter(Boolean);
                }
                if (typeof delta.editTruth.revealed === 'boolean') t.revealed = delta.editTruth.revealed;
                applied.push(`Edited ${t.id}`);
            }
        }

        return { state, applied, notes };
    },

    projectForPrompt(state) {
        const active = (state?.truths || []).filter(t => !t.revealed);
        if (!active.length) return null;
        const fullLines = active.map(t => {
            const clues = t.clues?.length
                ? ` | Planted clues: ${t.clues.map(c => c.text).join('; ')}`
                : '';
            return `- [${t.id}] ${t.truth}${t.when ? ` (Reveals when: ${t.when})` : ''}${clues}`;
        });
        const compactLines = active.map(t => `- [${t.id}] ${t.truth}`);
        return {
            fullText: `<Author_Notebook>\n${fullLines.join('\n')}\n</Author_Notebook>`,
            compactText: `<Author_Notebook>\n${compactLines.join('\n')}\n</Author_Notebook>`,
        };
    },
};
