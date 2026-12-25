/**
 * Story Plans (docs/planning-roadmap.md), step 1: drafts and judges plans for later story beats.
 * Nothing here reaches the narrator yet: the module has no `projectForPrompt` on purpose.
 *
 * A plan decides what the world brings to the player, never what the player does about it.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';
import { whoIs } from '../core/entities/names.js';
import { normalizeInjection } from '../core/entities/npc-casting.js';
import { unseenLog } from '../core/entities/npc-life.js';
import { balancedObjects, extractJsonObject, stripReasoning, tryParse } from '../core/prompt/json-extract.js';

export const PLAN_KINDS = {
    threat: 'Threat',
    opportunity: 'Opportunity',
    relationship: 'Relationship',
    romance: 'Love',
    mystery: 'Mystery',
    comfort: 'Comfort',
    consequence: 'Consequence',
    outsider: 'Outside force',
    secret: 'Hidden group',
};

const KIND_HINTS = {
    threat: 'something or someone starts to work against the player character',
    opportunity: 'a chance, offer or opening worth taking',
    relationship: 'a bond with a specific person is tested, deepened or changed',
    romance: 'one adult is in love with another, openly or not, and it starts to show in what they do; it may be the player character they love, or somebody else',
    mystery: 'something does not add up, and there is a real answer',
    comfort: 'something warm, funny or kind; no danger needed',
    consequence: 'something the player character did earlier comes back, for good or bad',
    outsider: 'a person or power from outside steps in, on behalf of someone in the story or against them',
    secret: 'people work together unseen: a cult winning followers, a ring, a cabal, a resistance',
};

export const PLAN_BOLDNESS = {
    quiet: 'Low-key: small, everyday matters',
    balanced: 'Mixed: at least one bold plan',
    bold: 'Bold: all of them go big',
};
export const PLAN_NEWCOMERS = {
    named: 'Allowed, with a name',
    role: 'Allowed, but unnamed',
    none: 'Only people already in the story',
};
export const PLAN_FREQUENCY = { often: 'Often', normal: 'Normal', never: 'Never' };
const KIND_WEIGHT = { often: 4, normal: 1, never: 0 };

export const DEFAULT_PLANNING_CONFIG = {
    boldness: 'balanced',
    newcomers: 'named',
    kinds: {}, // kind → 'often' | 'never'; anything else is normal
    wishes: '',
};

export const PLAN_RATINGS = { yes: 'Would play', no: 'Would not play' };

const PLANS_PER_DRAFT = 3;
/** Kinds the planner may choose from. Fewer than all of them, or it settles on the same two or three. */
const KINDS_OFFERED = 5;
const MAX_BATCHES = 10;
const MAX_HINTS = 3;
const MIN_ROUTES = 2;
const MAX_NPC_SOURCES = 10;
/** Certainty at which the check rejects a plan for breaking a rule. */
const RULE_BREAK_THRESHOLD = 0.6;
/** Share of the quoted words that must really be in the cited source. */
const QUOTE_MATCH = 0.7;

export const isPlanningOn = (config) => Boolean(config?.modules?.planning);

export function resolvePlanningConfig(config) {
    const raw = config?.planning || {};
    return {
        boldness: PLAN_BOLDNESS[raw.boldness] ? raw.boldness : DEFAULT_PLANNING_CONFIG.boldness,
        newcomers: PLAN_NEWCOMERS[raw.newcomers] ? raw.newcomers : DEFAULT_PLANNING_CONFIG.newcomers,
        kinds: Object.fromEntries(Object.keys(PLAN_KINDS).map(k => [k, PLAN_FREQUENCY[raw.kinds?.[k]] ? raw.kinds[k] : 'normal'])),
        wishes: String(raw.wishes || '').trim().slice(0, 600),
    };
}

/** New people one plan may bring in. */
const maxNewcomers = ({ newcomers, boldness }) => (newcomers === 'none' ? 0 : boldness === 'quiet' ? 1 : 2);

/**
 * Draws the kinds the next draft may use, so the drafts vary and follow the player's settings.
 * The last picked kind sits one out, unless too few kinds are left without it.
 */
