/**
 * Off-screen NPC life runner (NPC roadmap step 4).
 * After each Clerk pass: if N turns or X in-world hours have passed since the last tick, one batched
 * LLM call advances up to K "lives off-screen" NPCs who were not on screen during the window.
 * Changes apply silently (toast + NPC log + per-NPC undo).
 */

import { getContext, sendLlmRequest, name1 } from './st.js';
import { createChatCommitGuard, chatCommitResult } from './pass-affinity.js';
import { currentTurnSeq, presentNamesFrom } from './casting-director.js';
import { isNpcPresent, npcNames } from '../core/entities/npc-casting.js';
import {
    shouldRunLife,
    pickLifeCandidates,
    buildLifeMessages,
    parseLifeResponse,
    unseenLog,
} from '../core/entities/npc-life.js';

/** NPC keys on screen now, or whose world-cast entry was seen after `sinceSeq`. */
export function recentlySeenKeys(records = {}, world = {}, sinceSeq = 0) {
    const presentLower = new Set(presentNamesFrom(world).map(n => String(n).toLowerCase()));
    const seenLower = new Set(Object.values(world?.cast || {})
        .filter(c => c?.name && (c.lastSeenSeq || 0) > sinceSeq)
        .flatMap(c => [c.name, ...(c.aliases || [])].map(n => String(n).toLowerCase())));
    const out = new Set();
    for (const [k, r] of Object.entries(records || {})) {
        if (!r?.name) continue;
        if (isNpcPresent(r, presentLower) || npcNames(r).some(n => seenLower.has(n))) out.add(k);
    }
    return out;
}

export function createOffscreenLife({ store, getConfig, onUpdated, runFormFits }) {
    let running = null;
    let presentLastPass = new Set();

    function lifeCfg() {
        return { enabled: false, everyTurns: 10, everyHours: 12, batchSize: 4, ...(getConfig().npcs?.life || {}) };
    }

    async function run({ force = false } = {}) {
        const cfg = getConfig();
        const lc = lifeCfg();
        if (!cfg.enabled || !cfg.modules?.npcs) return { ok: false, skipped: 'NPC module off' };
        if (!force && !lc.enabled) return { ok: false, skipped: 'off-screen life off' };
        const npcs = store.getState('npcs') || { records: {} };
        const living = Object.values(npcs.records || {}).filter(r => r?.life?.enabled);
        if (!living.length) return { ok: false, skipped: 'no NPC has "Lives off-screen" on' };

        const world = store.getState('world') || {};
        const seq = currentTurnSeq();
        const time = world.time || '';
        const check = shouldRunLife(npcs.lifeClock, { seq, time, everyTurns: Number(lc.everyTurns ?? 10), everyHours: Number(lc.everyHours ?? 12) });
        if (check.needsAnchor && !force) {
            store.recordUserEdit('npcs', { delta: { lifeTick: { seq, time, updates: [] } }, summary: 'Started the off-screen life clock' });
            return { ok: false, skipped: 'clock anchored' };
        }
        if (!force && !check.due) return { ok: false, skipped: 'not due' };

        const sinceSeq = npcs.lifeClock?.seq ?? seq;
        // A manual run only skips who is on screen right now.
        const skipKeys = recentlySeenKeys(npcs.records, world, force ? Infinity : sinceSeq);
        const candidates = pickLifeCandidates(npcs.records, { skipKeys, batchSize: Number(lc.batchSize) || 4 });
        if (!candidates.length) {
            // Everyone was on screen: restart the window without a call.
            store.recordUserEdit('npcs', { delta: { lifeTick: { seq, time, updates: [] } }, summary: 'Off-screen life: everyone was on screen' });
            return { ok: false, skipped: 'everyone with off-screen life was on screen' };
        }

        const chatId = getContext()?.chatId;
        if (!chatId) return { ok: false, skipped: 'no chat' };
        const canCommit = createChatCommitGuard(chatId, () => getContext()?.chatId);
        const reports = (store.getState('worldProgression')?.reports || []).slice(-2).map(r => r.summary).filter(Boolean);
        const others = Object.values(npcs.records || {}).filter(r => r?.name && !candidates.some(c => c.rec === r)).map(r => r.name);
        const messages = buildLifeMessages({
            candidates,
            world,
            turns: check.turns || 0,
            hours: check.hours || 0,
            reports,
            others,
            userName: name1 || 'the player',
        });
        const raw = chatCommitResult(canCommit, await sendLlmRequest({
            profileId: cfg.workers?.overrides?.offscreenLife || cfg.workers?.defaultClerkProfileId || '',
            messages,
            maxTokens: Math.max(3000, cfg.workers?.maxTokens || 4000),
        }));
        const parsed = parseLifeResponse(raw, candidates);
        if (!parsed.ok) return { ok: false, error: parsed.error };

        store.recordUserEdit('npcs', {
            delta: { lifeTick: { seq, time, updates: parsed.updates } },
            summary: `Off-screen life (${force ? 'manual' : check.reason}): ${parsed.updates.map(u => npcs.records[u.key]?.name).join(', ') || 'no changes'}`,
        });
        const after = store.getState('npcs') || { records: {} };
        if (Object.values(after.records || {}).some(r => r?.pendingFit)) await runFormFits?.().catch(() => {});
        onUpdated?.();

        const lines = parsed.updates.map(u => {
            const r = after.records[u.key];
            const last = r?.life?.log?.at(-1);
            return r ? `${r.name}: ${last?.text || u.activity || 'carries on'}${last?.major ? ' ⚑' : ''}` : '';
        }).filter(Boolean);
        if (lines.length) globalThis.toastr?.info?.(lines.join('<br>'), 'Meanwhile…', { timeOut: 9000, escapeHtml: false });
        return { ok: true, updates: parsed.updates, reason: force ? 'manual' : check.reason };
    }

    function maybeRun(opts = {}) {
        if (running) return running;
        running = run(opts).finally(() => { running = null; });
        return running;
    }

    /**
     * Once an NPC has been on screen for a full pass, the story has had its chance to reveal what
     * they did off-screen; stop flagging those log entries as unseen.
     */
    function markMet() {
        const npcs = store.getState('npcs') || { records: {} };
        const presentLower = new Set(presentNamesFrom(store.getState('world')).map(n => String(n).toLowerCase()));
        const nowPresent = new Set(Object.entries(npcs.records || {})
            .filter(([, r]) => r?.life?.enabled && isNpcPresent(r, presentLower)).map(([k]) => k));
        const met = [...nowPresent].filter(k => presentLastPass.has(k) && unseenLog(npcs.records[k]).length);
        presentLastPass = nowPresent;
        if (met.length) {
            const seq = currentTurnSeq();
            store.recordUserEdit('npcs', { delta: { lifeMet: met.map(key => ({ key, seq })) }, summary: 'Off-screen events seen on screen' });
        }
        return met;
    }

    return { maybeRun, markMet };
}
