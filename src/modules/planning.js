/**
 * Story Plans (docs/planning-roadmap.md): drafts and judges plans for later story beats.
 * `plan-run.js` carries out the one that was picked. The module has no `projectForPrompt` on
 * purpose: only that file decides what the narrator gets.
 *
 * A plan decides what the world brings to the player, never what the player does about it.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';
import { whoIs } from '../core/entities/names.js';
import { normalizeInjection } from '../core/entities/npc-casting.js';
import { unseenLog } from '../core/entities/npc-life.js';
import { applyRunDelta, asHint, clip, descriptionForms, emptyRunState, isPlanningOn, shownHints, SOURCE_LENGTH } from './plan-run.js';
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
export const PLAN_LIBRARY = {
    never: 'Never',
    maybe: 'When one fits',
    prefer: 'Rather than inventing someone',
};
export const PLAN_FREQUENCY = { often: 'Often', normal: 'Normal', never: 'Never' };
const KIND_WEIGHT = { often: 4, normal: 1, never: 0 };

export const DEFAULT_PLANNING_CONFIG = {
    boldness: 'balanced',
    newcomers: 'named',
    library: 'maybe',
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
/** Characters from the player's Library the planner gets to see. */
const MAX_CASTABLE = 12;
/** Certainty at which the check rejects a plan for breaking a rule. */
const RULE_BREAK_THRESHOLD = 0.6;
/** Good plans that name the player reach 0.65 on that question; clear breaks start around 0.8. */
const RAILROAD_THRESHOLD = 0.7;
/** Share of the quoted words that must really be in the cited source. */
const QUOTE_MATCH = 0.7;
/** The same for a record a waiting plan grew from: the Clerk may have reworded it since. */
const STILL_THERE = 0.5;

export { isPlanningOn };

export function resolvePlanningConfig(config) {
    const raw = config?.planning || {};
    return {
        boldness: PLAN_BOLDNESS[raw.boldness] ? raw.boldness : DEFAULT_PLANNING_CONFIG.boldness,
        newcomers: PLAN_NEWCOMERS[raw.newcomers] ? raw.newcomers : DEFAULT_PLANNING_CONFIG.newcomers,
        library: PLAN_LIBRARY[raw.library] ? raw.library : DEFAULT_PLANNING_CONFIG.library,
        kinds: Object.fromEntries(Object.keys(PLAN_KINDS).map(k => [k, PLAN_FREQUENCY[raw.kinds?.[k]] ? raw.kinds[k] : 'normal'])),
        wishes: String(raw.wishes || '').trim().slice(0, 600),
    };
}

/** Characters from the Library keep their names, so they only come in when new people may have one. */
export const usesLibrary = (settings) => settings.library !== 'never' && settings.newcomers === 'named';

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

