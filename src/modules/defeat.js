/**
 * Defeat State: keeps a loss in force across replies.
 *
 *   decided   -> the consequence must be put on the page (until a check confirms it, or 3 replies)
 *   aftermath -> the story lives with it (until the story earns an exit, or the reply limit)
 *   ended     -> a final outcome was shown: the character's story is over until the player continues it
 *
 * Event-sourced like every module, so swiping the reply that caused a defeat undoes it.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';

export const DEFEAT_TRIGGERS = {
    hp: 'Party out of the fight',
    surrender: 'Surrender',
    fight: 'Lost fight',
    story: 'Defeat in the story',
    manual: 'Declared by you',
};

export const DEFEAT_PHASES = { decided: 'Decided', aftermath: 'Aftermath', ended: 'Story ended' };

/** Replies without a confirmation before a decided defeat moves on by itself. */
const MAX_DECIDED_REPLIES = 3;
/** Replies the story check stays quiet for, so it does not re-open what was just closed. */
const MUTE_AFTER_CANCEL = 4;
const MUTE_AFTER_RELEASE = 2;
const MAX_OUTCOMES = 12;

export const DEFAULT_DEFEAT_CONFIG = {
    triggers: { hp: true, surrender: true, story: true },
    threshold: 0.75, // certainty the story check needs
    requireStakes: true, // dice and combat tools must say what a loss costs
    minAftermathReplies: 2,
    maxAftermathReplies: 12, // 0 = no limit
};

export function resolveDefeatConfig(config) {
    const raw = config?.defeat || {};
    return { ...DEFAULT_DEFEAT_CONFIG, ...raw, triggers: { ...DEFAULT_DEFEAT_CONFIG.triggers, ...(raw.triggers || {}) } };
}

export const isDefeatOn = (config) => Boolean(config?.modules?.defeat);
export const areStakesRequired = (config) => isDefeatOn(config) && resolveDefeatConfig(config).requireStakes !== false;

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const slug = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_|_$/g, '');

/** Cleans an outcome list; ids are unique and stay stable for a kept label. */
export function normalizeOutcomes(list) {
    const seen = new Set();
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
        const label = clip(raw?.label, 40);
        if (!label || out.length >= MAX_OUTCOMES) continue;
        const id = slug(raw.id || label) || `outcome_${out.length + 1}`;
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({ id, label, description: clip(raw.description, 240), final: raw.final === true, enabled: raw.enabled !== false });
    }
    return out;
}

const OUTCOME_SETS = {
    gentle: [
        ['Embarrassed', 'It happens in front of people whose opinion matters, and word gets around.'],
        ['In debt', 'Someone covers the damage and now expects to be repaid.'],
        ['Broken promise', 'A person who was counting on the character is let down.'],
        ['Lost chance', 'The opportunity passes and goes to somebody else.'],
        ['Sent away', 'The character has to leave and is not welcome back for a while.'],
    ],
    standard: [
        ['Captured', 'The winners take the character prisoner and move them somewhere of their choosing.'],
        ['Robbed', 'The winners take something valuable the character relied on.'],
        ['Injured', 'A wound that limits the character well beyond this scene.'],
        ['Driven off', 'The character loses the ground, and the winners fortify it.'],
        ['Ally lost', 'A companion is separated, taken or turns away.'],
        ['In debt', 'The character is spared, at a price the winners will collect.'],
    ],
    grim: [
        ['Captured', 'The winners take the character prisoner and mean to use them.'],
        ['Maimed', 'A permanent injury that changes what the character can do.'],
        ['Stripped of everything', 'Weapons, money and allies are gone.'],
        ['Someone else pays', 'A person the character cared about dies or is taken because of this loss.'],
        ['Broken cause', 'What the character was fighting for falls to the winners.'],
        ['Death', 'The character dies here.', true],
    ],
};

/**
 * Lets the scene decide. Always on offer next to a list the player did not write, because a
 * built-in or older list may hold nothing that fits this loss.
 */
export const SCENE_OUTCOME = {
    id: 'scene',
    label: 'What this scene puts at stake',
    description: 'The character loses what was at risk in this scene, such as their freedom, their ground or something they rely on, and the winner decides what happens next.',
};

/** Built-in outcomes for a tone, used when the AI draft is unavailable. */
export function fallbackOutcomes(toneText = '') {
    const t = String(toneText).toLowerCase();
    // \b: "unforgiving" is not forgiving, and a "necromancer" is no romance.
    const set = /\b(?:grim|bleak|brutal|horror|harsh|merciless|nihilis|gritty)/.test(t) ? 'grim'
        : /\b(?:cozy|cosy|slice of life|wholesome|comedy|light-?hearted|forgiving|romance|relaxed)/.test(t) ? 'gentle'
            : 'standard';
    return normalizeOutcomes(OUTCOME_SETS[set].map(([label, description, final]) => ({ label, description, final })));
}

