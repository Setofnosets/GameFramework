/**
 * Opt-In Secondary Lewd Combat Engine:
 * - Deterministic seeded PRNG (Stamina 1-6, Arousal 0-max, Poise 0-max)
 * - Postures (lead / follow / switch), modes (duel / group / free-for-all)
 * - [LEWD] Profiles (anatomy is NEVER inferred from gender; defaults to [])
 * - Live Pair Engagement state (act, actIntensity, bindings, pairStance)
 * - Hard consent rails (hard limits enforced unconditionally + idempotent Safe Word / Stop)
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import { createSeededRng, hashSeed } from '../dice/dice.js';

export const LEWD_POSTURES = {
    lead: { accuracy: 2, arousal: 2, poiseDefense: -2, poiseRegen: 0 },
    follow: { accuracy: -1, arousal: -1, poiseDefense: 2, poiseRegen: 3 },
    switch: { accuracy: 0, arousal: 0, poiseDefense: 0, poiseRegen: 1 },
};

export const LEWD_TECHNIQUES = [
    {
        id: 'kiss',
        name: 'Deep Kiss',
        category: 'technique',
        targetMode: 'pair',
        tags: ['intimate', 'oral'],
        arousal: 14,
        poiseDmg: 8,
        setsPairAct: 'kissing',
        description: 'Draw a partner in for a lingering, breathless kiss.',
        effect: '+14 Arousal, -8 Poise, sets pair act: kissing.',
    },
    {
        id: 'tease',
        name: 'Sensual Tease',
        category: 'technique',
        targetMode: 'single',
        tags: ['tease'],
        arousal: 12,
        poiseDmg: 12,
        description: 'Build anticipation with deliberate, tantalizing distance and touch.',
        effect: '+12 Arousal, -12 Poise.',
    },
    {
        id: 'caress',
        name: 'Caress',
        category: 'technique',
        targetMode: 'single',
        tags: ['manual'],
        arousal: 15,
        poiseDmg: 6,
        description: 'Trace sensitive lines with slow, attentive hands.',
        effect: '+15 Arousal, -6 Poise.',
    },
    {
        id: 'manual',
        name: 'Manual Stimulation',
        category: 'technique',
        targetMode: 'pair',
        tags: ['manual'],
        arousal: 22,
        poiseDmg: 10,
        setsPairAct: 'manual',
        description: 'Focused, rhythmic manual attention.',
        effect: '+22 Arousal, -10 Poise, sets pair act: manual.',
    },
    {
        id: 'oral',
        name: 'Oral Technique',
        category: 'technique',
        targetMode: 'pair',
        tags: ['oral'],
        arousal: 26,
        poiseDmg: 12,
        setsPairAct: 'oral',
        description: 'Devoted oral focus that steadily erodes composure.',
        effect: '+26 Arousal, -12 Poise, sets pair act: oral.',
    },
    {
        id: 'penetrate',
        name: 'Intimate Penetration',
        category: 'technique',
        targetMode: 'pair',
        tags: ['penetration'],
        arousal: 30,
        poiseDmg: 14,
        requiredAnatomy: { actor: ['cock', 'strap-on'] },
        setsPairAct: 'penetration',
        description: 'Direct intimate penetration requiring explicit actor anatomy.',
        effect: '+30 Arousal, -14 Poise, sets pair act: penetration.',
    },
    {
        id: 'bind',
        name: 'Restrain / Bind',
        category: 'hold',
        targetMode: 'pair',
        tags: ['bondage'],
        arousal: 10,
        poiseDmg: 22,
        setsBindings: 'restraints',
        description: 'Secure a partner with consensual restraints.',
        effect: '+10 Arousal, -22 Poise, applies bindings (3 rounds).',
    },
    {
        id: 'recover',
        name: 'Catch Breath',
        category: 'stance',
        targetMode: 'self',
        tags: ['self'],
        selfPoise: 18,
        description: 'Center your breathing and steady your composure.',
        effect: 'Restore +18 Poise and clear Overwhelmed.',
    },
    {
        id: 'deepen',
        name: 'Deepen Tempo',
        category: 'technique',
        targetMode: 'pair',
        tags: ['intimate'],
        arousal: 20,
        poiseDmg: 12,
        requiresPairAct: true,
        isDynamicFollowUp: true,
        description: 'Intensify the active paired act with a stronger rhythm.',
        effect: 'Requires active pair act. +20 Arousal, -12 Poise, +1 Act Intensity.',
    },
    {
        id: 'withdraw',
        name: 'Pull Back / Reset',
        category: 'stance',
        targetMode: 'pair',
        tags: ['self'],
        selfPoise: 10,
        requiresPairAct: true,
        clearsPairAct: true,
        isDynamicFollowUp: true,
        description: 'Break the current paired act to reset distance and composure.',
        effect: 'Requires active pair act. Clears pair act, +10 self Poise.',
    },
    {
        id: 'tighten_bindings',
        name: 'Tighten Bindings',
        category: 'hold',
        targetMode: 'pair',
        tags: ['bondage'],
        arousal: 14,
        poiseDmg: 16,
        requiresBindings: true,
        tightensBindings: true,
        isDynamicFollowUp: true,
        description: 'Cinches existing restraints tighter to heighten tension.',
        effect: 'Requires active bindings. +14 Arousal, -16 Poise, +1 Binding Intensity & +2 rounds.',
    },
    {
        id: 'counter_turn',
        name: 'Reversal Counter',
        category: 'counter',
        targetMode: 'single',
        tags: ['counter'],
        arousal: 16,
        poiseDmg: 16,
        description: 'Turn a partner’s momentum against them to reclaim initiative.',
        effect: '+16 Arousal, -16 Poise, +6 self Poise.',
        bonusSelfPoise: 6,
    },
    {
        id: 'command_focus',
        name: 'Commanding Directive',
        category: 'command',
        targetMode: 'single',
        tags: ['verbal', 'dominance'],
        arousal: 14,
        poiseDmg: 18,
        description: 'Issue a firm, intoxicating directive that tests their poise.',
        effect: '+14 Arousal, -18 Poise.',
    },
    {
        id: 'aura_allure',
        name: 'Radiant Allure',
        category: 'technique',
        targetMode: 'aura',
        tags: ['tease'],
        arousal: 10,
        poiseDmg: 8,
        description: 'Captivate everyone present with an effortless display of confidence.',
        effect: 'Group aura: +10 Arousal, -8 Poise to all other active participants.',
    },
    {
        id: 'yielding_grace',
        name: 'Yielding Grace',
        category: 'submit',
        targetMode: 'self',
        tags: ['submission'],
        selfPoise: 12,
        description: 'Adopt a receptive, yielding rhythm that eases tension.',
        effect: 'Switch posture to Follow and restore +12 Poise.',
        setsPosture: 'follow',
    },
    {
        id: 'crescendo_finisher',
        name: 'Crescendo Finisher',
        category: 'finisher',
        targetMode: 'pair',
        tags: ['intimate', 'finisher'],
        arousal: 36,
        poiseDmg: 18,
        description: 'Bring an overwhelmed or highly aroused partner over the edge.',
        effect: 'Requires target Overwhelmed or >=60% Arousal. +36 Arousal, -18 Poise.',
    },
];

function normalizeStringList(list) {
    if (!Array.isArray(list)) return [];
    return [...new Set(list.map(x => String(x || '').trim()).filter(Boolean))];
}

/**
 * Normalizes a participant's [LEWD] profile.
 * Anatomy is NEVER inferred from gender; defaults to [] unless explicitly provided.
 */
