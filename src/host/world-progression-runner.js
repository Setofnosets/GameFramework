/**
 * Clock-Driven World Progression Runner.
 * Fires when [TIME] advances past intervalHours (default 24h) or on manual HUD trigger.
 */

import { getContext, sendLlmRequest } from './st.js';
import { createChatCommitGuard, chatCommitResult } from './pass-affinity.js';
import {
    shouldRunWorldProgression,
    buildWorldProgressionMessages,
    parseWorldProgressionResponse,
} from '../modules/world-progression.js';

export function createWorldProgressionRunner({ store, getConfig, onUpdated }) {
    async function maybeRun({ force = false } = {}) {
        const cfg = getConfig();
        if (!cfg.enabled || !cfg.modules?.worldProgression) return null;

        const world = store.getState('world');
        const wpState = store.getState('worldProgression');
        const currentTime = world?.time || '';
        const check = shouldRunWorldProgression(wpState, currentTime, cfg.worldProgression?.intervalHours ?? 24);

        if (check.needsAnchor && !force) {
            store.recordUserEdit('worldProgression', { delta: { anchorTime: currentTime }, summary: 'Anchored World Progression clock' });
            return null;
        }
        if (!check.due && !force) return null;

        const chatId = getContext()?.chatId;
        if (!chatId) return null;
        const canCommit = createChatCommitGuard(chatId, () => getContext()?.chatId);

        const messages = buildWorldProgressionMessages({
            world,
            factions: store.getState('factions'),
            wpState,
            elapsedHours: check.elapsedHours || cfg.worldProgression?.intervalHours || 24,
        });

        const raw = chatCommitResult(
            canCommit,
            await sendLlmRequest({
                profileId: cfg.workers?.overrides?.worldProgression || cfg.workers?.defaultClerkProfileId || '',
                messages,
                maxTokens: cfg.workers?.maxTokens || 4000,
            })
        );

        const parsed = parseWorldProgressionResponse(raw);
        if (!parsed.ok) return { ok: false, error: parsed.error };

        store.recordUserEdit('worldProgression', {
            delta: {
                addReport: {
                    time: currentTime || 'Current',
                    elapsedHours: check.elapsedHours || cfg.worldProgression?.intervalHours || 24,
                    summary: parsed.summary,
                    impacts: parsed.impacts,
                },
            },
            summary: 'World Progression Report',
        });
        onUpdated?.();
        return { ok: true, summary: parsed.summary };
    }

    return { maybeRun };
}