export const enabledOutcomes = (state) => (state?.menu?.outcomes || []).filter(o => o.enabled);

const DOWN_RE = /\b(defeated|dead|unconscious|dying|incapacitated|willpower\s+broken|surrendered)\b/i;

/** True when the player character and every party member are at 0 HP or otherwise out. Fleeing is not a defeat. */
export function isPartyDown(rpg) {
    if (!rpg?.pc) return false;
    return [rpg.pc, ...Object.values(rpg.party || {})].filter(Boolean).every(u => {
        const hasHp = u.hp !== undefined && u.hp !== null && u.hp !== '' && Number.isFinite(Number(u.hp));
        return (hasHp && Number(u.hp) <= 0)
            || (u.statuses || []).some(s => DOWN_RE.test(String((typeof s === 'string' ? s : s?.name) || '')));
    });
}

export const defeatModule = {
    id: 'defeat',
    label: 'Defeat State',

    empty() {
        return {
            active: false,
            key: '',
            phase: '',
            trigger: '',
            cause: '',
            outcome: null, // { id, label, description, final }
            replies: 0, // replies written in the current phase
            held: false, // the party is still down from a defeat already handled
            muted: 0,
            recent: [], // ids of the last outcomes, so they vary
            lastEnded: null, // { label, reason }
            menu: null, // { outcomes, source: 'ai' | 'tone' | 'user' }
        };
    },

    apply(prevState, delta, ctx = {}) {
        const state = { ...this.empty(), ...deepClone(prevState || {}) };
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        const close = (reason, muted) => {
            state.lastEnded = { label: state.outcome?.label || '', reason };
            Object.assign(state, { active: false, key: '', phase: '', trigger: '', cause: '', outcome: null, replies: 0, muted });
        };
        const setPhase = (phase) => { state.phase = phase; state.replies = 0; };
        const afterDecided = () => setPhase(state.outcome?.final ? 'ended' : 'aftermath');
        const setOutcome = (raw) => {
            const [o] = normalizeOutcomes([raw]);
            if (!o) return;
            delete o.enabled;
            state.outcome = o;
            state.recent = [...state.recent.filter(id => id !== o.id), o.id].slice(-3);
            applied.push(`Consequence: ${o.label}`);
        };

        if (delta.menu) {
            state.menu = { outcomes: normalizeOutcomes(delta.menu.outcomes), source: String(delta.menu.source || 'user') };
            applied.push(`Defeat outcomes (${state.menu.outcomes.length})`);
        }
        if (delta.held !== undefined) state.held = Boolean(delta.held);

        if (delta.start && !state.active) {
            const s = delta.start;
            state.active = true;
            state.key = String(s.key || ctx.seq || '');
            state.trigger = DEFEAT_TRIGGERS[s.trigger] ? s.trigger : 'story';
            state.cause = clip(s.cause, 200);
            state.outcome = null;
            setPhase('decided');
            applied.push(`Defeat: ${DEFEAT_TRIGGERS[state.trigger]}`);
            if (s.outcome) setOutcome(s.outcome);
        }
        // A picked outcome belongs to one defeat; the player's own choice always counts.
        if (delta.outcome && state.active && (!delta.forKey || (delta.forKey === state.key && !state.outcome))) {
            setOutcome(delta.outcome);
            if (!delta.forKey) setPhase('decided');
        }

        if (delta.tick) {
            if (!state.active) state.muted = Math.max(0, state.muted - 1);
            else {
                state.replies += 1;
                const max = Number(delta.maxAftermath) || 0;
                if (state.phase === 'decided' && state.replies >= MAX_DECIDED_REPLIES) afterDecided();
                else if (state.phase === 'aftermath' && max > 0 && state.replies >= max) {
                    close('Reached the reply limit', MUTE_AFTER_RELEASE);
                    applied.push('Defeat over (reply limit)');
                }
            }
        }
        if (delta.shown && state.active && state.phase === 'decided') {
            afterDecided();
            applied.push('Defeat shown on the page');
        }
        if (delta.release && state.active) {
            close(clip(delta.release.reason, 80) || 'Ended', MUTE_AFTER_RELEASE);
            applied.push('Defeat over');
        }
        if (delta.cancel && state.active) {
            close('Cancelled', MUTE_AFTER_CANCEL);
            applied.push('Defeat cancelled');
        }
        return { state, applied, notes };
    },
};