export function normalizeLewdProfile(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
        anatomy: normalizeStringList(src.anatomy),
        sensitivities: normalizeStringList(src.sensitivities),
        kinks: normalizeStringList(src.kinks),
        likes: normalizeStringList(src.likes),
        dislikes: normalizeStringList(src.dislikes),
        traits: normalizeStringList(src.traits),
    };
}

function normalizeParticipant(p, index = 0) {
    return {
        id: String(p.id || `lp_${index}`),
        name: String(p.name || `Partner ${index + 1}`),
        control: p.control || (index === 0 ? 'player' : 'ai'),
        posture: LEWD_POSTURES[p.posture] ? p.posture : 'switch',
        stamina: Math.min(6, Math.max(1, Number(p.stamina ?? 3))),
        maxStamina: Math.min(6, Math.max(1, Number(p.maxStamina ?? p.stamina ?? 3))),
        arousal: Math.max(0, Number(p.arousal ?? 0)),
        maxArousal: Math.max(20, Number(p.maxArousal ?? 100)),
        poise: Math.max(0, Number(p.poise ?? 50)),
        maxPoise: Math.max(10, Number(p.maxPoise ?? 50)),
        hardLimits: normalizeStringList(p.hardLimits),
        profile: normalizeLewdProfile(p.profile),
        overwhelmed: Boolean(p.overwhelmed),
        atMercy: Boolean(p.atMercy),
        submitted: Boolean(p.submitted),
        surrendered: Boolean(p.surrendered),
        spectator: Boolean(p.spectator),
    };
}

