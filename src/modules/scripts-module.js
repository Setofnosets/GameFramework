/**
 * Event-sourced, swipe-safe store module for Phase 3 Card Scripts.
 * Stores per-chat runtime state for every active script inside store.js so
 * !commands, mid-turn Script_<Name> tools, and EventPacks automatically get swipe-safety & undo.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';
import { getScriptTrackers } from '../core/scripting/script-schema.js';
import { memoToPlainText } from '../core/scripting/memo-cards.js';

export const scriptsModule = {
    id: 'scripts',
    label: 'Card Scripts & EventPacks',

    empty() {
        return {
            states: {}, // scriptId -> { data, memoBlocks, firedEvents, portraitUrl, lastError, updatedAt }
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
        const compact = [];
        for (const s of activeScripts) {
            const entry = state?.states?.[s.id];
            // Scripts that render their own tracker blocks decide what the narrator reads.
            const memos = getScriptTrackers(s)
                .map(t => ({ tag: t.tag, text: memoToPlainText(entry?.memoBlocks?.[t.tag]) }))
                .filter(m => m.text)
                .map(m => `[${m.tag}]\n${m.text}\n[/${m.tag}]`);
            if (memos.length) {
                blocks.push(...memos);
                compact.push(memos[0]);
                continue;
            }
            const st = entry?.data;
            if (!st || !Object.keys(st).length) continue;
            const json = `[${s.name}]: ${JSON.stringify(st)}`;
            blocks.push(json);
            compact.push(json.slice(0, 600));
        }
        if (!blocks.length) return null;
        return {
            fullText: `<Script_State>\n${blocks.join('\n')}\n</Script_State>`,
            compactText: `<Script_State>\n${compact.join('\n')}\n</Script_State>`,
        };
    },
};
