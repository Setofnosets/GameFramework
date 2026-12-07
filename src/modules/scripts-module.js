/**
 * Event-sourced, swipe-safe store module for Phase 3 Card Scripts.
 * Stores per-chat runtime state for every active script inside store.js so
 * !commands, mid-turn Script_<Name> tools, and EventPacks automatically get swipe-safety & undo.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';

export const scriptsModule = {
    id: 'scripts',
    label: 'Card Scripts & EventPacks',

    empty() {
        return {
            states: {}, // scriptId -> { data, firedEvents, portraitUrl, lastError, updatedAt }
        };
    },

    apply(prevState, delta) {
        const state = deepClone(prevState || this.empty());
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        if (delta.setScriptState && delta.setScriptState.scriptId) {
            const { scriptId, scriptState } = delta.setScriptState;
            state.states[scriptId] = deepClone(scriptState);
            applied.push(`Script ${scriptId}`);
        }

        if (delta.batchStates && typeof delta.batchStates === 'object') {
            for (const [sid, st] of Object.entries(delta.batchStates)) {
                state.states[sid] = deepClone(st);
                applied.push(`Script ${sid}`);
            }
        }

        return { state, applied, notes };
    },

    projectForPrompt(state, ctx = {}) {
        const activeScripts = ctx.activeScripts || [];
        if (!activeScripts.length) return null;
        const blocks = [];
        for (const s of activeScripts) {
            const st = state?.states?.[s.id]?.data;
            if (!st || !Object.keys(st).length) continue;
            blocks.push(`[${s.name}]: ${JSON.stringify(st)}`);
        }
        if (!blocks.length) return null;
        return {
            fullText: `<Script_State>\n${blocks.join('\n')}\n</Script_State>`,
            compactText: `<Script_State>${blocks.join(' | ').slice(0, 600)}</Script_State>`,
        };
    },
};