/** Per-turn order, placed right before the latest user message. */
export function buildDefeatLock(state, { userName = '{{user}}' } = {}) {
    if (!state?.active) return '';
    const u = userName || '{{user}}';
    const o = state.outcome;
    const consequence = o
        ? `Consequence: ${o.label}${o.description ? `. ${o.description}` : ''}`
        : 'Consequence: choose one concrete loss that fits the tone of the story.';
    const wrap = (lines) => `<Defeat_State phase="${state.phase}">\n${lines.join('\n')}\n</Defeat_State>`;

    if (state.phase === 'ended') {
        return wrap([
            `${u}'s character's story has ended. ${consequence}`,
            'Do not undo this or bring the character back. Write only what follows from it: an epilogue, those left behind, or how the world moves on.',
        ]);
    }
    if (state.phase === 'aftermath') {
        return wrap([
            `${u}'s character lost, and is living with the result. ${consequence}`,
            'It stays in force. Do not lift, forget or shrink it. The winners keep pursuing what they want.',
            `A way out must be earned over several replies through ${u}'s own actions or events the story already set up, and it must cost something. No sudden rescue.`,
        ]);
    }
    return wrap([
        `DEFEAT IS CANON. ${u}'s character has lost${state.cause ? ` (${state.cause})` : ''}, and it cannot be reversed in this reply.`,
        consequence,
        'Put this consequence on the page as something that happens, early in the reply. If the loss itself was already written, do not repeat it; move on to the consequence.',
        'No rescue, escape, interruption, mercy or second wind, and no dice or branch tool call to undo it. The winners act on what they want.',
        `${u} still controls their character's words, thoughts and reactions, but not whether they lost.`,
        'Do not console, moralise or hint at an easy way out. You may cut past the worst moment, but the consequence stands.',
        o?.final
            ? 'This is the end of the character\'s story. Give it a proper ending and a short epilogue.'
            : 'End inside the new situation, not at the moment before it.',
    ]);
}

/** Next-turn choices while a defeat is in force. */
export const DEFEAT_CYOA_SLOTS = [
    { type: 'NORMAL', label: 'Endure and hold on to something that matters' },
    { type: 'NORMAL', label: 'Bargain, submit or speak to the winner' },
    { type: 'NARRATIVE', label: 'Watch, listen and learn something useful for later' },
    { type: 'NARRATIVE', label: 'Give something up to protect someone or something else' },
    { type: 'NORMAL', label: 'Resist in a small way and accept the price' },
];
export const DEFEAT_CYOA_NOTE = 'A defeat is in force: no choice may be an instant escape, rescue or reversal.';

// ── Checks on the latest reply ─────────────────────────────────────────────

const CHECKS = {
    lost: 'In the latest reply, has the player character clearly and concretely been defeated: captured, overpowered, forced to surrender, or left with no realistic way to reach their goal? Answer no for danger, tension, a single failed attempt, a small setback, or a fight still going on.',
    shown: 'Does the latest reply show the consequence in "defeat.consequence" actually happening to the player character, not just threatened, postponed or softened?',
    resolved: 'In the latest reply, has the player character clearly got out from under the consequence in "defeat.consequence", through their own actions or events the story had set up?',
};

/** Which check the current state needs, or '' for none. */
export function pendingDefeatCheck(config, state) {
    if (!isDefeatOn(config)) return '';
    const cfg = resolveDefeatConfig(config);
    if (!state?.active) return cfg.triggers.story && !state?.muted ? 'lost' : '';
    if (state.phase === 'decided') return 'shown';
    if (state.phase === 'aftermath') return state.replies >= cfg.minAftermathReplies ? 'resolved' : '';
    return '';
}

export const defeatCheckQuestion = (check) => CHECKS[check] || '';

const consequenceText = (state) => [state?.outcome?.label, state?.outcome?.description].filter(Boolean).join('. ');

/** What the checks may read about the running defeat. */
export const defeatCheckState = (state) => (state?.active ? { consequence: consequenceText(state), cause: state.cause } : null);

/**
 * Clerk schema and rules. The Clerk answers the check only while the Decision model is off;
 * while a defeat runs it is always asked to record what the character loses.
 */
