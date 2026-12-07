/**
 * Optional NPC Inner Chatter module (private thoughts / behind-the-back whispers).
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';

export const chatterModule = {
    id: 'chatter',
    label: 'NPC Inner Chatter',

    empty() {
        return {
            latest: null, // { speaker, text, seq }
            history: [],
        };
    },

    apply(prevState, delta, ctx = {}) {
        const state = deepClone(prevState || this.empty());
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        const text = String(delta.text || '').trim();
        if (!text) return { state, applied, notes };

        const entry = {
            speaker: String(delta.speaker || 'NPC').trim(),
            text,
            seq: ctx.seq || 0,
        };
        state.latest = entry;
        state.history = [...(state.history || []), entry].slice(-20);
        applied.push(`Chatter (${entry.speaker})`);
        return { state, applied, notes };
    },

    projectForPrompt(state) {
        if (!state?.latest?.text) return null;
        return {
            fullText: `<Last_Inner_Chatter><!-- Reference only; do not repeat verbatim -->\n${state.latest.speaker}: "${state.latest.text}"\n</Last_Inner_Chatter>`,
            compactText: `<Last_Inner_Chatter>${state.latest.speaker}: "${state.latest.text}"</Last_Inner_Chatter>`,
        };
    },
};