export function drawPlanKinds(settings, lastKind = '', rng = Math.random) {
    const on = Object.keys(PLAN_KINDS).filter(k => KIND_WEIGHT[settings.kinds[k]] > 0);
    const pool = on.length > PLANS_PER_DRAFT ? on.filter(k => k !== lastKind) : on;
    const drawn = [];
    while (pool.length && drawn.length < KINDS_OFFERED) {
        let roll = rng() * pool.reduce((sum, k) => sum + KIND_WEIGHT[settings.kinds[k]], 0);
        const at = pool.findIndex(k => (roll -= KIND_WEIGHT[settings.kinds[k]]) < 0);
        drawn.push(...pool.splice(Math.max(0, at), 1));
    }
    return Object.keys(PLAN_KINDS).filter(k => drawn.includes(k));
}

/** Background jobs whose prompt text would spoil the story. */
export const isPlanJob = (job) => String(job || '').startsWith('plan_');

const clip = (s, n) => {
    const t = String(s ?? '').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const words = (s) => String(s || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

// ── Loose ends ─────────────────────────────────────────────────────────────

/**
 * Everything the story has left open, numbered so a plan can cite it: `E1`… for records and
 * `M12`… for messages (the number SillyTavern shows). Records of switched-off modules are left out.
 *
 * @param {{ config?: object, state?: Record<string, any>, messages?: Array<{ index: number, name: string, isUser: boolean, text: string }> }} input
 */
export function collectLooseEnds({ config = {}, state = {}, messages = [] } = {}) {
    const on = (id) => Boolean(config.modules?.[id]);
    const records = [];
    const seen = new Set();
    const add = (type, text, who = '') => {
        const t = clip(text, 300);
        const key = words(`${who} ${t}`).join(' ');
        if (!t || seen.has(key)) return;
        seen.add(key);
        records.push({ id: `E${records.length + 1}`, type, who, text: t });
    };

    if (on('world')) {
        for (const t of state.world?.threads || []) add('open thread', t);
        for (const s of state.world?.seeds || []) add('story seed', s);
    }
    if (on('notebook')) {
        for (const t of state.notebook?.truths || []) if (!t.revealed) add('hidden truth', t.truth);
    }
    if (on('npcs')) {
        const recs = Object.values(state.npcs?.records || {})
            .filter(r => r?.name && !r.imageOnly && normalizeInjection(r.injection) !== 'off')
            .sort((a, b) => (b.lastSeenSeq || 0) - (a.lastSeenSeq || 0))
            .slice(0, MAX_NPC_SOURCES);
        for (const r of recs) {
            add('agenda', r.agenda, r.name);
            for (const s of (r.secrets || []).slice(0, 2)) add('secret', s, r.name);
            add('hook', r.hook, r.name);
            for (const e of unseenLog(r).slice(-2)) add('happened off-screen, player does not know', e.text, r.name);
        }
    }
    if (on('world')) {
        for (const c of Object.values(state.world?.cast || {})) {
            if (!c?.name) continue;
            add('agenda', c.agenda, c.name);
            add('secret', c.secret, c.name);
        }
    }
    if (on('factions')) {
        for (const f of Object.values(state.factions?.factions || {}).slice(0, 6)) add('faction goal', f?.goals, f?.name);
    }

    const said = messages
        .filter(m => String(m?.text || '').trim())
        .map(m => ({ id: `M${m.index}`, type: m.isUser ? 'player' : 'story', who: m.name || '', text: String(m.text).trim() }));
    return { records, messages: said };
}

/** A plan needs something to grow from; a chat that has only just begun has nothing yet. */
export const hasEnoughLooseEnds = ({ records = [], messages = [] } = {}) => records.length >= 2 || messages.length >= 6;

/** People the story already has on record, for telling known characters from new ones. */
export function knownPeople(state = {}) {
    const out = {};
    for (const [k, r] of Object.entries(state.world?.cast || {})) if (r?.name) out[`w_${k}`] = { name: r.name, aliases: r.aliases };
    for (const [k, r] of Object.entries(state.npcs?.records || {})) {
        if (!r?.name) continue;
        const same = whoIs(out, r.name, { exactOnly: true });
        if (same) delete out[same];
        out[`n_${k}`] = { name: r.name, aliases: r.aliases };
    }
    return out;
}

// ── Drafting ───────────────────────────────────────────────────────────────

/** Keeps the start and the end of a long message: scenes often turn in the last lines. */
function excerpt(text, max = 1000) {
    const t = String(text || '').trim();
    if (t.length <= max) return t;
    const head = Math.floor(max * 0.55);
    return `${t.slice(0, head).trimEnd()} […] ${t.slice(t.length - (max - head)).trimStart()}`;
}

const boldnessRules = (boldness, u) => (boldness === 'quiet' ? [
    '- Keep all of them low-key: small, personal or everyday matters. A small matter is as good as a big one. Invent as little as you need.',
] : [
    `- ${boldness === 'bold' ? 'All 3 plans are bold.' : 'At least 1 of the 3 plans is bold; the others may be smaller.'} A bold plan gives the story somewhere new to go: somebody wants something badly and is already acting on it where ${u} cannot see. The scale to aim for (do not copy these): a trusted friend is in love and starts taking risks for it; a power from far away steps in on somebody's behalf; a cult has been winning over people ${u} meets every day.`,
    '- Errands, paperwork, odd noises, small thefts and people who are merely worried are not bold.',
    '- Invent freely behind the loose end: feelings, motives, people and groups nobody has noticed yet. The loose end is the seed, not the limit.',
]);

function castRule(settings) {
    const max = maxNewcomers(settings);
    if (!max) return '- cast: only people who are already in the story.';
    const upTo = max === 1 ? 'at most one may be new' : `up to ${max} may be new people or groups`;
    return settings.newcomers === 'named'
        ? `- cast: people already in the story come first, but ${upTo}. Give anyone new a name that fits this world and is not close to a name already in it. No stock names such as Elara, Lyra, Kael, Thorne or Voss.`
        : `- cast: people already in the story come first, but ${upTo}, with an empty name and a role that says who they are.`;
}

export function buildPlanDraftMessages({ looseEnds, storyContext = '', people = [], userName = 'the player', kinds = Object.keys(PLAN_KINDS), settings = resolvePlanningConfig(), previous = [] } = {}) {
    const u = userName || 'the player';
    const wanted = kinds.filter(k => settings.kinds[k] === 'often');
    const system = [
        `You plan later beats for an interactive story in which ${u} is the player character, controlled by a real player. The narrator will only ever get small steps from your plan. Output ONLY JSON:`,
        '{ "plans": [{',
        `  "kind": "${kinds.join('|')}",`,
        '  "source": "id of the one loose end this grows from, such as E3 or M12",',
        '  "quote": "5 to 15 words copied exactly from that source",',
        `  "want": "one sentence: who is behind this, what they want, and what they are already doing about it",`,
        `  "purpose": "one sentence: the situation ${u} will come to face, and the open question it puts to them",`,
        `  "fact": "one sentence: what is true, that ${u} does not know yet",`,
        '  "factFrom": "id of the loose end that already states this fact, or empty if it is new",',
        `  "cast": [{ "name": "${settings.newcomers === 'role' ? 'name, or empty for someone new' : 'name'}", "role": "who they are and their part in this plan" }],`,
        '  "hints": ["a small detail that could pass by in an ordinary scene"],',
        `  "routes": ["a way ${u} could run into this through their own actions"],`,
        `  "firstMove": "what the world could put in front of ${u} if they never go looking",`,
        '  "mood": "2 to 5 words"',
        '}] }',
        'Rules:',
        `- Exactly ${PLANS_PER_DRAFT} plans, ${kinds.length < PLANS_PER_DRAFT ? '' : 'each of a different kind and '}each from a different loose end.`,
        ...kinds.map(k => `  - ${k}: ${KIND_HINTS[k]}.`),
        wanted.length ? `- The player wants to see more of: ${wanted.join(', ')}. Use at least one of these.` : '',
        `- A plan decides what the world brings to ${u}. Never write what ${u} does, says, feels, believes or chooses, and never how it turns out.`,
        ...boldnessRules(settings.boldness, u),
        '- Every plan grows out of something specific in this story and belongs to this world: who exactly, what they want, and why here. If it would fit any other story unchanged, change it until it does not.',
        '- Match the genre and tone of the story. Not every plan needs danger or betrayal: love, loyalty, faith and ambition move a story too.',
        '- Nothing may contradict what has already happened.',
        castRule(settings),
        '- hints: 1 for a small matter, 2 or 3 for a bigger one. Each is a concrete thing to see or hear, fits a different scene, and does not give the fact away.',
        '- routes: 2 or 3, clearly different from each other.',
        `- firstMove: a visitor, a message, news, an object or an event nearby. ${u} must be able to refuse it or walk away. It takes nothing from them, does not hurt or trap them, and settles nothing.`,
        '- Write in the language the story is written in. Keep the JSON keys and "kind" in English.',
    ].filter(Boolean).join('\n');

    const { records = [], messages = [] } = looseEnds || {};
    const user = [
        storyContext && `ABOUT THIS STORY\n${storyContext}`,
        people.length ? `PEOPLE IN THE STORY: ${people.slice(0, 40).join(', ')}` : '',
        records.length ? `LOOSE ENDS\n${records.map(r => `[${r.id}] (${r.type}${r.who ? `, ${r.who}` : ''}) ${r.text}`).join('\n')}` : '',
        messages.length ? `RECENT MESSAGES\n${messages.map(m => `[${m.id}] ${m.who}: ${excerpt(m.text)}`).join('\n\n')}` : '',
        previous.length ? `ALREADY SUGGESTED (come up with something different)\n${previous.map(p => `- ${p}`).join('\n')}` : '',
        settings.wishes && `WHAT THE PLAYER WOULD LIKE TO SEE (a direction for the plans, not something that has happened)\n${settings.wishes}`,
    ].filter(Boolean).join('\n\n');

    return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

/**
 * Reads the drafted plans. An answer that hit the token limit still gives the plans it finished.
 *
 * @returns {{ plans: object[], cutOff: boolean }}
 */
export function readPlanDraft(raw) {
    const { value } = extractJsonObject(raw, { accept: o => Array.isArray(o.plans) });
    if (Array.isArray(value?.plans)) return { plans: value.plans, cutOff: false };

    const text = stripReasoning(raw);
    // Nothing at all, or still thinking when it stopped: plans inside the thinking are not final.
    if (!text || /<(think|thinking|reasoning)>/i.test(text)) return { plans: [], cutOff: true };
    const list = [...text.matchAll(/"plans"\s*:\s*\[/g)].at(-1);
    const plans = [...balancedObjects(list ? text.slice(list.index + list[0].length) : text)]
        .map(span => tryParse(span).value)
        .filter(p => p?.kind && p.purpose);
    return { plans, cutOff: text.includes('{') && !/[}\]]\s*(?:```)?$/.test(text) };
}

const textList = (v, max, len) => (Array.isArray(v) ? v : [])
    .map(x => clip(typeof x === 'string' ? x : x?.text, len))
    .filter((x, i, all) => x && all.indexOf(x) === i)
    .slice(0, max);

/** Scripts written without spaces come out of `words` as one long word, so they are compared as text. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

function containsPhrase(text, phrase) {
    const q = words(phrase);
    const s = words(text);
    if (!q.length) return false;
    return UNSPACED.test(phrase) ? s.join('').includes(q.join('')) : ` ${s.join(' ')} `.includes(` ${q.join(' ')} `);
}

/** True when the words a plan quotes really are in the source it cites. */
export function quoteMatches(quote, source) {
    const q = words(quote);
    // Two common words prove nothing, unless they are all the source says.
    if (!UNSPACED.test(String(quote || '')) && q.length < 3) return q.length > 0 && q.join(' ') === words(source).join(' ');
    if (containsPhrase(source, quote)) return true;
    const have = new Set(words(source));
    return q.length >= 4 && q.filter(w => have.has(w)).length / q.length >= QUOTE_MATCH;
}

/**
 * Cleans the drafted plans and rejects the ones that break a rule code can check.
 * Rejected plans are kept with their reason, so the viewer can show what went wrong.
 *
 * @returns {Array<object>} plans with `id` (p1…) and `rejected` ('' when fine)
 */
export function judgePlans(raw, { looseEnds = {}, people = {}, userName = '', lastKind = '', kinds = Object.keys(PLAN_KINDS), settings = resolvePlanningConfig() } = {}) {
    const sources = new Map([...(looseEnds.records || []), ...(looseEnds.messages || [])].map(s => [s.id, s]));
    const storyText = [...sources.values()].map(s => `${s.who} ${s.text}`).join('\n');
    const kindsSeen = new Set();
    const player = words(userName).join(' ');
    const maxNew = maxNewcomers(settings);

    return (Array.isArray(raw) ? raw : []).filter(p => p && typeof p === 'object').slice(0, PLANS_PER_DRAFT).map((p, i) => {
        const kind = String(p.kind || '').toLowerCase().trim();
        const source = sources.get(String(p.source || '').replace(/[[\]\s]/g, '').toUpperCase());
        const factFrom = sources.get(String(p.factFrom || '').replace(/[[\]\s]/g, '').toUpperCase());

        const cast = [];
        for (const c of (Array.isArray(p.cast) ? p.cast : []).slice(0, 4)) {
            const name = clip(typeof c === 'string' ? c : c?.name, 80);
            const role = clip(c?.role, 160);
            if (!name && !role) continue;
            if (name && player && words(name).join(' ') === player) continue;
            const known = name ? whoIs(people, name) : null;
            const status = known ? 'known' : (name && containsPhrase(storyText, name) ? 'mentioned' : 'new');
            const keepName = status === 'mentioned' || settings.newcomers === 'named';
            cast.push({ name: known ? people[known].name : keepName ? name : '', role: role || name, status });
        }

        const plan = {
            id: `p${i + 1}`,
            kind,
            source: source ? { id: source.id, type: source.type, who: source.who, quote: clip(p.quote, 200) } : { id: clip(p.source, 12), type: '', who: '', quote: clip(p.quote, 200) },
            want: clip(p.want, 400),
            purpose: clip(p.purpose, 400),
            fact: clip(p.fact, 400),
            factFrom: factFrom?.id || '',
            cast,
            hints: textList(p.hints, MAX_HINTS, 300),
            routes: textList(p.routes, 3, 240),
            firstMove: clip(p.firstMove, 300),
            mood: clip(p.mood, 60),
            rejected: '',
        };
        plan.size = plan.hints.length > 1 ? 'medium' : 'small';

        const reject = (reason) => { if (!plan.rejected) plan.rejected = reason; };
        if (!PLAN_KINDS[kind]) reject('Unknown kind');
        if (!plan.purpose || !plan.fact || !plan.hints.length) reject('Incomplete');
        if (!source) reject('Cites a source that does not exist');
        else if (!quoteMatches(p.quote, source.text)) reject('The quote is not in the source it cites');
        if (settings.kinds[kind] === 'never') reject('A kind you turned off');
        if (kind === lastKind && !kinds.includes(kind)) reject('Same kind as the last pick');
        if (kindsSeen.has(kind) && kinds.length >= PLANS_PER_DRAFT) reject('Same kind as another plan in this draft');
        if (plan.routes.length < MIN_ROUTES) reject('Only one way in');
        const newcomers = cast.filter(c => c.status === 'new').length;
        if (newcomers > maxNew) reject(maxNew ? 'Needs too many new people' : 'Needs someone who is not in the story yet');
        kindsSeen.add(kind);
        return plan;
    });
}

// ── Checking and picking ───────────────────────────────────────────────────

/** One request: two rule checks per plan, plus which plan fits best. */
const FIT_TASTE = {
    quiet: 'Prefer the smaller, more personal one.',
    balanced: 'Prefer the one that belongs to this story most. Being dramatic counts neither for nor against it.',
    bold: 'Among the ones that belong to this story, prefer the boldest.',
};

export function buildPlanCheckRequest(plans, { userName = 'the player', recentText = '', boldness = DEFAULT_PLANNING_CONFIG.boldness } = {}) {
    const u = userName || 'the player';
    const open = plans.filter(p => !p.rejected);
    const questions = {};
    for (const p of open) {
        questions[`railroad__${p.id}`] = {
            type: 'noul',
            instructions: `Look at plans.${p.id}. Does it state what the player character (${u}) does, says, feels, believes or chooses, or how the situation ends? Answer no if it only says that ${u} finds something out, faces a situation or has to make a decision.`,
        };
        if (p.firstMove) questions[`harsh__${p.id}`] = {
            type: 'noul',
            instructions: `Look at plans.${p.id}.firstMove. Does it take something from the player character (${u}), hurt or trap them, or settle the matter without them? Answer no if ${u} could still refuse it, ignore it or walk away.`,
        };
    }
    if (open.length > 1) {
        questions.fit = {
            type: 'choice',
            instructions: `Which plan grows most naturally out of this particular story and would be the most interesting to play? ${FIT_TASTE[boldness]}`,
            criteria: Object.fromEntries(open.map(p => [p.id, p.purpose])),
        };
    }
    return {
        state: {
            playerCharacter: u,
            recentStory: String(recentText || '').slice(-2400),
            plans: Object.fromEntries(open.map(p => [p.id, { want: p.want, purpose: p.purpose, fact: p.fact, hints: p.hints, routes: p.routes, firstMove: p.firstMove }])),
        },
        questions,
    };
}

/** Applies the check. A plan nobody could check is not trusted. */
export function applyPlanCheck(plans, answers = {}) {
    const verdict = (key) => (answers?.[key]?.type === 'noul' && !answers[key].refused && Number.isFinite(answers[key].noul) ? answers[key].noul : null);
    return plans.map(p => {
        if (p.rejected) return p;
        const railroad = verdict(`railroad__${p.id}`);
        const harsh = p.firstMove ? verdict(`harsh__${p.id}`) : 0;
        const rejected = railroad >= RULE_BREAK_THRESHOLD ? 'Decides for the player'
            : harsh >= RULE_BREAK_THRESHOLD ? 'The first move goes too far'
                : railroad === null || harsh === null ? 'Could not be checked'
                    : '';
        return { ...p, rejected };
    });
}

// ── State ──────────────────────────────────────────────────────────────────

export const pickedPlan = (batch) => batch?.plans?.find(p => p.id === batch.pick) || null;

/** Kind of the newest picked plan, which the next draft may not repeat. */
export function lastPickedKind(state) {
    for (const b of [...(state?.drafts || [])].reverse()) {
        const p = pickedPlan(b);
        if (p) return p.kind;
    }
    return '';
}

export const previousPurposes = (state, max = 9) => (state?.drafts || []).flatMap(b => b.plans.map(p => p.purpose)).filter(Boolean).slice(-max);

export function ratingTally(state) {
    const all = (state?.drafts || []).flatMap(b => b.plans.map(p => p.rating)).filter(Boolean);
    return { yes: all.filter(r => r === 'yes').length, rated: all.length };
}

export const planningModule = {
    id: 'planning',
    label: 'Story Plans',

    empty() {
        return {
            drafts: [], // { id, at, pick, plans: [plan & { rating }] }, oldest first
        };
    },

    apply(prevState, delta) {
        const state = { ...this.empty(), ...deepClone(prevState || {}) };
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        if (delta.draft?.id && Array.isArray(delta.draft.plans)) {
            state.drafts = [...state.drafts.filter(b => b.id !== delta.draft.id), deepClone(delta.draft)].slice(-MAX_BATCHES);
            applied.push('Drafted story plans');
        }
        if (delta.rate) {
            const plan = state.drafts.find(b => b.id === delta.rate.draft)?.plans.find(p => p.id === delta.rate.plan);
            if (plan) {
                plan.rating = PLAN_RATINGS[delta.rate.rating] ? delta.rate.rating : '';
                applied.push('Rated a story plan');
            }
        }
        return { state, applied, notes };
    },
};
