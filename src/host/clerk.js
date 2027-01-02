/**
 * Default Fast Clerk worker queue, Send Guard, and Card Analyzer & Bootstrapper.
 * Uses serialized execution, AbortController cancellation, and epoch-based chat commit guards.
 */

import { stripDialogueColors } from '../core/entities/dialogue-color.js';
import {
    getContext,
    sendLlmRequest,
    hydrateCharacterCard,
    name1,
} from './st.js';
import {
    createChatCommitGuard,
    chatCommitResult,
    invalidateChatCommitGuards,
} from './pass-affinity.js';
import { buildClerkMessages, parseClerkResponse } from '../modules/clerk-protocol.js';
import { customTrackersModule, dropXpTrackerSpawns, stampSpawnPolicy } from '../modules/custom-trackers.js';
import { isAutoPlayerCardOn } from '../modules/player-card.js';
import { isNarratedCombatOn } from '../modules/narrated-combat.js';
import { npcAiSchema, npcCardLayout } from '../modules/npcs.js';
import { isEmptySectionValue } from '../core/entities/card-sections.js';
import { uploadGzipArchive } from './storage.js';

/**
 * Dry-runs a Clerk customTrackers delta against the current state and returns the reasons any
 * spawn/retire was refused (dynamic off, cap reached, locked, no name), so they can be shown.
 */
export function previewTrackerNotes(store, delta, config) {
    try {
        const prev = store.getState('customTrackers');
        const res = customTrackersModule.apply(prev, delta, { config, source: 'clerk', seq: 0 });
        return (res.notes || []).filter(n => /^Skipped|^Refused/.test(n));
    } catch {
        return [];
    }
}

export function classifyWorkerError(err, rawText = '') {
    const msg = String(err?.message || err || '');
    const status = Number(err?.status || err?.statusCode || (msg.match(/\b(401|403|404|413|429|5\d\d)\b/)?.[1] || 0));

    if (status === 401 || status === 403 || /unauthorized|forbidden|invalid api key|auth/i.test(msg)) {
        return { kind: 'auth', message: 'Authentication failed (401/403). Check the API key or Connection Profile.' };
    }
    if (status === 429 || /rate limit|too many requests|quota/i.test(msg)) {
        return { kind: 'rate_limit', message: 'Rate limited (429). The worker model is temporarily throttled; retry shortly.' };
    }
    if (status === 413 || /payload too large|context length|too many tokens|maximum context/i.test(msg)) {
        return { kind: 'context_limit', message: 'Prompt too large (413 / context limit). Reduce recent context or switch to a larger-context worker.' };
    }
    if (status === 404 || /not found|model.*not.*exist/i.test(msg)) {
        return { kind: 'not_found', message: 'Endpoint or model not found (404). Verify the Connection Profile model name and URL.' };
    }
    if ((status >= 500 && status < 600) || /internal server error|bad gateway|service unavailable|gateway timeout/i.test(msg)) {
        return { kind: 'server_error', message: `Provider server error (${status || '5xx'}). The upstream API is having issues.` };
    }
    if (/failed to fetch|network|econnrefused|enotfound|timeout|timed out/i.test(msg)) {
        return { kind: 'network', message: 'Network error reaching the worker endpoint. Check your connection or local server.' };
    }
    if (!err && !String(rawText || '').trim()) {
        return { kind: 'empty_refusal', message: 'Worker returned an empty response (possible safety refusal or max-tokens cutoff).' };
    }
    if (/empty clerk response|empty response|refusal|content_filter/i.test(msg)) {
        return { kind: 'empty_refusal', message: 'Worker returned an empty or refused response.' };
    }
    if (/json|parse|unexpected token|not a json object/i.test(msg)) {
        return { kind: 'parse_error', message: `Worker returned invalid JSON: ${msg}` };
    }
    return { kind: 'unknown', message: msg || 'Unknown worker error.' };
}