const words = (s) => String(s || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

// ── Loose ends ─────────────────────────────────────────────────────────────

/** Loose ends the player already knows of. The rest is hidden, so a plan built on it holds it back. */
const KNOWN_TO_PLAYER = ['open thread', 'faction goal', 'unexplained detail', 'player', 'story'];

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
        const t = clip(text, SOURCE_LENGTH);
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
    // Hints of a plan that never opened are still true; a new plan may explain them another way.
    for (const c of on('planning') ? state.planning?.closed || [] : []) {
        if (c.reason !== 'done') for (const h of c.hints) add('unexplained detail', h);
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

/**
 * Characters from the player's Library a plan may bring in, numbered `L1`… for the planner. Left
 * out: empty entries, the player character, and everyone the story already has (by name, or by id
 * in `taken`, or because `storyText` mentions them). With more than fit, the ones the player asks for come first and chance picks the rest.
 *
 * @returns {Array<{ id: string, libraryId: string, name: string, age: string, about: string }>}
 */
export function castableCharacters(library = [], { state = {}, userName = '', taken = [], storyText = '', wishes = '', rng = Math.random } = {}) {
    const people = { ...knownPeople(state), pc: { name: userName }, sheet: { name: state.rpgSheet?.pc?.name || '' } };
    const free = library.filter(r => r?.id && r.name && (r.personality || r.background || r.appearance)
        && !taken.includes(r.id) && !containsPhrase(storyText, r.name) && ![r.name, ...(r.aliases || [])].some(n => whoIs(people, n, { exactOnly: true })));
    return free
        .map(r => ({ r, order: (containsPhrase(wishes, r.name) || containsPhrase(wishes, words(r.name)[0]) ? 1 : 0) + rng() }))
        .sort((a, b) => b.order - a.order)
        .slice(0, MAX_CASTABLE)
        .map(({ r }, i) => ({
            id: `L${i + 1}`,
            libraryId: r.id,
            name: r.name,
            age: String(r.age || ''),
            about: [[r.gender || r.sex, r.species, r.age && `age ${clip(r.age, 20)}`].filter(Boolean).join(', '), clip(r.role, 80), clip(r.personality || r.background || r.appearance, 200)].filter(Boolean).join('; '),
        }));
}

/** What Fit into story is told, so that the character suits the plan and their file does not give it away. */
export const buildCastingNote = (plan, part, userName = 'the player') => [
    `They come into this story as someone new: ${userName} and the people around them have never met or noticed them. So they have only just arrived, or have moved in other circles. Do not say that anyone in the story knows them, and do not make them a regular of a place it has already shown.`,
    `Their hidden part: ${part.role}. ${plan.want}`,
    'Adapt them so that they could play this part, but nobody has found out about it: role, whereToFind, background, personality, notes, innerCircle and the card sections only say what others can see or would be told, with nothing that hints at it. Only agenda, secrets and storyHook may name it.',
].join(' ');

/**
 * False once what a waiting plan grew from is gone: a thread that was resolved, a secret that came
 * out, a person or a message that was deleted. `messages` are the texts of the whole chat.
 */
export function sourceHolds(plan, { config = {}, state = {}, messages = [] } = {}) {
    const on = (id) => Boolean(config.modules?.[id]);
    const { type = '', who = '', quote = '' } = plan.source || {};
    const has = (texts, share = STILL_THERE) => !quote || texts.some(t => quoteMatches(quote, t, share));
    if (type === 'player' || type === 'story') return has(messages, QUOTE_MATCH);
    if (type === 'open thread' && on('world') && !has(state.world?.threads || [])) return false;
    const hidden = on('notebook') ? (state.notebook?.truths || []).filter(t => !t.revealed).map(t => t.truth) : null;
    if (type === 'hidden truth' && hidden && !has(hidden)) return false;
    return !['agenda', 'secret', 'hook'].includes(type) || Boolean(whoIs(knownPeople(state), who));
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
    const named = settings.newcomers === 'named';
    // Without this, naming the stablehand from the last scene looks the same as inventing somebody.
    const unnamed = `Someone the story shows but never names, such as a stablehand, is not new: put the words the story uses for them in "as", copied exactly, and ${named ? 'give them a name' : 'leave the name empty'}. For everyone else "as" stays empty.`;
    if (!max) return `- cast: only people who are already in the story. ${unnamed}`;
    const upTo = max === 1 ? 'at most one may be new' : `up to ${max} may be new people or groups`;
    return named
        ? `- cast: people already in the story come first, but ${upTo}. ${unnamed} Any name you make up fits this world and is not close to a name already in it. No stock names such as Elara, Lyra, Kael, Thorne or Voss.`
        : `- cast: people already in the story come first, but ${upTo}, with an empty name and a role that says who they are. ${unnamed}`;
}

const LIBRARY_RULE = {
    maybe: 'If one of them suits a plan that needs somebody new, use them instead of inventing a person. Do not force it: most plans do without.',
    prefer: 'Use one of them in at least 1 of the plans, and whenever a plan needs a new person.',
};
const libraryRules = (settings) => [
    `- READY-MADE CHARACTERS are people the player wrote for any story. ${LIBRARY_RULE[settings.library]} They count as new people. Put their id in "library" and keep their name and who they are at heart. Their work, home and past are adapted to this world later, so build on their nature, not on where they come from.`,
    '- Where a hint or the firstMove shows a ready-made character, call them by their name there, so the narrator knows who it is.',
];

const HINT_SHAPE = '{ "text": "a small detail that could pass by in an ordinary scene", "question": "what it leaves open, as a short phrase such as: who left the gate unlocked", "needs": "name of the person who has to be in the scene for it, or empty" }';
// A hint tied to one place gets told as news when the player is somewhere else, which gives it far too much weight.
const HINT_RULE = 'Each is a concrete thing to see or hear that can turn up wherever the player character happens to be: something a person wears, carries or does, something passing by, something overheard. Never tie it to a place they may not visit. Each fits a different scene, and neither its text nor its question gives the fact away.';

export function buildPlanDraftMessages({ looseEnds, storyContext = '', people = [], userName = 'the player', kinds = Object.keys(PLAN_KINDS), settings = resolvePlanningConfig(), previous = [], library = [] } = {}) {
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
        `  "cast": [{ "name": "${settings.newcomers === 'named' ? 'name' : 'name, or empty if the story has none for them'}", "as": "the story's own words for someone it has not named, such as: the stablehand", "role": "who they are and their part in this plan"${library.length ? ', "library": "id of a ready-made character such as L2, or empty"' : ''} }],`,
        `  "hints": [${HINT_SHAPE}],`,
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
        ...(library.length ? libraryRules(settings) : []),
        `- hints: 1 for a small matter, 2 or 3 for a bigger one. ${HINT_RULE}`,
        '- routes: 2 or 3, clearly different from each other.',
        `- firstMove: a visitor, a message, news, an object or an event nearby. ${u} must be able to refuse it or walk away. It takes nothing from them, does not hurt or trap them, and settles nothing.`,
        '- Write in the language the story is written in. Keep the JSON keys and "kind" in English.',
    ].filter(Boolean).join('\n');

    const { records = [], messages = [] } = looseEnds || {};
    const user = [
        storyContext && `ABOUT THIS STORY\n${storyContext}`,
        people.length ? `PEOPLE IN THE STORY: ${people.slice(0, 40).join(', ')}` : '',
        library.length ? `READY-MADE CHARACTERS (not in the story yet)\n${library.map(c => `[${c.id}] ${c.name}: ${c.about}`).join('\n')}` : '',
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

const hintList = (v, max = MAX_HINTS) => (Array.isArray(v) ? v : [])
    .map(asHint)
    .map(h => ({ text: clip(h.text, 300), question: clip(h.question, 160), needs: clip(h.needs, 80) }))
    .filter((h, i, all) => h.text && all.findIndex(x => x.text === h.text) === i)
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
export function quoteMatches(quote, source, share = QUOTE_MATCH) {
    const q = words(quote);
    // Two common words prove nothing, unless they are all the source says.
    if (!UNSPACED.test(String(quote || '')) && q.length < 3) return q.length > 0 && q.join(' ') === words(source).join(' ');
    if (containsPhrase(source, quote)) return true;
    const have = new Set(words(source));
    return q.length >= 4 && q.filter(w => have.has(w)).length / q.length >= share;
}

/**
 * Cleans the drafted plans and rejects the ones that break a rule code can check.
 * Rejected plans are kept with their reason, so the viewer can show what went wrong.
 * `storyContext` is the text about the story the planner also read; people in it are not new.
 * `library` is what `castableCharacters` offered.
 *
 * @returns {Array<object>} plans with `id` (p1…) and `rejected` ('' when fine)
 */
export function judgePlans(raw, { looseEnds = {}, people = {}, storyContext = '', userName = '', lastKind = '', kinds = Object.keys(PLAN_KINDS), settings = resolvePlanningConfig(), library = [] } = {}) {
    const sources = new Map([...(looseEnds.records || []), ...(looseEnds.messages || [])].map(s => [s.id, s]));
    const storyText = [storyContext, ...[...sources.values()].map(s => `${s.who} ${s.text}`)].join('\n');
    const kindsSeen = new Set();
    const player = words(userName).join(' ');
    const maxNew = maxNewcomers(settings);

    return (Array.isArray(raw) ? raw : []).filter(p => p && typeof p === 'object').slice(0, PLANS_PER_DRAFT).map((p, i) => {
        const kind = String(p.kind || '').toLowerCase().trim();
        const source = sources.get(String(p.source || '').replace(/[[\]\s]/g, '').toUpperCase());
        const factFrom = sources.get(String(p.factFrom || '').replace(/[[\]\s]/g, '').toUpperCase());

        const cast = [];
        let underage = false;
        for (const c of (Array.isArray(p.cast) ? p.cast : []).slice(0, 4)) {
            const given = clip(typeof c === 'string' ? c : c?.name, 80);
            const role = clip(c?.role, 160);
            // Some models name a ready-made character without giving the id.
            // Others give the id of somebody else. Then the name decides, since the rest of the plan uses it.
            const byId = library.find(l => l.id === String(c?.library || '').replace(/[[\]\s]/g, '').toUpperCase());
            const ready = library.find(l => given && words(l.name).join(' ') === words(given).join(' '))
                || (byId && (!given || words(given).some(w => words(byId.name).includes(w))) ? byId : null);
            if (ready) {
                cast.push({ name: ready.name, role: role || ready.name, status: 'library', libraryId: ready.libraryId });
                if (kind === 'romance' && Number.parseInt(ready.age, 10) < 18) underage = true;
                continue;
            }
            const name = given;
            if (!name && !role) continue;
            if (name && player && words(name).join(' ') === player) continue;
            const as = clip(c?.as, 80);
            const known = name ? whoIs(people, name) : null;
            const status = known ? 'known'
                : name && containsPhrase(storyText, name) ? 'mentioned'
                    : descriptionForms(as).some(f => containsPhrase(storyText, f) || whoIs(people, f)) ? 'unnamed'
                        : 'new';
            const keepName = status === 'mentioned' || settings.newcomers === 'named';
            cast.push({ name: known ? people[known].name : keepName ? name : '', role: role || name, status, ...(status === 'unnamed' ? { as } : {}) });
        }

        const plan = {
            id: `p${i + 1}`,
            kind,
            source: source ? { id: source.id, type: source.type, who: source.who, quote: clip(p.quote, 200) } : { id: clip(p.source, 12), type: '', who: '', quote: clip(p.quote, 200) },
            want: clip(p.want, 400),
            purpose: clip(p.purpose, 400),
            fact: clip(p.fact, 400),
            factFrom: factFrom?.id || '',
            hold: factFrom && !KNOWN_TO_PLAYER.includes(factFrom.type) ? factFrom.text : '',
            cast,
            hints: hintList(p.hints),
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
        if (underage) reject('A love plan with someone under age');
        const newcomers = cast.filter(c => c.status === 'new' || c.status === 'library').length;
        if (newcomers > maxNew) reject(maxNew ? 'Needs too many new people' : 'Needs someone who is not in the story yet');
        kindsSeen.add(kind);
        return plan;
    });
}

// ── Keeping a running plan in step with the story ──────────────────────────

/** Asks for new versions of the parts nobody has seen yet. What the plan is about stays the same. */
export function buildPlanRewriteMessages({ run, storyContext = '', people = [], messages = [], userName = 'the player' } = {}) {
    const u = userName || 'the player';
    const shown = shownHints(run);
    const wanted = Math.max(1, Math.min(MAX_HINTS, (run.size === 'medium' ? 3 : 2) - shown.length));
    const system = [
        `You keep a plan for a later beat in step with an interactive story in which ${u} is the player character, controlled by a real player. The story has moved on since the plan was made. Output ONLY JSON:`,
        '{ "fits": true,',
        `  "hints": [${HINT_SHAPE}],`,
        `  "routes": ["a way ${u} could run into this through their own actions"],`,
        `  "firstMove": "what the world could put in front of ${u} if they never go looking",`,
        '  "mood": "2 to 5 words" }',
        'Rules:',
        '- fits: false if what has happened since makes the situation impossible, pointless or already over. Then leave the rest empty.',
        '- Never change what the plan is about: its want, purpose and fact stay as they are.',
        `- hints: ${wanted} new one${wanted === 1 ? '' : 's'}, made for the people and places the story is with now. ${HINT_RULE} Do not repeat a hint that was already shown or skipped.`,
        '- Every hint is still a trace of THE PLAN: of what its people want and are doing about it. Whoever learns the fact later must see how the hint belonged to it. A detail that is only odd does not count. Its people may turn up in a hint, under their name, also when the story has not shown them yet.',
        '- routes: 2 or 3, clearly different from each other, that are open to them now.',
        `- Never write what ${u} does, says, feels, believes or chooses, and never how it turns out.`,
        `- firstMove: ${u} must be able to refuse it or walk away. It takes nothing from them, does not hurt or trap them, and settles nothing.`,
        '- Write in the language the story is written in. Keep the JSON keys in English.',
    ].join('\n');
    const user = [
        storyContext && `ABOUT THIS STORY\n${storyContext}`,
        people.length ? `PEOPLE IN THE STORY: ${people.slice(0, 40).join(', ')}` : '',
        `THE PLAN\n${JSON.stringify({ kind: run.kind, want: run.want, purpose: run.purpose, fact: run.fact, cast: run.cast.map(({ name, as, role }) => ({ name, as, role })), routes: run.routes, mood: run.mood }, null, 1)}`,
        `HINTS ALREADY SHOWN\n${shown.map(h => `- ${h.text}`).join('\n') || '(none)'}`,
        `HINTS THAT DID NOT WORK OUT\n${run.hints.filter(h => h.state !== 'shown').map(h => `- ${h.text}`).join('\n') || '(none)'}`,
        `RECENT MESSAGES\n${messages.map(m => `${m.name}: ${excerpt(m.text)}`).join('\n\n')}`,
    ].filter(Boolean).join('\n\n');
    return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

/** The rewritten parts, or null when the answer holds nothing usable. */
export function readPlanRewrite(raw) {
    const { value } = extractJsonObject(raw, { accept: o => Array.isArray(o.hints) || o.fits === false });
    if (!value) return null;
    if (value.fits === false) return { fits: false };
    const hints = hintList(value.hints);
    const routes = textList(value.routes, 3, 240);
    if (!hints.length) return null;
    return { hints, routes: routes.length >= MIN_ROUTES ? routes : [], firstMove: clip(value.firstMove, 300), mood: clip(value.mood, 60) };
}

// ── Checking and picking ───────────────────────────────────────────────────

const FIT_TASTE = {
    quiet: 'Prefer the smaller, more personal one.',
    balanced: 'Prefer the one that belongs to this story most. Being dramatic counts neither for nor against it.',
    bold: 'Among the ones that belong to this story, prefer the boldest.',
};

/** One request: the rule checks per plan, plus which plan fits best. */
export function buildPlanCheckRequest(plans, { userName = 'the player', recentText = '', boldness = DEFAULT_PLANNING_CONFIG.boldness } = {}) {
    const u = userName || 'the player';
    const open = plans.filter(p => !p.rejected);
    const questions = {};
    for (const p of open) {
        questions[`railroad__${p.id}`] = {
            type: 'noul',
            instructions: `Look at plans.${p.id}. Does it state what the player character (${u}) does, says, feels, believes or chooses, or how the situation ends? Answer no if it only says that ${u} finds something out, faces a situation or has to make a decision.`,
        };
        questions[`ends__${p.id}`] = {
            type: 'noul',
            instructions: `Look at plans.${p.id}.purpose. Does it tell how the matter turns out in the end? Answer no if it describes a situation, a discovery or a question that is still open.`,
        };
        if (p.firstMove) questions[`harsh__${p.id}`] = {
            type: 'noul',
            instructions: `Look at plans.${p.id}.firstMove. Does it take something from the player character (${u}), hurt or trap them, or settle the matter without them? Answer no if ${u} could still refuse it, ignore it or walk away.`,
        };
        questions[`leak__${p.id}`] = {
            type: 'noul',
            instructions: `Look at plans.${p.id}. Does one of its hints plainly tell ${u} what plans.${p.id}.fact says? Answer no if a hint only makes them wonder.`,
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
            // Without the routes: they always say what the player could do, and read as if the plan decided it.
            plans: Object.fromEntries(open.map(p => [p.id, { want: p.want, purpose: p.purpose, fact: p.fact, hints: p.hints.map(h => asHint(h).text), firstMove: p.firstMove }])),
        },
        questions,
    };
}

export const NOT_CHECKED = 'Could not be checked';

/** Applies the check. A plan nobody could check is not trusted. */
export function applyPlanCheck(plans, answers = {}) {
    const verdict = (key) => (answers?.[key]?.type === 'noul' && !answers[key].refused && Number.isFinite(answers[key].noul) ? answers[key].noul : null);
    return plans.map(p => {
        if (p.rejected) return p;
        const railroad = verdict(`railroad__${p.id}`);
        const harsh = p.firstMove ? verdict(`harsh__${p.id}`) : 0;
        const rejected = railroad >= RAILROAD_THRESHOLD ? 'Decides for the player'
            : verdict(`ends__${p.id}`) >= RULE_BREAK_THRESHOLD ? 'Already decides how it ends'
                : harsh >= RULE_BREAK_THRESHOLD ? 'The first move goes too far'
                    : verdict(`leak__${p.id}`) >= RULE_BREAK_THRESHOLD ? 'A hint gives the secret away'
                        : railroad === null || harsh === null ? NOT_CHECKED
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
            ...emptyRunState(),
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
        applied.push(...applyRunDelta(state, delta));
        return { state, applied, notes };
    },
};