export function getPairKey(aId, bId) {
    return [String(aId), String(bId)].sort().join('::');
}

function findPair(board, aId, bId) {
    if (!aId || !bId || !Array.isArray(board?.pairs)) return null;
    const key = getPairKey(aId, bId);
    return board.pairs.find(p => p.pairKey === key) || null;
}

function upsertPair(board, aId, bId) {
    if (!Array.isArray(board.pairs)) board.pairs = [];
    const key = getPairKey(aId, bId);
    let pair = board.pairs.find(p => p.pairKey === key);
    if (!pair) {
        pair = {
            pairKey: key,
            aId: String(aId),
            bId: String(bId),
            act: null,
            actIntensity: 0,
            bindings: null,
            pairStance: 'neutral',
        };
        board.pairs.push(pair);
    }
    return pair;
}

export function isBlockedByLimits(technique, actor, target) {
    const limits = new Set([
        ...(actor?.hardLimits || []),
        ...(target?.hardLimits || []),
    ].map(x => String(x).toLowerCase()));
    return (technique.tags || []).some(t => limits.has(t.toLowerCase()));
}

function hasRequiredAnatomy(technique, actor, target) {
    const req = technique?.requiredAnatomy;
    if (!req) return true;
    const actorAnatomy = new Set((actor?.profile?.anatomy || []).map(x => String(x).toLowerCase()));
    const targetAnatomy = new Set((target?.profile?.anatomy || []).map(x => String(x).toLowerCase()));

    if (Array.isArray(req)) {
        if (req.length === 0) return true;
        return req.some(a => actorAnatomy.has(String(a).toLowerCase()));
    }
    if (typeof req === 'object') {
        if (Array.isArray(req.actor) && req.actor.length > 0) {
            if (!req.actor.some(a => actorAnatomy.has(String(a).toLowerCase()))) return false;
        }
        if (Array.isArray(req.target) && req.target.length > 0) {
            if (!target || !req.target.some(a => targetAnatomy.has(String(a).toLowerCase()))) return false;
        }
    }
    return true;
}

function getAllTechniques(board) {
    const custom = Array.isArray(board?.customTechniques) ? board.customTechniques : [];
    return [...LEWD_TECHNIQUES, ...custom];
}

export function createLewdEncounter({
    mode = 'duel',
    participants = [],
    seed = 'lewd_1',
    triggerMode = 'competitions',
    controlMode = 'auto',
    customTechniques = [],
} = {}) {
    const norm = participants.map((p, i) => normalizeParticipant(p, i));

    return {
        format: 'gf-lewd-combat',
        mode,
        triggerMode,
        controlMode,
        round: 1,
        seed: String(seed),
        rngState: hashSeed(seed),
        participants: norm,
        pairs: [],
        customTechniques: Array.isArray(customTechniques) ? deepClone(customTechniques) : [],
        proseLog: [],
        log: [`Intimate contest started (${mode}, Round 1).`],
        finished: false,
        outcome: null,
        safeWordTriggered: false,
    };
}

export function listLegalLewdActions(board, actorId, targetId = null) {
    const actor = board.participants.find(p => p.id === actorId);
    const target = targetId ? board.participants.find(p => p.id === targetId) : null;
    if (!actor || actor.atMercy || actor.spectator) return [];

    const pair = target ? findPair(board, actor.id, target.id) : null;

    return getAllTechniques(board).filter(t => {
        if (isBlockedByLimits(t, actor, target)) return false;
        if (!hasRequiredAnatomy(t, actor, target)) return false;

        if (t.requiresPairAct) {
            if (!pair || !pair.act) return false;
            if (typeof t.requiresPairAct === 'string' && pair.act !== t.requiresPairAct) return false;
            if (Array.isArray(t.requiresPairAct) && !t.requiresPairAct.includes(pair.act)) return false;
        }

        if (t.requiresBindings) {
            if (!pair || !pair.bindings?.active) return false;
        }

        if (t.category === 'finisher' && target) {
            const highArousal = target.arousal >= Math.floor(target.maxArousal * 0.6);
            if (!target.overwhelmed && !highArousal) return false;
        }

        return true;
    });
}

