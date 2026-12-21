/**
 * Adventure Companion (OOC GM / State Editor Sidecar) Host Controller.
 */

import { getContext, sendLlmRequest } from './st.js';
import { buildCompanionMessages, parseCompanionResponse } from '../modules/companion-protocol.js';

export function createCompanionController({ store, getConfig, onUpdated, syncClass }) {
    const historyByChat = new Map();

    function getHistory() {
        const cid = getContext()?.chatId || 'default';
        if (!historyByChat.has(cid)) historyByChat.set(cid, []);
        return historyByChat.get(cid);
    }

    async function ask(question) {
        const q = String(question || '').trim();
        if (!q) return null;
        const hist = getHistory();
        hist.push({ role: 'user', text: q, actions: [] });

        const cfg = getConfig();
        let ctx = null;
        try { ctx = getContext(); } catch { ctx = null; }
        const messages = buildCompanionMessages({
            question: q,
            state: store.getAllState(),
            config: cfg,
            history: hist.slice(0, -1),
            recentMessages: Array.isArray(ctx?.chat) ? ctx.chat.slice(-12) : [],
            userName: ctx?.name1 || '',
        });

        const raw = await sendLlmRequest({
            profileId: cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '',
            messages,
            maxTokens: cfg.workers?.maxTokens || 4000,
        });

        const parsed = parseCompanionResponse(raw);
        const replyEntry = { role: 'assistant', text: parsed.reply, actions: parsed.actions || [] };
        hist.push(replyEntry);
        onUpdated?.();
        return replyEntry;
    }

    function applyAction(action) {
        if (!action || !action.type) return false;
        const p = action.payload || {};
        if (action.type === 'editWorld') {
            store.recordUserEdit('world', { delta: p, summary: action.label || 'Companion edit' });
            return true;
        }
        if (action.type === 'addItem') {
            store.recordUserEdit('economy', { delta: { addItems: [p] }, summary: action.label || 'Companion item' });
            return true;
        }
        if (action.type === 'adjustCurrency') {
            store.recordUserEdit('economy', { delta: { currencyDelta: p }, summary: action.label || 'Companion currency' });
            return true;
        }
        if (action.type === 'adjustFaction') {
            store.recordUserEdit('factions', { delta: { upsert: [p] }, summary: action.label || 'Companion faction' });
            return true;
        }
        if (action.type === 'createNpc') {
            store.recordUserEdit('npcs', { delta: { create: [p] }, summary: action.label || 'Companion NPC' });
            return true;
        }
        if (action.type === 'setClass') {
            const name = String(p.className || p.newClass || p.name || '').trim();
            if (!name) return false;
            const cfg = getConfig() || {};
            if (cfg.modules?.classSystem && store.getState('classSystem')?.state) {
                store.recordUserEdit('classSystem', {
                    delta: { events: [{ type: 'class_change', newClass: name, reason: action.label || 'Companion' }] },
                    summary: action.label || `Class: ${name}`,
                });
                syncClass?.();
            } else {
                store.recordUserEdit('rpgSheet', { delta: { pc: { className: name } }, summary: action.label || `Class: ${name}` });
            }
            return true;
        }
        return false;
    }

    return { getHistory, ask, applyAction };
}