export function defeatClerkPart(config, state) {
    if (!isDefeatOn(config)) return null;
    const check = config?.decisions?.enabled ? '' : pendingDefeatCheck(config, state);
    if (!check && !state?.active) return null;
    const rules = [];
    if (state?.active) {
        rules.push(`- A defeat is in force: ${consequenceText(state) || 'the player character lost'}. Record what the latest reply shows it costing (location, statuses, HP, items, money, quests, companions) in the matching modules, and do not restore any of it unless the reply does. When the reply shows the player character able to act again, raise their HP to at least 1 and remove statuses that no longer apply.`);
    }
    if (check) rules.push(`- defeat.${check}: true or false. ${CHECKS[check]}${check === 'lost' ? ' Add "cause" (<= 12 words) when true.' : ''}`);
    return {
        schemaText: check ? `"defeat": { "${check}": false${check === 'lost' ? ', "cause": "string"' : ''} }` : '',
        rules,
        snapshot: defeatCheckState(state),
    };
}

// ── Drafting and picking outcomes ──────────────────────────────────────────

/** True while there is no list for this chat, or only a built-in one because the draft failed. */
export const needsOutcomeDraft = (state) => !state?.menu || state.menu.source === 'tone';

/** `loss`: how the character just lost, when a defeat is waiting for its consequence. */
export function buildOutcomeDraftMessages({ storyContext = '', lore = '', loss = '' } = {}) {
    return [
        {
            role: 'system',
            content: [
                'You design what losing can cost the player character in one specific story. Output ONLY JSON:',
                '{ "outcomes": [{ "label": "1-3 words", "description": "one sentence: what happens and why it matters later", "final": false }] }',
                'Rules:',
                '- First work out from the main card, the scenario and the recent story what this story is about, who holds power over the player character, what they want, and how this world treats someone who loses. Build every outcome on that. No stock ideas that would fit any story.',
                ...(loss ? ['- The player character has just lost. At least 4 outcomes must follow directly from this loss and from what the winner wants; the others may suit later losses in the same story.'] : []),
                '- 6 outcomes, clearly different from each other, each a concrete lasting change that opens a new situation.',
                '- Match the tone, genre and difficulty of the story. A cozy story costs pride, money or trust; a grim one may cost freedom, a limb or a life.',
                '- "final": true only for an outcome that ends the character\'s story, such as death. Include one only if the story\'s tone clearly supports it.',
                `- Use the setting's own people, places and laws where they fit.${loss ? '' : ' Keep each outcome usable against different opponents.'}`,
                '- No sexual violence.',
            ].join('\n'),
        },
        { role: 'user', content: [storyContext, lore ? `Setting notes:\n${lore}` : '', loss ? `The loss: ${loss}` : ''].filter(Boolean).join('\n\n') || 'No details yet. Use a neutral adventure tone.' },
    ];
}

/**
 * Choices for the picker: enabled outcomes, without the last one used when there is enough variety.
 * A list the player edited is final; any other list also lets the scene decide.
 */
export function pickableOutcomes(state) {
    const all = enabledOutcomes(state);
    const last = state?.recent?.at(-1);
    const fresh = all.filter(o => o.id !== last);
    const options = fresh.length >= 2 ? fresh : all;
    return options.length && state.menu.source !== 'user' ? [...options, SCENE_OUTCOME] : options;
}

export function buildOutcomePickQuestion(outcomes) {
    return {
        type: 'choice',
        instructions: 'The player character has just lost. Which consequence follows most naturally from this scene, given who won and what they want? Do not prefer the mildest one.',
        criteria: Object.fromEntries(outcomes.map(o => [o.id, o === SCENE_OUTCOME
            ? `None of the others fits this scene. ${o.description}`
            : `${o.label}: ${o.description}`])),
    };
}

/** Weighted draw over the model's answer; an even draw when it gave none. */
export function drawOutcome(outcomes, answer, rng = Math.random) {
    if (!outcomes.length) return null;
    const weights = outcomes.map(o => (answer?.probabilities
        ? Math.max(0, Number(answer.probabilities[o.id]) || 0)
        : (answer?.choice ? Number(answer.choice === o.id) : 1)));
    const total = weights.reduce((a, b) => a + b, 0);
    if (total <= 0) return outcomes[Math.floor(rng() * outcomes.length)] || outcomes[0];
    let roll = rng() * total;
    for (let i = 0; i < outcomes.length; i++) {
        roll -= weights[i];
        if (roll < 0) return outcomes[i];
    }
    return outcomes.findLast((_, i) => weights[i] > 0);
}

/** Tool-parameter hint so stakes stay inside what this story allows. A built-in list says nothing about that. */
export function stakesHint(state) {
    const labels = needsOutcomeDraft(state) ? [] : enabledOutcomes(state).map(o => o.label);
    return labels.length ? ` Keep it in line with what this story allows: ${labels.join(', ')}.` : ' Match the tone of the story.';
}
