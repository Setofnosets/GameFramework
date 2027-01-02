/**
 * Casting director (NPC roadmap step 3): an optional LLM pass that picks which "auto" NPCs get
 * full dossiers in the next prompts. Runs every N turns or when the scene (location / present cast)
 * changes; its pick is stored in the npcs state and reused until the next run. Pinned and on-screen
 * NPCs never need it — they are always injected.
 */

import { stripDialogueColors } from '../core/entities/dialogue-color.js';
import { getContext, sendLlmRequest, name1 } from './st.js';
import { createChatCommitGuard, chatCommitResult } from './pass-affinity.js';
import {
    planNpcInjection,
    normalizeInjection,
    sceneSignature,
    shouldRunCasting,
    buildCastingMessages,
    parseCastingResponse,
} from '../core/entities/npc-casting.js';

/** Sequence number of the latest assistant message (the store's turn counter). */
export function currentTurnSeq(chat = getContext()?.chat || []) {
    for (let i = chat.length - 1; i >= 0; i--) {
        const s = chat[i]?.extra?.gf_seq;
        if (typeof s === 'number') return s;
    }
    return 0;
}

export function presentNamesFrom(world) {
    return Object.values(world?.cast || {})
        .filter(c => c && (c.presence === 'present' || c.presence === 'remote'))
        .map(c => c.name);
}

export function createCastingDirector({ store, getConfig, onUpdated }) {
    let running = null;

    function snapshot() {
        const cfg = getConfig();
        const npcs = store.getState('npcs') || { records: {} };
        const world = store.getState('world') || {};
        const presentNames = presentNamesFrom(world);
        const limit = cfg.npcs?.injectionLimit ?? 3;
        const base = planNpcInjection(npcs.records, { presentNames, limit, maxStubs: 0 });
        const fixedKeys = new Set(base.full.filter(f => f.why === 'pinned' || f.why === 'on screen').map(f => f.key));
        const candidates = Object.entries(npcs.records || {})
            .filter(([k, r]) => r && r.name && !r.imageOnly && normalizeInjection(r.injection) === 'auto' && !fixedKeys.has(k))
            .map(([key, rec]) => ({ key, rec }));
        return {
            cfg, npcs, world, presentNames, limit, candidates,
            freeSlots: Math.max(0, limit - fixedKeys.size),
            alreadyIn: base.full.filter(f => fixedKeys.has(f.key)).map(f => f.rec.name),
            sceneSig: sceneSignature(world, presentNames),
            seq: currentTurnSeq(),
        };
    }

    async function run({ force = false } = {}) {
        const snap = snapshot();
        const casting = snap.cfg.npcs?.casting || {};
        if (!snap.cfg.enabled || !snap.cfg.modules?.npcs) return { ok: false, skipped: 'NPC module off' };
        if (!force && !casting.enabled) return { ok: false, skipped: 'casting director off' };
        const check = shouldRunCasting(snap.npcs.casting, {
            seq: snap.seq,
            sceneSig: snap.sceneSig,
            everyTurns: Number(casting.everyTurns ?? 4),
            onSceneChange: casting.onSceneChange !== false,
            autoCount: snap.candidates.length,
            freeSlots: snap.freeSlots,
        });
        if (!force && !check.due) return { ok: false, skipped: check.reason || 'not due' };
        if (!snap.freeSlots || !snap.candidates.length) {
            return { ok: false, skipped: snap.freeSlots ? 'no auto NPCs to cast' : 'all slots taken by pinned / on-screen NPCs' };
        }

        const chatId = getContext()?.chatId;
        if (!chatId) return { ok: false, skipped: 'no chat' };
        const canCommit = createChatCommitGuard(chatId, () => getContext()?.chatId);
        const chat = getContext()?.chat || [];
        const recentText = chat.slice(-8).map(m => `${m?.name || (m?.is_user ? 'User' : 'Narrator')}: ${stripDialogueColors(m?.mes || '')}`).join('\n');

        const messages = buildCastingMessages({
            candidates: snap.candidates,
            slots: snap.freeSlots,
            scene: { location: snap.world?.location || '', time: snap.world?.time || '' },
            recentText,
            alreadyIn: snap.alreadyIn,
            userName: name1 || 'the player',
        });
        const raw = chatCommitResult(canCommit, await sendLlmRequest({
            profileId: snap.cfg.workers?.overrides?.castingDirector || snap.cfg.workers?.defaultClerkProfileId || '',
            messages,
            // Thinking models spend tokens before the JSON; keep headroom like the other workers.
            maxTokens: Math.max(2000, snap.cfg.workers?.maxTokens || 3000),
        }));
        const parsed = parseCastingResponse(raw, snap.candidates, snap.freeSlots);
        if (!parsed.ok) return { ok: false, error: parsed.error };

        store.recordUserEdit('npcs', {
            delta: { setCasting: { selected: parsed.selected, seq: snap.seq, sceneSig: snap.sceneSig, note: parsed.note, manual: force, at: Date.now() } },
            summary: `Casting director (${force ? 'manual' : check.reason}): ${parsed.selected.map(s => snap.npcs.records[s.key]?.name).join(', ') || 'nobody extra'}`,
        });
        onUpdated?.();
        return { ok: true, selected: parsed.selected, note: parsed.note, reason: force ? 'manual' : check.reason };
    }

    /** Single-flight wrapper: concurrent triggers share one run. */
    function maybeRun(opts = {}) {
        if (running) return running;
        running = run(opts).finally(() => { running = null; });
        return running;
    }

    return { maybeRun };
}