export function executeLewdAction(prevBoard, { actorId, targetId, techniqueId, posture } = {}) {
    const board = deepClone(prevBoard);
    if (board.finished) return { board, ok: false, reason: 'Encounter already finished' };

    const actor = board.participants.find(p => p.id === actorId);
    if (!actor || actor.atMercy || actor.spectator) return { board, ok: false, reason: 'Actor unavailable' };

    if (posture && LEWD_POSTURES[posture]) {
        actor.posture = posture;
    }

    const tech = getAllTechniques(board).find(t => t.id === techniqueId);
    if (!tech) return { board, ok: false, reason: 'Unknown technique' };

    const isSelf = tech.targetMode === 'self' || (Boolean(tech.selfPoise) && !tech.requiresPairAct);
    const isAura = tech.targetMode === 'aura' || tech.targetMode === 'group';

    let targets = [];
    if (isSelf) {
        targets = [actor];
    } else if (isAura) {
        targets = board.participants.filter(p => p.id !== actor.id && !p.atMercy && !p.spectator);
    } else {
        const single = board.participants.find(p => p.id === targetId && p.id !== actor.id && !p.spectator);
        if (single) targets = [single];
    }

    if (targets.length === 0) return { board, ok: false, reason: 'Invalid target' };

    for (const target of targets) {
        if (isBlockedByLimits(tech, actor, target)) {
            return { board, ok: false, reason: `Blocked by hard consent limit (${tech.name})` };
        }
        if (!hasRequiredAnatomy(tech, actor, target)) {
            return { board, ok: false, reason: `Missing required anatomy for ${tech.name}` };
        }
    }

    const primaryTarget = targets[0];
    const existingPair = !isSelf && !isAura ? findPair(board, actor.id, primaryTarget.id) : null;

    if (tech.requiresPairAct && (!existingPair || !existingPair.act)) {
        return { board, ok: false, reason: `${tech.name} requires an active pair act` };
    }
    if (tech.requiresBindings && (!existingPair || !existingPair.bindings?.active)) {
        return { board, ok: false, reason: `${tech.name} requires active bindings` };
    }
    if (tech.category === 'finisher' && !isSelf) {
        const highArousal = primaryTarget.arousal >= Math.floor(primaryTarget.maxArousal * 0.6);
        if (!primaryTarget.overwhelmed && !highArousal) {
            return { board, ok: false, reason: `${tech.name} requires target Overwhelmed or >=60% Arousal` };
        }
    }

    const rng = createSeededRng(board.rngState);
    const variance = rng.nextInt(-3, 5);
    board.rngState = rng.getState();

    // Handle self-poise / withdraw
    if (tech.clearsPairAct && existingPair) {
        const prevAct = existingPair.act;
        existingPair.act = null;
        existingPair.actIntensity = 0;
        existingPair.pairStance = 'neutral';
        actor.poise = Math.min(actor.maxPoise, actor.poise + (tech.selfPoise || 10));
        actor.overwhelmed = false;
        board.log.push(`${actor.name} pulled back from ${prevAct} with ${primaryTarget.name} (+${tech.selfPoise || 10} Poise).`);
        return { board, ok: true };
    }

    if (isSelf) {
        if (tech.setsPosture && LEWD_POSTURES[tech.setsPosture]) {
            actor.posture = tech.setsPosture;
        }
        const gain = tech.selfPoise || 12;
        actor.poise = Math.min(actor.maxPoise, actor.poise + gain);
        actor.overwhelmed = false;
        board.log.push(`${actor.name} used ${tech.name} (+${gain} Poise).`);
        return { board, ok: true };
    }

    const aMod = LEWD_POSTURES[actor.posture] || LEWD_POSTURES.switch;
    if (tech.bonusSelfPoise) {
        actor.poise = Math.min(actor.maxPoise, actor.poise + tech.bonusSelfPoise);
        if (actor.poise > 0) actor.overwhelmed = false;
    }

    for (const target of targets) {
        const tMod = LEWD_POSTURES[target.posture] || LEWD_POSTURES.switch;
        const targetPrefs = new Set([
            ...(target.profile?.sensitivities || []),
            ...(target.profile?.kinks || []),
        ].map(x => String(x).toLowerCase()));
        const prefBonus = (tech.tags || []).some(tag => targetPrefs.has(String(tag).toLowerCase())) ? 4 : 0;

        let intensityBonus = 0;
        if (!isAura) {
            const pair = upsertPair(board, actor.id, target.id);
            if (tech.setsPairAct) {
                pair.act = tech.setsPairAct;
                pair.actIntensity = Math.max(1, pair.actIntensity || 1);
                pair.pairStance = actor.posture;
            } else if (tech.id === 'deepen' && pair.act) {
                pair.actIntensity = Math.min(5, (pair.actIntensity || 1) + 1);
                intensityBonus = pair.actIntensity * 2;
            }
            if (tech.setsBindings) {
                pair.bindings = {
                    active: true,
                    type: typeof tech.setsBindings === 'string' ? tech.setsBindings : 'restraints',
                    intensity: 1,
                    turnsRemaining: 3,
                };
            } else if (tech.tightensBindings && pair.bindings?.active) {
                pair.bindings.intensity = Math.min(5, (pair.bindings.intensity || 1) + 1);
                pair.bindings.turnsRemaining = Math.min(6, (pair.bindings.turnsRemaining || 1) + 2);
                intensityBonus += pair.bindings.intensity * 2;
            }
        }

        const arousalGain = Math.max(
            4,
            (tech.arousal || 10) + aMod.arousal + variance + prefBonus + intensityBonus + (target.overwhelmed ? 8 : 0)
        );
        const poiseDmg = Math.max(2, (tech.poiseDmg || 6) - tMod.poiseDefense);

        target.arousal += arousalGain;
        target.poise = Math.max(0, target.poise - poiseDmg);
        if (target.poise === 0 && !target.overwhelmed) {
            target.overwhelmed = true;
            board.log.push(`${target.name} is overwhelmed (Poise broken)!`);
        }

        board.log.push(`${actor.name} used ${tech.name} on ${target.name} (+${arousalGain} Arousal, -${poiseDmg} Poise).`);

        if (target.arousal >= target.maxArousal) {
            target.arousal = 0;
            target.stamina = Math.max(0, target.stamina - 1);
            board.log.push(`${target.name} reached climax! (-1 Stamina → ${target.stamina}/${target.maxStamina})`);
            if (target.stamina <= 0) {
                target.atMercy = true;
                board.finished = true;
                board.outcome = 'mercy';
                board.log.push(`${target.name} is at mercy. Contest concluded.`);
            }
        }
    }

    return { board, ok: true };
}