function stripThinkBlocks(text) {
    return stripDialogueColors(text || '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
        .trim();
}

function estimateTokens(messages) {
    const chars = (messages || []).reduce((sum, m) => sum + String(m?.content || '').length, 0);
    return Math.ceil(chars / 4);
}

export function createClerkController({ store, getConfig, onStateChanged, preparePostTurn = null, onReport = null }) {
    let queueTail = Promise.resolve();
    let activeAbort = null;
    let pendingCount = 0;
    let status = { state: 'idle', message: '', lastError: null, lastRunAt: 0 };
    const statusListeners = new Set();
    const promptLog = [];

    function logPrompt(job, messages) {
        promptLog.unshift({
            id: `pl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            at: Date.now(),
            job,
            tokenEstimate: estimateTokens(messages),
            messages: (messages || []).map(m => ({ role: m.role, content: String(m.content || '') })),
        });
        if (promptLog.length > 10) promptLog.length = 10;
    }

    function getPromptLog() {
        return promptLog.slice();
    }

    function clearPromptLog() {
        promptLog.length = 0;
    }

    function setStatus(next) {
        status = { ...status, ...next };
        for (const fn of statusListeners) {
            try { fn(status); } catch { /* ignore */ }
        }
    }

    function onStatus(fn) {
        statusListeners.add(fn);
        fn(status);
        return () => statusListeners.delete(fn);
    }

    function stopAll(reason = 'Stopped by user') {
        if (activeAbort) {
            try { activeAbort.abort(reason); } catch { /* ignore */ }
            activeAbort = null;
        }
        invalidateChatCommitGuards();
        pendingCount = 0;
        setStatus({ state: 'idle', message: reason });
    }

    /**
     * Send Guard: awaited inside gameFrameworkInterceptor before ST builds the next turn's prompt.
     */
    async function waitForPendingClerk(timeoutMs = 30000) {
        if (pendingCount <= 0) return;
        setStatus({ state: 'holding_send', message: 'Waiting for Clerk to finish updating state...' });
        const timer = new Promise(resolve => setTimeout(resolve, Math.max(1000, timeoutMs)));
        await Promise.race([queueTail.catch(() => {}), timer]);
        if (pendingCount <= 0) setStatus({ state: 'idle', message: '' });
    }

    function enqueueClerkTurn({ msgIndex, swipe, reason = 'auto' }) {
        const ctx = getContext();
        const chatId = ctx?.chatId;
        if (!chatId) return Promise.resolve(null);

        pendingCount++;
        const run = async () => {
            const abort = new AbortController();
            activeAbort = abort;
            const canCommit = createChatCommitGuard(chatId, () => getContext()?.chatId, { signal: abort.signal });

            try {
                const config = getConfig();
                if (!config.enabled) return null;

                const chat = getContext()?.chat || [];
                const msg = chat[msgIndex];
                if (!msg || msg.is_user) return null;

                // Guard: skip empty or <think>-only assistant replies
                const visibleProse = stripThinkBlocks(msg.mes || '');
                if (!visibleProse) {
                    setStatus({ state: 'idle', message: 'Skipped empty/think-only reply' });
                    return null;
                }

                const targetSwipe = typeof swipe === 'number'
                    ? swipe
                    : (typeof msg.swipe_id === 'number' ? msg.swipe_id : 0);

                let allowedModules = null;
                if (typeof preparePostTurn === 'function' && reason === 'message_received') {
                    const prep = await preparePostTurn({
                        msgIndex,
                        latestAssistantText: visibleProse,
                        recentMessages: chat.slice(Math.max(0, msgIndex - 4), msgIndex),
                        signal: abort.signal,
                    });
                    chatCommitResult(canCommit, true);
                    if (prep?.shouldSkipClerk) {
                        setStatus({ state: 'idle', message: 'Clerk skipped (Decisions: no changes)', lastRunAt: Date.now(), lastError: null });
                        return { ok: true, skipped: true, summary: 'Clerk skipped (Decisions: no changes)', recorded: [] };
                    }
                    if (Array.isArray(prep?.triggeredClerkModules)) {
                        allowedModules = prep.triggeredClerkModules;
                    }
                }

                setStatus({ state: 'running', message: 'Clerk updating state...', lastError: null });

                const messages = buildClerkMessages({
                    config,
                    state: store.getAllState(),
                    recentMessages: chat.slice(Math.max(0, msgIndex - 4), msgIndex),
                    latestAssistantText: visibleProse,
                    userName: name1 || getContext()?.name1 || 'User',
                    allowedModules,
                });
                logPrompt(`clerk_turn (#${msgIndex})`, messages);

                const raw = chatCommitResult(
                    canCommit,
                    await sendLlmRequest({
                        profileId: config.workers?.defaultClerkProfileId || '',
                        messages,
                        maxTokens: config.workers?.maxTokens || 1200,
                        signal: abort.signal,
                    })
                );

                const parsed = parseClerkResponse(raw);
                if (!parsed.ok) {
                    const diag = classifyWorkerError(new Error(parsed.parseError || 'Parse error'), raw);
                    setStatus({ state: 'error', message: diag.message, lastError: diag.message });
                    console.warn('[GameFramework] Clerk parse error:', diag.kind, parsed.parseError, raw);
                    return { ok: false, error: diag.message, kind: diag.kind };
                }

                const updates = parsed.updates;
                const summary = parsed.summary || 'Updated state';
                const moduleIds = ['world', 'bonds', 'notebook', 'npcs', 'customTrackers', 'chatter', 'rpgSheet', 'economy', 'factions', 'classSystem'];
                const recorded = [];

                const trackerNotes = [];
                for (const mid of moduleIds) {
                    if (!config.modules?.[mid]) continue;
                    if (!updates[mid] || typeof updates[mid] !== 'object') continue;
                    let delta = updates[mid];
                    let notes = [];
                    if (mid === 'customTrackers') {
                        const cleaned = dropXpTrackerSpawns(delta);
                        delta = stampSpawnPolicy(cleaned.delta, config);
                        notes = [...cleaned.notes, ...previewTrackerNotes(store, delta, config)];
                        trackerNotes.push(...notes);
                    }
                    const entry = store.recordEntry(msgIndex, {
                        module: mid,
                        delta,
                        summary,
                        notes,
                        raw,
                        swipe: targetSwipe,
                        source: 'clerk',
                    });
                    if (entry) recorded.push(entry);
                }
                if (trackerNotes.length) console.info('[GameFramework] Custom trackers:', trackerNotes.join('; '));
                // Narrated Combat tracker (Combat module on, Narration style).
                if (isNarratedCombatOn(config) && updates.narratedCombat && typeof updates.narratedCombat === 'object'
                    && (!allowedModules || allowedModules.includes('narratedCombat'))) {
                    const entry = store.recordEntry(msgIndex, {
                        module: 'narratedCombat',
                        delta: updates.narratedCombat,
                        summary,
                        raw,
                        swipe: targetSwipe,
                        source: 'clerk',
                    });
                    if (entry) recorded.push(entry);
                }
                // Automatic narrative player card (RPG Sheet off): stored on the rpgSheet slice.
                if (!config.modules?.rpgSheet && isAutoPlayerCardOn(config) && updates.playerCard && typeof updates.playerCard === 'object') {
                    const entry = store.recordEntry(msgIndex, {
                        module: 'rpgSheet',
                        delta: { playerCard: updates.playerCard },
                        summary,
                        raw,
                        swipe: targetSwipe,
                        source: 'clerk',
                    });
                    if (entry) recorded.push(entry);
                }

                onReport?.({ updates, msgIndex, swipe: targetSwipe });

                // Compact old journal entries if needed and offload to gzip archive
                const compacted = store.compact();
                if (compacted.compacted > 0) {
                    uploadGzipArchive(chatId, compacted.archived).catch(() => {});
                }

                const statusMsg = trackerNotes.length ? `${summary} · Trackers: ${trackerNotes.join('; ')}` : summary;
                setStatus({ state: 'idle', message: statusMsg, lastRunAt: Date.now(), lastError: null });
                if (onStateChanged) onStateChanged({ reason, msgIndex, recorded });
                return { ok: true, summary, recorded };
            } catch (err) {
                if (err?.name === 'AbortError' || err?.code === 'CHAT_OWNERSHIP_LOST') {
                    setStatus({ state: 'idle', message: '' });
                    return null;
                }
                const diag = classifyWorkerError(err);
                setStatus({ state: 'error', message: diag.message, lastError: diag.message });
                console.error('[GameFramework] Clerk error:', diag.kind, err);
                return { ok: false, error: diag.message, kind: diag.kind };
            } finally {
                if (activeAbort === abort) activeAbort = null;
                pendingCount = Math.max(0, pendingCount - 1);
            }
        };

        queueTail = queueTail.then(run, run);
        return queueTail;
    }

    /**
     * One-click Analyze Card & Bootstrapper:
     * Hydrates active character card (non-destructive), inspects description/first_mes,
     * and returns a preview object for user confirmation.
     */
    async function analyzeCardAndBootstrap() {
        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId];
        if (!char) throw new Error('No active character selected.');

        let fullCard = char;
        if (char.avatar) {
            const hydrated = await hydrateCharacterCard(char.avatar).catch(() => null);
            if (hydrated) fullCard = hydrated;
        }

        const config = getConfig();
        const desc = String(fullCard.description || fullCard.data?.description || '').slice(0, 2500);
        const firstMes = String(fullCard.first_mes || fullCard.data?.first_mes || '').slice(0, 1500);
        const charBook = fullCard.data?.character_book?.entries?.length || 0;

        const messages = [
            {
                role: 'system',
                content: [
                    'You are the GameFramework Card Analyzer. Inspect the character card and return ONLY a valid JSON object:',
                    '{',
                    '  "recommendedBlueprint": "lite_rp|narrative_adventure|full_rpg|narrator_companion|scripted_game",',
                    '  "reason": "1 sentence why",',
                    '  "world": { "time": "Day 1, 09:00 AM", "location": "", "weather": "", "pc": { "outfit": "" }, "cast": [{ "name": "", "presence": "present", "outfit": "", "mood": "" }] },',
                    '  "npcs": [{ "name": "", "role": "", "appearance": "", "personality": "", "whereToFind": "" }]',
                    '}',
                ].join('\n'),
            },
            {
                role: 'user',
                content: `Character Name: ${fullCard.name}\nAttached Lorebook Entries: ${charBook}\n\nDescription:\n${desc}\n\nFirst Message:\n${firstMes}`,
            },
        ];

        logPrompt('analyze_card', messages);
        const raw = await sendLlmRequest({
            profileId: config.workers?.defaultClerkProfileId || '',
            messages,
            maxTokens: 1000,
        });
        const parsed = parseClerkResponse(raw);
        if (!parsed.ok) throw new Error(parsed.parseError || 'Failed to parse analyzer response');
        return {
            cardName: fullCard.name,
            lorebookEntries: charBook,
            ...parsed.updates,
        };
    }

    async function testWorkerConnection(profileId) {
        const config = getConfig();
        const pid = profileId !== undefined ? profileId : (config.workers?.defaultClerkProfileId || '');
        const messages = [
            { role: 'system', content: 'You are a connectivity test. Reply with exactly: OK' },
            { role: 'user', content: 'Reply with OK' },
        ];
        logPrompt('test_connection', messages);
        const t0 = Date.now();
        try {
            const raw = await sendLlmRequest({ profileId: pid, messages, maxTokens: 16 });
            const text = stripThinkBlocks(raw);
            if (!text) {
                const diag = classifyWorkerError(null, raw);
                return { ok: false, ms: Date.now() - t0, kind: diag.kind, message: diag.message };
            }
            return { ok: true, ms: Date.now() - t0, reply: text.slice(0, 60), message: `Connected (${Date.now() - t0}ms): "${text.slice(0, 40)}"` };
        } catch (err) {
            const diag = classifyWorkerError(err);
            return { ok: false, ms: Date.now() - t0, kind: diag.kind, message: diag.message };
        }
    }

    async function scanStoryForNpcs({ depth = 12, timeoutMs = 120000 } = {}) {
        const ctx = getContext();
        const chat = ctx?.chat || [];
        if (!chat.length) return { ok: false, created: 0, message: 'No messages in chat to scan.' };
        const config = getConfig();
        const npcAi = npcAiSchema(config, { nameHint: '' });
        const known = Object.values(store.getState('npcs')?.records || {})
            .flatMap(r => [r.name, ...(Array.isArray(r.aliases) ? r.aliases : [])])
            .filter(Boolean);
        const ignored = store.getState('npcs')?.ignoredNames || [];
        const slice = chat.slice(-Math.max(1, depth))
            .map(m => `${m.is_user ? (name1 || 'User') : (m.name || 'Narrator')}: ${stripThinkBlocks(m.mes || '').slice(0, 1200)}`)
            .join('\n\n');

        const messages = [
            {
                role: 'system',
                content: [
                    'You are the GameFramework NPC Scanner. Scan the recent story transcript for named, voiced, story-relevant NPCs not already in Known or Ignored lists.',
                    `Return ONLY valid JSON: { "create": [{ ${npcAi.createTemplate} }] }`,
                    'sex = biological sex; gender = gender identity (woman, man, non-binary, ...), inferred from pronouns and how the story refers to them.',
                    'List fields (goals, likes, flaws, ...) hold short entries; leave any field empty when the transcript does not show it.',
                    ...(npcAi.sectionGuide ? [`Section keys: ${npcAi.sectionGuide}.`] : []),
                ].join('\n'),
            },
            {
                role: 'user',
                content: `Known NPCs: ${known.join(', ') || 'None'}\nIgnored Names: ${ignored.join(', ') || 'None'}\n\nTranscript:\n${slice}`,
            },
        ];
        logPrompt(`scan_npcs (depth=${depth})`, messages);
        // A scan can stall (busy backend, generateRaw queued behind the main reply, reasoning model
        // that never closes). Abort after a bounded wait so the UI always comes back.
        const abort = new AbortController();
        let timer = null;
        let timedOut = false;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => {
                timedOut = true;
                abort.abort();
                reject(new Error(`NPC scan timed out after ${Math.round(timeoutMs / 1000)}s.`));
            }, Math.max(1000, timeoutMs));
        });
        let raw;
        try {
            raw = await Promise.race([
                sendLlmRequest({
                    profileId: config.workers?.defaultClerkProfileId || '',
                    messages,
                    // Each dossier is ~16 fields; 1400 tokens truncated the JSON once 2+ NPCs were found.
                    maxTokens: Math.max(3000, Number(config.workers?.maxTokens) || 0),
                    signal: abort.signal,
                }),
                timeout,
            ]);
        } catch (err) {
            if (timedOut) {
                return { ok: false, created: 0, message: `NPC scan timed out after ${Math.round(timeoutMs / 1000)}s. Check the Clerk connection profile.` };
            }
            const diag = classifyWorkerError(err);
            return { ok: false, created: 0, message: diag?.message || String(err?.message || err) };
        } finally {
            clearTimeout(timer);
        }
        const parsed = parseClerkResponse(raw);
        if (!parsed.ok) return { ok: false, created: 0, message: parsed.parseError };
        const toCreate = Array.isArray(parsed.updates?.create) ? parsed.updates.create : [];
        if (!toCreate.length) return { ok: true, created: 0, message: 'No new NPCs found.' };

        const msgIdx = Math.max(0, chat.length - 1);
        store.recordEntry(msgIdx, {
            module: 'npcs',
            delta: { create: toCreate },
            summary: `Scanned ${toCreate.length} new NPC(s)`,
            // Own source, so a scan doesn't replace the turn Clerk's NPC entry for this message (or an earlier scan's).
            source: 'scan',
            replace: false,
        });
        if (onStateChanged) onStateChanged({ reason: 'scan_npcs', msgIndex: msgIdx });
        return { ok: true, created: toCreate.length, message: `Added ${toCreate.length} NPC(s).` };
    }

    async function refreshNpcDossier(npcKey) {
        const ctx = getContext();
        const chat = ctx?.chat || [];
        const npcsState = store.getState('npcs');
        const rec = npcsState?.records?.[npcKey];
        if (!rec) return { ok: false, message: 'NPC not found.' };
        const config = getConfig();
        const npcAi = npcAiSchema(config);
        const emptySections = npcCardLayout(config, rec)
            .filter(e => e.storage === 'section' && e.aiUpdate && isEmptySectionValue(rec.sections?.[e.id]))
            .map(e => e.id);
        const slice = chat.slice(-10)
            .map(m => `${m.is_user ? (name1 || 'User') : (m.name || 'Narrator')}: ${stripThinkBlocks(m.mes || '').slice(0, 1000)}`)
            .join('\n\n');

        const messages = [
            {
                role: 'system',
                content: [
                    `You are the GameFramework NPC Dossier Refresher. Update ONLY these fields for the target NPC based on recent events: ${npcAi.updateFields.split('|').join(', ')}. Card sections are under "sections" in the dossier; address them by their key.`,
                    `Return ONLY valid JSON: { "update": [{ "key": "npc_key", "field": "${npcAi.updateFields}", "op": "~|+|-", "value": "..." }] }`,
                    ...(npcAi.sectionGuide ? [`Section keys: ${npcAi.sectionGuide}.`] : []),
                    ...(emptySections.length ? [`These card sections are EMPTY: ${emptySections.join(', ')}. Fill each one you can reasonably infer from the dossier (background, personality, notes, voice) or the transcript with { "field": "<key>", "op": "~", "value": ["short entry", "..."] } (1-4 entries). Skip only those with no basis at all.`] : []),
                ].join('\n'),
            },
            {
                role: 'user',
                content: `Target NPC Key: ${npcKey}\nCurrent Dossier:\n${JSON.stringify({ ...rec, history: undefined, formHistory: undefined })}\n\nRecent Transcript:\n${slice}`,
            },
        ];
        logPrompt(`refresh_npc (${rec.name})`, messages);
        const raw = await sendLlmRequest({
            profileId: config.workers?.defaultClerkProfileId || '',
            messages,
            maxTokens: emptySections.length ? 1800 : 900,
        });
        const parsed = parseClerkResponse(raw);
        if (!parsed.ok) return { ok: false, message: parsed.parseError };
        const updates = Array.isArray(parsed.updates?.update) ? parsed.updates.update : [];
        if (!updates.length) return { ok: true, updated: 0, message: `No updates needed for ${rec.name}.` };

        const msgIdx = Math.max(0, chat.length - 1);
        store.recordEntry(msgIdx, {
            module: 'npcs',
            delta: { update: updates.map(u => ({ ...u, key: npcKey })) },
            summary: `Refreshed dossier for ${rec.name}`,
            // Don't replace the turn Clerk's NPC entry for this message, or an earlier refresh.
            source: 'dossier',
            replace: false,
        });
        if (onStateChanged) onStateChanged({ reason: 'refresh_npc', msgIndex: msgIdx });
        return { ok: true, updated: updates.length, message: `Refreshed ${updates.length} field(s) for ${rec.name}.` };
    }

    return {
        enqueueClerkTurn,
        waitForPendingClerk,
        stopAll,
        onStatus,
        getStatus: () => status,
        getPromptLog,
        clearPromptLog,
        testWorkerConnection,
        scanStoryForNpcs,
        refreshNpcDossier,
        analyzeCardAndBootstrap,
        logPrompt,
    };
}
