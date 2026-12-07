/**
 * Host-layer Lewd Combat Prose Narration & Custom Technique AI Compiler.
 * Uses dynamic import of `./st.js` so offline/test environments fall back cleanly.
 */

const MAX_PROSE_LOG = 50;

function slugify(str) {
    return String(str || 'custom_tech')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'custom_tech';
}

async function trySendLlm({ profileId = '', messages = [], maxTokens = 800 }) {
    try {
        const st = await import('./st.js');
        if (typeof st.sendLlmRequest !== 'function') return null;
        return await st.sendLlmRequest({ profileId, messages, maxTokens });
    } catch {
        return null;
    }
}

function appendProseEntry(board, entry) {
    if (!board || typeof board !== 'object') return [entry];
    if (!Array.isArray(board.proseLog)) board.proseLog = [];
    board.proseLog.push(entry);
    if (board.proseLog.length > MAX_PROSE_LOG) {
        board.proseLog.splice(0, board.proseLog.length - MAX_PROSE_LOG);
    }
    return board.proseLog;
}

/**
 * Generates and appends a prose beat for a lewd combat exchange.
 * Supports proseMode: 'per-exchange' | 'per-round' | 'climax-only' | 'off'
 * and fadeToBlack suppression, with offline fallback.
 */
export async function narrateLewdBeat({
    board,
    exchangeSummary = '',
    proseMode = 'per-exchange',
    fadeToBlack = false,
    profileId = '',
    maxTokens = 800,
    isRoundEnd = false,
    isClimax = false,
} = {}) {
    const mode = String(proseMode || 'per-exchange').toLowerCase();
    if (mode === 'off') {
        return { text: '', skipped: true, reason: 'proseMode is off', proseLog: board?.proseLog || [] };
    }
    if (mode === 'per-round' && !isRoundEnd) {
        return { text: '', skipped: true, reason: 'waiting for round end', proseLog: board?.proseLog || [] };
    }
    if (mode === 'climax-only' && !isClimax) {
        return { text: '', skipped: true, reason: 'waiting for climax', proseLog: board?.proseLog || [] };
    }

    const round = Number(board?.round || 1);
    const summary = String(exchangeSummary || board?.log?.slice(-2).join(' ') || 'An intimate exchange unfolds.').trim();

    if (fadeToBlack) {
        const text = `[Round ${round} — Fade to Black] The moment softens behind a discreet curtain as ${summary}`;
        const entry = { round, mode, fadeToBlack: true, text, ts: Date.now() };
        const proseLog = appendProseEntry(board, entry);
        return { text, skipped: false, fadeToBlack: true, fallback: true, proseLog };
    }

    const participantsSummary = (board?.participants || [])
        .map(p => `${p.name} (Posture: ${p.posture}, Arousal: ${p.arousal}/${p.maxArousal}, Poise: ${p.poise}/${p.maxPoise})`)
        .join('; ');

    const systemPrompt = [
        'You are narrating a brief, tasteful, consensual romantic/intimate contest beat.',
        'Respect all participant hard limits unconditionally. Keep it vivid, concise (2-4 sentences), and grounded in the exchange summary.',
    ].join(' ');

    const userPrompt = [
        `Round ${round}.`,
        participantsSummary ? `Participants: ${participantsSummary}.` : '',
        `Exchange: ${summary}`,
        'Write the narrative beat now.',
    ].filter(Boolean).join('\n');

    const llmText = await trySendLlm({
        profileId,
        maxTokens,
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
        ],
    });

    const usedFallback = !llmText || !String(llmText).trim();
    const text = usedFallback
        ? `[Round ${round}] ${summary}`
        : String(llmText).trim();

    const entry = { round, mode, fadeToBlack: false, text, fallback: usedFallback, ts: Date.now() };
    const proseLog = appendProseEntry(board, entry);

    return { text, skipped: false, fadeToBlack: false, fallback: usedFallback, proseLog };
}

/**
 * Compiles a custom lewd combat technique JSON using AI with a deterministic offline fallback.
 */
export async function compileLewdTechniqueWithAi({
    name = 'Custom Technique',
    description = '',
    profileId = '',
    maxTokens = 1500,
} = {}) {
    const cleanName = String(name || 'Custom Technique').trim();
    const cleanDesc = String(description || 'A bespoke intimate technique.').trim();
    const fallbackId = `custom_${slugify(cleanName)}`;

    const fallbackTech = {
        id: fallbackId,
        name: cleanName,
        category: 'technique',
        targetMode: 'pair',
        tags: ['intimate', 'custom'],
        arousal: 16,
        poiseDmg: 10,
        description: cleanDesc,
        effect: '+16 Arousal, -10 Poise.',
    };

    const systemPrompt = [
        'Return ONLY a single valid JSON object for a lewd combat technique with keys:',
        'id (string), name (string), category ("stance"|"hold"|"counter"|"finisher"|"command"|"submit"|"technique"),',
        'targetMode ("single"|"pair"|"group"|"aura"|"self"), tags (string[]), arousal (number 6-32), poiseDmg (number 4-24), description (string), effect (string).',
    ].join(' ');

    const raw = await trySendLlm({
        profileId,
        maxTokens,
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: `Name: ${cleanName}\nDescription: ${cleanDesc}` },
        ],
    });

    if (!raw) {
        return { technique: fallbackTech, fallback: true };
    }

    try {
        const match = String(raw).match(/\{[\s\S]*\}/);
        const parsed = JSON.parse(match ? match[0] : raw);
        const validCategories = ['stance', 'hold', 'counter', 'finisher', 'command', 'submit', 'technique'];
        const validTargetModes = ['single', 'pair', 'group', 'aura', 'self'];

        const technique = {
            id: slugify(parsed.id || fallbackId),
            name: String(parsed.name || cleanName).trim(),
            category: validCategories.includes(parsed.category) ? parsed.category : 'technique',
            targetMode: validTargetModes.includes(parsed.targetMode) ? parsed.targetMode : 'pair',
            tags: Array.isArray(parsed.tags) && parsed.tags.length > 0
                ? parsed.tags.map(t => String(t).trim()).filter(Boolean)
                : ['intimate', 'custom'],
            arousal: Math.min(36, Math.max(4, Number(parsed.arousal ?? 16))),
            poiseDmg: Math.min(24, Math.max(2, Number(parsed.poiseDmg ?? 10))),
            description: String(parsed.description || cleanDesc).trim(),
            effect: String(parsed.effect || `+${Number(parsed.arousal ?? 16)} Arousal, -${Number(parsed.poiseDmg ?? 10)} Poise.`).trim(),
        };
        return { technique, fallback: false };
    } catch {
        return { technique: fallbackTech, fallback: true };
    }
}