/**
 * Deterministic seeded AI opponent turn selector respecting hard limits, postures, and pair state.
 */
export function chooseLewdAiAction(board, actorId) {
    if (!board || board.finished) return null;
    const actor = board.participants.find(p => p.id === actorId);
    if (!actor || actor.atMercy || actor.spectator) return null;

    const candidates = board.participants.filter(p => p.id !== actor.id && !p.atMercy && !p.spectator);
    if (candidates.length === 0) return null;

    const rng = createSeededRng(hashSeed(`${board.rngState}:${actor.id}:${board.round}`));

    // Prefer an active pair partner if available
    const activePair = (board.pairs || []).find(p =>
        (p.aId === actor.id || p.bId === actor.id) && (p.act || p.bindings?.active)
    );
    let target = null;
    if (activePair) {
        const partnerId = activePair.aId === actor.id ? activePair.bId : activePair.aId;
        target = candidates.find(c => c.id === partnerId) || null;
    }
    if (!target) {
        target = candidates[rng.nextInt(0, candidates.length - 1)];
    }

    const legal = listLegalLewdActions(board, actor.id, target.id);
    if (legal.length === 0) return null;

    const lowPoise = actor.poise <= Math.floor(actor.maxPoise * 0.3);

    const scored = legal.map(t => {
        let score = (t.arousal || 0) + (t.poiseDmg || 0) * 0.5;
        if (lowPoise && t.selfPoise) score += 45;
        if (actor.posture === 'lead' && (t.category === 'finisher' || t.category === 'command' || t.id === 'deepen')) {
            score += 18;
        }
        if (actor.posture === 'follow' && (t.category === 'counter' || t.selfPoise)) {
            score += 14;
        }
        if (t.id === 'deepen' && activePair?.act) score += 16;
        if (t.id === 'tighten_bindings' && activePair?.bindings?.active) score += 14;
        if (t.id === 'withdraw' && !lowPoise) score -= 25;
        score += rng.nextInt(0, 8);
        return { tech: t, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const chosen = scored[0].tech;

    return {
        actorId: actor.id,
        targetId: chosen.targetMode === 'self' ? actor.id : target.id,
        techniqueId: chosen.id,
        posture: actor.posture,
    };
}

/**
 * Increments round, applies posture poiseRegen, and ticks active bindings.
 */
export function advanceLewdRound(prevBoard) {
    const board = deepClone(prevBoard);
    if (board.finished) return { board, ok: true };

    board.round = Number(board.round || 1) + 1;

    for (const p of board.participants) {
        if (p.atMercy || p.spectator) continue;
        const mod = LEWD_POSTURES[p.posture] || LEWD_POSTURES.switch;
        if (mod.poiseRegen > 0) {
            p.poise = Math.min(p.maxPoise, p.poise + mod.poiseRegen);
            if (p.poise > 0) p.overwhelmed = false;
        }
    }

    for (const pair of (board.pairs || [])) {
        if (pair.bindings?.active) {
            pair.bindings.turnsRemaining = Number(pair.bindings.turnsRemaining || 1) - 1;
            if (pair.bindings.turnsRemaining <= 0) {
                pair.bindings = null;
                board.log.push(`Bindings between ${pair.aId} and ${pair.bId} loosened.`);
            }
        }
    }

    board.log.push(`--- Round ${board.round} ---`);
    return { board, ok: true };
}

/**
 * Consensual in-scene submission (distinct from surrender and Safe Word).
 */
export function submitLewdEncounter(prevBoard, actorId) {
    const board = deepClone(prevBoard);
    if (board.finished) return { board, ok: false, reason: 'Encounter already finished' };
    const actor = board.participants.find(p => p.id === actorId);
    if (!actor) return { board, ok: false, reason: 'Actor not found' };

    actor.submitted = true;
    actor.atMercy = true;
    board.finished = true;
    board.outcome = 'submitted';
    board.log.push(`${actor.name} consensually submitted. Contest concluded.`);
    return { board, ok: true };
}

/**
 * Concede / surrender the contest cleanly.
 */
export function surrenderLewdEncounter(prevBoard, actorId) {
    const board = deepClone(prevBoard);
    if (board.finished) return { board, ok: false, reason: 'Encounter already finished' };
    const actor = board.participants.find(p => p.id === actorId);
    if (!actor) return { board, ok: false, reason: 'Actor not found' };

    actor.surrendered = true;
    board.finished = true;
    board.outcome = 'surrendered';
    board.log.push(`${actor.name} surrendered the contest. Scene concluded.`);
    return { board, ok: true };
}

/**
 * Adds a participant mid-scene (active joiner or spectator).
 */
export function addLewdParticipant(prevBoard, participant = {}) {
    const board = deepClone(prevBoard);
    const norm = normalizeParticipant(participant, board.participants.length);
    if (board.participants.some(p => p.id === norm.id)) {
        return { board, ok: false, reason: `Participant ${norm.id} already present` };
    }
    board.participants.push(norm);
    board.log.push(`${norm.name} joined the scene${norm.spectator ? ' as a spectator' : ''}.`);
    return { board, ok: true, participant: norm };
}

/**
 * Enforces triggerMode ('competitions' requires isContest === true) and post-encounter cooldown latch.
 */
export function canTriggerLewdTool({ triggerMode = 'competitions', isContest = false, cooldownTurnsRemaining = 0 } = {}) {
    if (Number(cooldownTurnsRemaining) > 0) {
        return { allowed: false, reason: `Cooldown active (${cooldownTurnsRemaining} turns remaining)` };
    }
    const mode = String(triggerMode || 'competitions').toLowerCase();
    if (mode === 'off' || mode === 'disabled') {
        return { allowed: false, reason: 'Lewd combat trigger mode is disabled' };
    }
    if (mode === 'competitions' && isContest !== true) {
        return { allowed: false, reason: 'Competitions mode requires isContest === true' };
    }
    return { allowed: true, reason: 'Allowed' };
}

/**
 * Idempotent immediate consent stop (Safe Word / Stop).
 */
export function triggerSafeWord(prevBoard, reason = 'Safe word / Stop invoked') {
    const board = deepClone(prevBoard);
    if (board.finished && board.safeWordTriggered) return { board, ok: true };
    board.finished = true;
    board.safeWordTriggered = true;
    board.outcome = 'stopped';
    board.log.push(`[STOP] ${reason}. Scene ended safely with neutral handoff.`);
    return { board, ok: true };
}
