/**
 * Monstergirl Hunters: script that runs inside the GameFramework sandbox.
 * build.mjs replaces the data marker below; keep this file free of imports and browser APIs.
 * This file: law engine, milestones, roster, campaign presets and the hooks. world.js: time, economy, expeditions.
 * events.js: pressure, events, temples, court.
 */
const DATA = /*__DATA__*/ null;

const BALANCE = {
    start: { coin: 200, supplies: 60, humans: 40, unrest: 5 },
    repeal: { coinPerTier: 40, unrestPerTier: 5, compliance: 15, complianceFreed: 30 },
    startCompliance: { free: 40, bound: 15 },
    favorPerTier: 20,
    genericCompliancePerTier: 20,
    territories: 5,
    maxNamed: 40,
};

const BRANCHES = { sub: 'Subjugation', tol: 'Toleration', asc: 'Ascendancy', conq: 'Conquest' };
const FREE_RANKS = ['Guest', 'Settler', 'Citizen', 'Patrician', 'Noble'];
const BOUND_RANKS = ['Captive', 'Slave'];
const PARTS = ['Morning', 'Afternoon', 'Evening', 'Night'];
const RACES = Object.keys(DATA.races);
/** Treatments anyone can apply from the start; the rest come from laws, gear tiers and temples. */
const BASIC_TREATMENTS = ['Collared', 'Pierced'];

const PHASES = {
    outpost: { label: 'Fresh Outpost', day: 1, races: 0, text: 'Day 1, blank Law Ledger.' },
    town: { label: 'Growing Town', day: 30, races: 1, branch: true, coin: 600, supplies: 150, humans: 120, unrest: 10, text: 'Day 30, one race halfway through a branch.' },
    ascendancy: { label: 'Brink of Ascendancy', day: 90, part: 2, races: 1, coin: 2000, supplies: 400, humans: 400, unrest: 10, scheming: 60, event: 'draft', text: 'Day 90, Toleration complete, Nobles pressing for more.' },
    conquest: { label: 'Conquest War-Camp', day: 95, part: 2, races: 1, coin: 1500, supplies: 300, humans: 250, unrest: 20, text: 'Day 95, Subjugation complete, homeland ahead.' },
    hybrid: { label: 'Hybrid Empire', day: 160, races: 2, coin: 3500, supplies: 700, humans: 600, unrest: 25, scheming: 30, text: 'Day 160, one race ruling beside you, another under Conquest.' },
};

// ── Small helpers ────────────────────────────────────────────────────────────

const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ');
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const toInt = (v, fallback = 0) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Math.round(Number(v)) : fallback);
const pick = (options, name) => options.find(x => norm(x) === norm(name)) || '';
const toList = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map(x => String(x).trim()).filter(Boolean);
const fail = (message) => { throw Object.assign(new Error(message), { rule: true }); };
const isTreatment = (name) => !/^earrings/i.test(name) && /(conditioning\+?|hairstyle|dye|tanning|transmutation|eye color)$/i.test(name);
/** Shortens a long text at a word boundary. */
const clip = (text, max) => (text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, '')}…`);
const sentence = (text) => `${String(text).replace(/\.$/, '')}.`;
/** A law's `buildings` entry is a name, or [name, level] when it raises an existing building. */
const buildingSpec = (b) => (Array.isArray(b) ? b : [b, 1]);

function findRace(text) {
    const t = norm(text);
    return RACES.find(r => norm(r) === t) || DATA.aliases[t] || RACES.find(r => `${norm(r)}s` === t || `${norm(r)}girl` === t) || '';
}

function findBranch(text) {
    const t = norm(text);
    return t ? Object.keys(BRANCHES).find(b => norm(BRANCHES[b]) === t || b === t) || '' : '';
}

/** "Fox", "fox toleration" or "Catgirl tol" → { race, branch, rest }. */
function parseRaceAndRest(text) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    const race = findRace(words[0]);
    const branch = findBranch(words[1]);
    return { race, branch, rest: words.slice(branch ? 2 : 1).join(' ') };
}

// ── State ────────────────────────────────────────────────────────────────────

function baseState() {
    return {
        version: 3,
        seed: 0,
        started: false,
        setup: { phase: 'outpost', race: '', race2: '', branch: 'tol' },
        day: 1,
        part: 0,
        coin: BALANCE.start.coin,
        supplies: BALANCE.start.supplies,
        unrest: BALANCE.start.unrest,
        title: 'Governor',
        ascendant: '',
        laws: {},
        milestones: {},
        girls: [],
        pop: { humans: BALANCE.start.humans, races: {} },
        newcomers: {},
        buildings: {},
        homelands: {},
        temples: {},
        offered: {},
        scheming: {},
        events: [],
        eventCount: 0,
        quietDays: 0,
        lastEvents: {},
        courtDay: 0,
        stock: {},
        armory: {},
        works: [],
        party: [],
        report: [],
        lastExpedition: null,
        clock: null,
        log: [],
        notice: '',
        ui: { race: 'Harpy', target: '', girl: '' },
    };
}

/** The host may call a hook before initState has run, and saves may come from older versions. */
function ensureState(raw) {
    const s = { ...baseState(), ...(raw && typeof raw === 'object' ? raw : {}) };
    delete s.view;
    return s;
}

const tiers = (s, race) => ({ sub: 0, tol: 0, asc: 0, conq: 0, ...(s.laws[race] || {}) });
const law = (race, branch, tier) => DATA.races[race][branch][tier - 1];
const homeland = (s, race) => ({ territories: 0, leader: 'wild', intel: 0, resistance: WORLD.resistance.start, ...(s.homelands[race] || {}) });
const templeTier = (s, id) => Math.floor((s.temples[id] || 0) / BALANCE.favorPerTier);
const milestoneKey = (race, branch, tier) => `${race}.${branch}.${tier}`;

function log(s, text) {
    s.log = [...s.log, `Day ${s.day}: ${text}`].slice(-12);
}

/** Every law in force, as { race, branch, tier, law }. */
function lawsInForce(s) {
    return Object.keys(s.laws).flatMap(race => Object.keys(BRANCHES).flatMap(branch =>
        DATA.races[race][branch].slice(0, tiers(s, race)[branch]).map((l, i) => ({ race, branch, tier: i + 1, law: l }))));
}

// ── Unlocks ──────────────────────────────────────────────────────────────────

/** Ranks of a race in climbing order. `bound` is the Subjugation and Conquest ladder. */
function ladder(race, line) {
    const path = DATA.races[race][line === 'bound' ? 'conq' : 'asc'];
    return [...(line === 'bound' ? BOUND_RANKS : FREE_RANKS), ...path.flatMap(l => l.ranks || [])];
}

function unlockedRanks(s, race) {
    const t = tiers(s, race);
    const opened = (branch) => DATA.races[race][branch].slice(0, t[branch]).flatMap(l => l.ranks || []);
    return [
        'Guest', ...FREE_RANKS.slice(1, 1 + t.tol), ...opened('asc'),
        'Captive', ...(t.sub ? ['Slave'] : []), ...opened('conq'),
    ];
}

const lineOf = (race, rank) => (ladder(race, 'bound').includes(rank) ? 'bound' : 'free');
const atLeast = (race, rank, min) => {
    const l = ladder(race, lineOf(race, min));
    return l.indexOf(rank) >= l.indexOf(min);
};
/** Only one girl can hold the rank an Ascendancy crowns at tier 5. */
const crownRank = (race) => DATA.races[race].asc[4]?.ranks?.[0] || '';

/** Shared tier gear, path gear and temple unlocks, split into wearable gear and treatments. */
function unlockedThings(s) {
    const names = [];
    for (const race of Object.keys(s.laws)) {
        const t = tiers(s, race);
        names.push(...DATA.races[race].gear.slice(0, Math.max(t.sub, t.tol)).flat());
    }
    const force = lawsInForce(s);
    names.push(...force.flatMap(x => x.law.items || []));
    for (const id of Object.keys(s.temples)) names.push(...DATA.temples[id].tiers.slice(0, templeTier(s, id)).flat());
    const unique = [...new Set(names)];
    return {
        gear: unique.filter(n => !isTreatment(n)),
        treatments: [...new Set([...BASIC_TREATMENTS, ...force.flatMap(x => x.law.actions || []), ...unique.filter(isTreatment)])],
    };
}

/** Construction allowed by law: name → highest level. Landmarks and holdings are granted, not built. */
function buildable(s) {
    const out = {};
    for (const [name, level] of lawsInForce(s).flatMap(x => x.law.buildings || []).map(buildingSpec)) {
        out[name] = Math.max(out[name] || 0, level);
    }
    return out;
}

/** Empty string when a girl of this race may take the class, otherwise the reason she may not. */
function classBlocker(s, race, cls) {
    const def = DATA.classes[cls];
    if (def.races.length && !def.races.includes(race)) return `${cls} is only for ${def.races.join(', ')}.`;
    const order = cls.match(/^(?:Cleric|Paladin) of (\w+)$/)?.[1];
    if (order) return templeTier(s, order) >= 2 ? '' : `${cls} needs the Temple of ${order} at tier 2.`;
    const sources = Object.keys(BRANCHES).flatMap(branch => DATA.races[race][branch]
        .map((l, i) => ({ branch, tier: i + 1, name: l.name, opens: (l.classes || []).includes(cls) }))
        .filter(x => x.opens));
    if (!sources.length || sources.some(x => tiers(s, race)[x.branch] >= x.tier)) return '';
    return `${cls} needs ${sources.map(x => `"${x.name}" (${BRANCHES[x.branch]} ${x.tier})`).join(' or ')}.`;
}

function bonuses(s) {
    const out = {};
    for (const { law: l } of lawsInForce(s)) {
        for (const [k, v] of Object.entries(l.mods || {})) out[k] = (out[k] || 0) + v;
    }
    return out;
}

// ── Requirements ─────────────────────────────────────────────────────────────

/** Subjugation is furthered by what has been done to a girl: treatments and gear. */
const marks = (g) => g.body.length + g.gear.length;
const bunnygirlGear = (templeId) => DATA.temples[templeId].tiers.flat().filter(n => /^Bunny /.test(n));

function girlMatches(g, race, f) {
    return g.race === race
        && lineOf(race, g.rank) === lineOf(race, f.min)
        && atLeast(race, g.rank, f.min)
        && (!f.cls || g.cls === f.cls)
        && (!f.tails || g.tails >= f.tails)
        && (!f.compliance || g.compliance >= f.compliance)
        && (!f.marks || marks(g) >= f.marks)
        && (f.gear || []).every(x => g.gear.includes(x))
        && (f.body || []).every(x => g.body.includes(x))
        && (!f.gearFrom || g.gear.some(x => bunnygirlGear(f.gearFrom).includes(x)));
}

const rankOnly = (f) => !['cls', 'tails', 'compliance', 'marks', 'gear', 'body', 'gearFrom'].some(k => f[k]);

function raceCount(s, race) {
    return s.girls.filter(g => g.race === race).length + Object.values(s.pop.races[race] || {}).reduce((a, b) => a + b, 0);
}

function girlLabel(race, f) {
    return [
        `${/^[AEIOU]/.test(f.min) ? 'An' : 'A'} ${f.min} ${race}`,
        f.cls ? `as ${f.cls}` : '',
        f.tails ? `with ${f.tails}+ tails` : '',
        f.compliance ? `with compliance ${f.compliance}+` : '',
        f.marks ? `with ${f.marks}+ treatments or gear` : '',
        f.body?.length ? `treated with ${f.body.join(' and ')}` : '',
        f.gear?.length ? `wearing ${f.gear.join(' and ')}` : '',
        f.gearFrom ? `wearing ${f.gearFrom}'s bunnygirl gear` : '',
    ].filter(Boolean).join(' ');
}

function checkReq(s, race, branch, tier, req) {
    const l = law(race, branch, tier);
    switch (req.k) {
        case 'girl': {
            const inCrowd = rankOnly(req) && Object.entries(s.pop.races[race] || {})
                .some(([rank, n]) => n > 0 && girlMatches({ race, rank }, race, req));
            return { ok: inCrowd || s.girls.some(g => girlMatches(g, race, req)), label: girlLabel(race, req) };
        }
        case 'building': return {
            ok: (s.buildings[req.name] || 0) >= req.level,
            label: `${req.name}${req.level > 1 ? ` level ${req.level}` : ''} built`,
        };
        case 'territories': {
            const held = homeland(s, race).territories;
            return {
                ok: held >= req.n,
                label: req.n >= BALANCE.territories ? `${race} homeland fully annexed (${held}/${req.n} regions)` : `First region of the ${race} homeland taken`,
            };
        }
        case 'leader': return { ok: homeland(s, race).leader === 'broken', label: `${DATA.races[race].leader} broken in (she is ${homeland(s, race).leader}): ${l.reqText}` };
        case 'temple': return { ok: templeTier(s, req.id) >= req.tier, label: `Temple of ${req.id} at tier ${req.tier}` };
        case 'outnumber': return {
            ok: raceCount(s, race) > s.pop.humans,
            label: `${race} girls outnumber humans (${raceCount(s, race)} to ${s.pop.humans})`,
        };
        case 'story': return { ok: Boolean(s.milestones[milestoneKey(race, branch, tier)]), label: l.reqText, story: true };
        default: return { ok: false, label: `Unknown requirement ${req.k}` };
    }
}

/** Requirements every law of a branch shares, before the law's own. */
function standardReqs(race, branch, tier) {
    if (tier < 2) return [];
    if (branch === 'tol') return [{ k: 'girl', min: FREE_RANKS[tier - 1] }];
    if (branch !== 'sub') return [];
    return [DATA.races[race].full
        ? { k: 'girl', min: 'Slave', marks: tier - 1 }
        : { k: 'girl', min: 'Slave', compliance: (tier - 1) * BALANCE.genericCompliancePerTier }];
}

const lawReqs = (race, branch, tier) => [...standardReqs(race, branch, tier), ...(law(race, branch, tier).req || [])];

/** Why a branch can't be worked on at all, regardless of the next law's requirements. */
function branchBlocker(s, race, branch) {
    const t = tiers(s, race);
    if (!DATA.races[race][branch].length) return `${race} has no ${BRANCHES[branch]} laws.`;
    if (t[branch] >= 5) return `${race} ${BRANCHES[branch]} is already complete.`;
    if (branch === 'tol' && t.sub) return `${race} is under Subjugation. Repeal it first.`;
    if (branch === 'sub' && t.tol) return `${race} is under Toleration. Repeal it first.`;
    if (branch === 'asc' && t.tol < 5) return `Ascendancy needs ${race} Toleration 5/5.`;
    if (branch === 'conq' && t.sub < 5) return `Conquest needs ${race} Subjugation 5/5.`;
    if (branch === 'asc' && s.ascendant && s.ascendant !== race) return `${s.ascendant} already holds the realm's only Ascendancy.`;
    return '';
}

function nextLaw(s, race, branch) {
    const blocker = branchBlocker(s, race, branch);
    if (blocker) return { blocker, reqs: [], ready: false };
    const tier = tiers(s, race)[branch] + 1;
    const reqs = lawReqs(race, branch, tier).map(r => checkReq(s, race, branch, tier, r));
    return { blocker: '', tier, law: law(race, branch, tier), reqs, ready: reqs.every(r => r.ok) };
}

/** Branches a race can advance right now: both basic ones at first, then its own path. */
const openBranches = (s, race) => Object.keys(BRANCHES).filter(b => !branchBlocker(s, race, b));

// ── Law actions ──────────────────────────────────────────────────────────────

function resolveBranch(s, race, branch) {
    if (branch) return branch;
    const open = openBranches(s, race);
    if (open.length === 1) return open[0];
    return fail(open.length ? `Say which branch: ${open.map(b => BRANCHES[b]).join(' or ')}.` : `${race} has no law left to enact.`);
}

function adjustCompliance(s, race, delta) {
    for (const g of s.girls) if (g.race === race) g.compliance = clamp(g.compliance + delta, 0, 100);
}

function enact(s, race, branch) {
    const next = nextLaw(s, race, branch);
    if (next.blocker) fail(next.blocker);
    const missing = next.reqs.filter(r => !r.ok);
    if (missing.length) fail(`"${next.law.name}" still needs: ${missing.map(r => r.label).join('; ')}.`);

    const { tier, law: l } = next;
    s.laws[race] = { ...tiers(s, race), [branch]: tier };
    for (const name of l.grants || []) s.buildings[name] = Math.max(1, s.buildings[name] || 0);
    if (l.mods?.compliance) adjustCompliance(s, race, l.mods.compliance);
    if (branch === 'asc') {
        s.ascendant = race;
        satisfyNobles(s, race);
    }
    if (branch === 'conq') {
        const now = homeland(s, race).resistance;
        setHomeland(s, race, { resistance: tier === 1 ? Math.max(now, WORLD.resistance.conquest) : tier === 5 ? 0 : Math.max(0, now + WORLD.resistance.perLaw) });
    }
    if (l.title) s.title = l.title;
    log(s, `enacted ${l.name} (${race} ${BRANCHES[branch]} ${tier}/5)`);

    const opens = openedBy(race, branch, tier);
    return [
        `LAW ENACTED: "${l.name}", ${race} ${BRANCHES[branch]} tier ${tier}/5.`,
        `Effect: ${sentence(l.effect)}`,
        opens.length ? `Now available: ${opens.join(', ')}.` : '',
        l.title ? `The player's new standing: ${l.title}.` : '',
        endgameNote(race, branch, tier),
    ].filter(Boolean).join(' ');
}

/** Everything one law makes available, in words. */
function openedBy(race, branch, tier) {
    const l = law(race, branch, tier);
    return [
        ...(branch === 'tol' && FREE_RANKS[tier] ? [`rank ${FREE_RANKS[tier]}`] : []),
        ...(branch === 'sub' && tier === 1 ? ['rank Slave'] : []),
        ...(l.ranks || []).map(x => `${branch === 'conq' ? 'caste' : 'rank'} ${x}`),
        ...(l.classes || []).map(x => `class ${x}`),
        ...(l.grants || []).map(x => `${x} (built)`),
        ...(l.buildings || []).map(buildingSpec).map(([name, level]) => (level > 1 ? `${name} level ${level}` : `construction of ${name}`)),
        ...(l.actions || []),
        ...(branch === 'sub' || branch === 'tol' ? DATA.races[race].gear[tier - 1] || [] : []),
        ...(l.items || []),
    ];
}

function endgameNote(race, branch, tier) {
    const { full, paths } = DATA.races[race];
    if (tier < 5 || !full) return '';
    if (branch === 'tol') return `${race} Ascendancy ("${paths.asc.title}") can now be pursued, and ${race} Nobles want it.`;
    if (branch === 'sub') return `${race} Conquest ("${paths.conq.title}") can now begin.`;
    return '';
}

const repealCost = (tier) => tier * BALANCE.repeal.coinPerTier;

function repealBlocker(s, race) {
    const t = tiers(s, race);
    if (!t.tol && !t.sub) return `${race} has no law to repeal.`;
    if (t.asc) return `${race} Ascendancy has begun; its laws can no longer be repealed.`;
    if (t.conq) return `${race} Conquest has begun; its laws can no longer be repealed.`;
    const cost = repealCost(t.tol || t.sub);
    return s.coin < cost ? `Repealing costs ${cost} coin and the treasury holds ${s.coin}.` : '';
}

function repeal(s, race) {
    const blocker = repealBlocker(s, race);
    if (blocker) fail(blocker);
    const t = tiers(s, race);
    const branch = t.tol ? 'tol' : 'sub';
    const cost = repealCost(t[branch]);
    s.coin -= cost;
    s.unrest = clamp(s.unrest + t[branch] * BALANCE.repeal.unrestPerTier, 0, 100);
    delete s.laws[race];
    // With no law behind them, ranks fall back to Guest. Captives were never ranked by law.
    for (const g of s.girls.filter(x => x.race === race && x.rank !== 'Captive')) g.rank = 'Guest';
    adjustCompliance(s, race, -(branch === 'tol' ? BALANCE.repeal.compliance : BALANCE.repeal.complianceFreed));
    const crowd = s.pop.races[race] || {};
    const ranked = Object.entries(crowd).reduce((sum, [rank, n]) => sum + (rank === 'Captive' ? 0 : n), 0);
    s.pop.races[race] = { ...(crowd.Captive ? { Captive: crowd.Captive } : {}), ...(ranked ? { Guest: ranked } : {}) };
    log(s, `repealed ${race} ${BRANCHES[branch]}`);
    return `LAWS REPEALED: every ${race} ${BRANCHES[branch]} law (was tier ${t[branch]}/5). Cost ${cost} coin; unrest is now ${s.unrest}. All ${race} girls ranked by it are Guests again and react to it.`;
}

/** Only the next law's story beat can be marked, so nothing is ticked off before its time. */
function markMilestone(s, race, onlyBranch) {
    const waiting = Object.keys(BRANCHES)
        .filter(b => !onlyBranch || b === onlyBranch)
        .map(branch => ({ branch, ...nextLaw(s, race, branch) }))
        .find(n => n.reqs.some(r => r.story && !r.ok));
    if (!waiting) fail(`${race} has no story milestone waiting.`);
    s.milestones[milestoneKey(race, waiting.branch, waiting.tier)] = s.day;
    log(s, `milestone: ${waiting.law.reqText}`);
    const ready = nextLaw(s, race, waiting.branch).ready;
    return `MILESTONE REACHED: ${waiting.law.reqText} (${race} ${BRANCHES[waiting.branch]} ${waiting.tier}, "${waiting.law.name}").${ready ? ' The law can be enacted once the player signs it.' : ''}`;
}

// ── Roster ───────────────────────────────────────────────────────────────────

function findGirl(s, name) {
    return s.girls.find(x => norm(x.name) === norm(name))
        || s.girls.find(x => norm(x.name).split(' ')[0] === norm(name))
        || fail(`Nobody named "${name}" is on the roster.`);
}

function setRank(s, g, rankIn) {
    const all = [...ladder(g.race, 'free'), ...ladder(g.race, 'bound')];
    const rank = pick(all, rankIn) || fail(`${g.race} ranks are: ${all.join(', ')}.`);
    if (!unlockedRanks(s, g.race).includes(rank)) fail(`No law allows the rank ${rank} for ${g.race} yet.`);
    if (rank === crownRank(g.race) && s.girls.some(x => x !== g && x.race === g.race && x.rank === rank)) fail(`The realm already has its ${rank}.`);
    g.rank = rank;
}

function setClass(s, g, clsIn) {
    const cls = pick(Object.keys(DATA.classes), clsIn) || fail(`Unknown class "${clsIn}".`);
    const blocker = classBlocker(s, g.race, cls);
    if (blocker) fail(blocker);
    g.cls = cls;
}

/** Puts on gear or applies a treatment. `key` is 'gear' or 'body'. */
function addThing(s, g, key, nameIn) {
    if (pick(g[key], nameIn)) return;
    const name = pick(unlockedThings(s)[key === 'gear' ? 'gear' : 'treatments'], nameIn) || fail(`"${nameIn}" is not unlocked.`);
    g[key] = [...g[key], name];
}

function toggleThing(s, g, key, nameIn) {
    const worn = pick(g[key], nameIn);
    if (!worn) {
        outfit(s, g, key, nameIn);
        return `${g[key][g[key].length - 1]} added`;
    }
    g[key] = g[key].filter(x => x !== worn);
    if (key === 'gear') s.armory[worn] = (s.armory[worn] || 0) + 1;
    return `${worn} removed`;
}

const describeGirl = (g) => `${g.name} (${g.race}, ${g.rank}${g.cls ? `, ${g.cls}` : ''})`;

function addGirl(s, args) {
    const name = String(args.name || '').trim().slice(0, 40) || fail('A name is needed.');
    const race = findRace(args.race) || fail(`Unknown race "${args.race || ''}".`);
    if (s.girls.some(g => norm(g.name) === norm(name))) fail(`${name} is already on the roster.`);
    if (s.girls.length >= BALANCE.maxNamed) fail('The roster is full. Remove someone first.');
    const g = { name, race, rank: 'Guest', cls: '', compliance: 0, body: [], gear: [], tails: race === 'Fox' ? 1 : 0, note: '' };
    if (args.rank) setRank(s, g, args.rank);
    g.compliance = BALANCE.startCompliance[lineOf(race, g.rank)];
    updateGirl(s, g, { ...args, rank: '' });
    s.girls.push(g);
    return g;
}

/** Adds a named girl. One of the unnamed arrivals of the day gets the name if there is any, so nobody counts twice. */
function recruit(s, args) {
    // The script names some arrivals itself; the narrator introducing one of them is no second girl.
    const known = s.girls.find(g => norm(g.name) === norm(args.name) && g.race === findRace(args.race));
    if (known && args.note) {
        updateGirl(s, known, { note: args.note });
        return `nobody new: ${describeGirl(known)} was already on the roster and now has this note`;
    }
    const g = addGirl(s, args);
    const line = (rank) => lineOf(g.race, rank);
    const fresh = s.newcomers[g.race]?.[line(g.rank)] || 0;
    const crowd = s.pop.races[g.race] || {};
    const from = crowd[g.rank] ? g.rank : Object.keys(crowd).find(r => line(r) === line(g.rank));
    if (!fresh || !from) return describeGirl(g);
    addToCrowd(s, g.race, from, -1);
    s.newcomers = { ...s.newcomers, [g.race]: { ...s.newcomers[g.race], [line(g.rank)]: fresh - 1 } };
    return `${describeGirl(g)}, one of the new arrivals already counted`;
}

function updateGirl(s, g, args) {
    if (args.rank) setRank(s, g, args.rank);
    if (args.class) setClass(s, g, args.class);
    for (const x of toList(args.treatment)) outfit(s, g, 'body', x);
    for (const x of toList(args.gear)) outfit(s, g, 'gear', x);
    if (args.compliance_delta) g.compliance = clamp(g.compliance + clamp(toInt(args.compliance_delta), -25, 25), 0, 100);
    if (args.tails) {
        if (g.race !== 'Fox') fail('Only Foxes count tails.');
        g.tails = clamp(toInt(args.tails, g.tails), 1, 9);
    }
    if (args.new_name) {
        const name = String(args.new_name).trim().slice(0, 40);
        if (s.girls.some(x => x !== g && norm(x.name) === norm(name))) fail(`${name} is already on the roster.`);
        s.party = s.party.map(x => (x === g.name ? name : x));
        if (s.ui.girl === g.name) s.ui = { ...s.ui, girl: name };
        g.name = name;
    }
    if (args.note) g.note = clip(String(args.note).trim(), 160);
}

// ── Settlement records ───────────────────────────────────────────────────────

function adjustPopulation(s, args) {
    const delta = toInt(args.delta);
    if (!delta) fail('delta must be a non-zero number.');
    if (['human', 'humans'].includes(norm(args.race))) {
        s.pop.humans = Math.max(0, s.pop.humans + delta);
        return `Humans: ${s.pop.humans}.`;
    }
    const race = findRace(args.race) || fail(`Unknown race "${args.race || ''}".`);
    const rank = pick(unlockedRanks(s, race), args.rank || 'Guest') || fail(`No law allows the rank ${args.rank} for ${race} yet.`);
    if (rank === crownRank(race)) fail(`${rank} belongs to one named girl.`);
    const crowd = { ...(s.pop.races[race] || {}) };
    crowd[rank] = Math.max(0, (crowd[rank] || 0) + delta);
    if (!crowd[rank]) delete crowd[rank];
    s.pop.races[race] = crowd;
    return `${race} ${rank}: ${crowd[rank] || 0}.`;
}

function templeFavor(s, args) {
    const id = pick(Object.keys(DATA.temples), String(args.temple || '').replace(/^temple of /i, '')) || fail(`Temples: ${Object.keys(DATA.temples).join(', ')}.`);
    const before = templeTier(s, id);
    s.temples[id] = clamp((s.temples[id] || 0) + clamp(toInt(args.delta), -20, 20), 0, 100);
    const after = templeTier(s, id);
    const gained = [
        ...DATA.temples[id].tiers.slice(before, after).flat(),
        ...(before < 2 && after >= 2 ? [`class Cleric of ${id}`] : []),
    ];
    return `Temple of ${id}: favor ${s.temples[id]}/100, tier ${after}.${gained.length ? ` Now available: ${gained.join(', ')}.` : ''}`;
}

// ── Campaign presets ─────────────────────────────────────────────────────────

const leadOf = (s, race) => s.girls.find(g => g.race === race)
    || addGirl(s, { name: DATA.names[race]?.[0] || `The first ${race}`, race });

/** Changes the state so that one requirement holds. Presets reach their phase through the laws themselves. */
function satisfy(s, race, branch, tier, req) {
    if (checkReq(s, race, branch, tier, req).ok) return;
    switch (req.k) {
        case 'building': s.buildings[req.name] = req.level; break;
        case 'territories': s.homelands[race] = { ...homeland(s, race), territories: req.n }; break;
        case 'leader': s.homelands[race] = { ...homeland(s, race), leader: 'broken' }; break;
        case 'temple': s.temples[req.id] = req.tier * BALANCE.favorPerTier; break;
        case 'outnumber': s.pop.races[race] = { ...s.pop.races[race], Settler: s.pop.humans + 10 }; break;
        case 'story': s.milestones[milestoneKey(race, branch, tier)] = s.day; break;
        case 'girl': groomLead(s, race, req); break;
        default: break;
    }
}

function groomLead(s, race, req) {
    const g = leadOf(s, race);
    if (lineOf(race, g.rank) !== lineOf(race, req.min) || !atLeast(race, g.rank, req.min)) setRank(s, g, req.min);
    if (req.cls) setClass(s, g, req.cls);
    g.tails = Math.max(g.tails, req.tails || 0);
    g.compliance = Math.max(g.compliance, req.compliance || 0);
    for (const x of req.gear || []) addThing(s, g, 'gear', x);
    for (const x of req.body || []) addThing(s, g, 'body', x);
    if (req.gearFrom) {
        s.temples[req.gearFrom] = Math.max(s.temples[req.gearFrom] || 0, BALANCE.favorPerTier);
        addThing(s, g, 'gear', bunnygirlGear(req.gearFrom)[0]);
    }
    const { gear } = unlockedThings(s);
    const spare = [
        ...BASIC_TREATMENTS.map(x => ['body', x]),
        ...DATA.races[race].gear.flat().filter(x => gear.includes(x)).map(x => ['gear', x]),
    ];
    for (const [key, x] of spare) if (marks(g) < (req.marks || 0)) addThing(s, g, key, x);
}

function advanceTo(s, race, branch, target) {
    for (let tier = tiers(s, race)[branch] + 1; tier <= target; tier++) {
        for (const req of lawReqs(race, branch, tier)) satisfy(s, race, branch, tier, req);
        enact(s, race, branch);
        for (const [name, level] of (law(race, branch, tier).buildings || []).map(buildingSpec)) {
            s.buildings[name] = Math.max(s.buildings[name] || 0, level);
        }
    }
}

/** Headcounts, and the leading girl's rank, once a preset race has its laws. */
function populate(s, race) {
    const t = tiers(s, race);
    const line = t.sub ? 'bound' : 'free';
    const ranks = unlockedRanks(s, race)
        .filter(r => lineOf(race, r) === line && ![crownRank(race), 'Guest', 'Captive'].includes(r));
    // A race that must outnumber humans to rise further is already well on its way.
    const swarms = t.tol && DATA.races[race].asc.some(l => (l.req || []).some(r => r.k === 'outnumber'));
    const scale = swarms ? Math.round(s.pop.humans / 3) : 3 + Math.max(t.tol, t.sub) * 3;
    const crowd = { ...(s.pop.races[race] || {}) };
    ranks.slice(0, -1).forEach((rank, i) => {
        crowd[rank] = Math.max(crowd[rank] || 0, Math.max(2, Math.round(scale / (i + 1))));
    });
    if (ranks.length === 1) crowd[ranks[0]] = scale;
    s.pop.races[race] = crowd;
    const lead = leadOf(s, race);
    setRank(s, lead, ranks[ranks.length - 1]);
    lead.compliance = Math.max(lead.compliance, 60);
}

function setupProblem({ phase: phaseId, race, race2 }) {
    const phase = PHASES[phaseId];
    if (phase.races && !race) return 'Choose a race first.';
    if (phase.races > 1 && !race2) return 'Choose the conquered race too.';
    if (phase.races > 1 && race === race2) return 'The two races must be different.';
    const needFull = phase.races && !phase.branch ? [race, race2].slice(0, phase.races) : [];
    return needFull.every(r => DATA.races[r].full) ? '' : 'This start needs races with Ascendancy and Conquest laws.';
}

function beginCampaign(s) {
    const problem = setupProblem(s.setup);
    if (problem) fail(problem);
    const { phase: phaseId, race, race2, branch } = s.setup;
    const phase = PHASES[phaseId];
    Object.assign(s, baseState(), { seed: s.seed || newSeed(), setup: s.setup, ui: s.ui, started: true, day: phase.day, part: phase.part || 0 });
    for (const key of ['coin', 'supplies', 'unrest']) if (phase[key] !== undefined) s[key] = phase[key];
    if (phase.humans) s.pop.humans = phase.humans;

    if (phaseId === 'town') advanceTo(s, race, branch, 3);
    if (phaseId === 'ascendancy') {
        advanceTo(s, race, 'tol', 5);
        // The Nobles come prepared: their law can be signed or refused from the first scene.
        for (const req of lawReqs(race, 'asc', 1)) satisfy(s, race, 'asc', 1, req);
    }
    if (phaseId === 'conquest') advanceTo(s, race, 'sub', 5);
    if (phaseId === 'hybrid') {
        advanceTo(s, race, 'tol', 5);
        advanceTo(s, race, 'asc', 3);
        advanceTo(s, race2, 'sub', 5);
        advanceTo(s, race2, 'conq', 3);
    }
    for (const r of Object.keys(s.laws)) populate(s, r);
    if (phase.races) s.ui = { ...s.ui, race };
    s.log = [];
    if (phase.scheming) addScheming(s, race, phase.scheming);
    const event = phase.event ? openEvent(s, phase.event, race) : null;
    log(s, `campaign begins: ${phase.label}`);
    const inForce = Object.keys(s.laws).map(r => lawSummary(s, r)).join('; ');
    return [
        `CAMPAIGN START: ${phase.label}, Day ${s.day}.`,
        inForce ? `Laws in force: ${inForce}.` : 'No laws enacted yet.',
        s.girls.length ? `Known girls: ${s.girls.map(describeGirl).join(', ')}.` : '',
        event ? `${eventBrief(s, event)}.` : '',
        'Fit the opening scene to this.',
    ].filter(Boolean).join(' ');
}

function setupCommand(s, text) {
    if (s.started) fail('The campaign has already begun. Use "!mg reset confirm" to start over.');
    const [key, ...rest] = String(text || '').split(/\s+/);
    const value = rest.join(' ');
    const setup = { ...s.setup };
    if (key === 'begin') return beginCampaign(s);
    if (key === 'phase') setup.phase = pick(Object.keys(PHASES), value) || fail(`Phases: ${Object.keys(PHASES).join(', ')}.`);
    else if (key === 'race' || key === 'race2') setup[key] = findRace(value) || fail(`Unknown race "${value}".`);
    else if (key === 'branch') setup.branch = ['tol', 'sub'].find(b => b === findBranch(value)) || fail('Branch is Toleration or Subjugation.');
    else fail('Use setup phase, race, race2, branch or begin.');
    s.setup = setup;
    return '';
}

// ── Commands and tool calls ──────────────────────────────────────────────────

/** Anything that changes the realm starts it, so a player who skips the setup panel gets a fresh outpost. */
function ensureStarted(s) {
    if (s.started) return;
    s.setup = { phase: 'outpost', race: '', race2: '', branch: 'tol' };
    beginCampaign(s);
}

const needRace = (race, text) => race || fail(`Unknown race "${String(text || '').trim().split(/\s+/)[0]}".`);

/** Returns the line the narrator reads, or '' when a command only changes the HUD. */
function runCommand(s, action, argsText) {
    const { race, branch, rest } = parseRaceAndRest(argsText);
    switch (action) {
        case 'setup': return setupCommand(s, argsText);
        case 'view':
            s.ui = { ...s.ui, race: needRace(race, argsText) };
            return '';
        case 'target':
            s.ui = { ...s.ui, target: needRace(race, argsText) };
            return '';
        case 'party':
            toggleParty(s, argsText);
            return '';
        case 'open':
            s.ui = { ...s.ui, girl: findGirl(s, argsText).name };
            return '';
        case 'reset':
            if (norm(argsText) !== 'confirm') fail('This erases the campaign. Use "!mg reset confirm".');
            Object.assign(s, baseState());
            return '';
        case 'status': return `STATUS REQUESTED: give the player a brief in-character report of the realm as tracked. ${statusLine(s)}`;
        default: break;
    }
    ensureStarted(s);
    switch (action) {
        case 'enact': return signLaw(s, needRace(race, argsText), branch);
        case 'repeal': return signRepeal(s, needRace(race, argsText));
        case 'endday': return endDays(s, argsText || 1);
        case 'train': return train(s, argsText);
        case 'sell': return sell(s, argsText);
        case 'buy': return buySupplies(s, argsText);
        case 'launch': {
            const [goal, ...where] = argsText.split(/\s+/);
            return launch(s, where.length ? needRace(findRace(where[0]), where[0]) : s.ui.target || s.ui.race, goal);
        }
        case 'milestone': return markMilestone(s, needRace(race, argsText), branch);
        case 'court': return holdCourt(s, argsText);
        case 'offer': return offer(s, ...argsText.split(/\s+/));
        case 'answer': {
            const [, id, answer] = argsText.match(/^(\d*)\s*(.*)$/);
            return answerEvent(s, id, answer);
        }
        case 'build': return startBuilding(s, argsText);
        case 'add': return `NEW ON THE ROSTER: ${recruit(s, { race: needRace(race, argsText), name: rest })}.`;
        case 'rank': case 'class': case 'gear': case 'treat': case 'remove': case 'rename': return girlCommand(s, action, argsText);
        default: return fail(`Unknown command "${action}". Try enact, repeal, milestone, build, train, launch, sell, buy, endday, answer, court, offer, add, rank, class, gear, treat, remove or status.`);
    }
}

/** "!mg rank Mira Vale: Citizen". Names may contain spaces, so a colon separates the value. */
function girlCommand(s, action, argsText) {
    const [name, ...rest] = String(argsText || '').split(':');
    const value = rest.join(':').trim();
    const g = findGirl(s, name);
    if (action === 'remove') {
        s.girls = s.girls.filter(x => x !== g);
        return `${g.name} leaves the roster.`;
    }
    if (!value) fail(`Write it as "!mg ${action} ${g.name}: value".`);
    if (action === 'gear' || action === 'treat') return `${g.name}: ${toggleThing(s, g, action === 'gear' ? 'gear' : 'body', value)}.`;
    if (action === 'rename') {
        const before = g.name;
        updateGirl(s, g, { new_name: value });
        return `RENAMED: ${before} is now called ${g.name}.`;
    }
    if (action === 'rank') setRank(s, g, value);
    else setClass(s, g, value);
    return `RECORD CHANGED: ${describeGirl(g)}.`;
}

function runTool(s, action, args) {
    const race = findRace(args.race);
    if (action === 'law_info') return lawInfo(s, needRace(race, args.race));
    ensureStarted(s);
    switch (action) {
        case 'enact_law': return signLaw(s, needRace(race, args.race), findBranch(args.branch));
        case 'mark_milestone': return markMilestone(s, needRace(race, args.race), findBranch(args.branch));
        case 'add_girl': return `Recorded: ${recruit(s, args)}.`;
        case 'update_girl': {
            const g = findGirl(s, args.name);
            updateGirl(s, g, args);
            return `${describeGirl(g)}, compliance ${g.compliance}.`;
        }
        case 'remove_girl': return girlCommand(s, 'remove', args.name);
        case 'build': return startBuilding(s, args.name);
        case 'train': return train(s, args.name);
        case 'launch_expedition': return launch(s, needRace(race, args.race), args.goal, toList(args.party));
        case 'end_day': return endDays(s, args.days);
        case 'sell_goods': return sell(s, args.name);
        case 'buy_supplies': return buySupplies(s, args.delta);
        case 'treasury': return treasury(s, args);
        case 'population': return adjustPopulation(s, args);
        case 'temple_favor': return templeFavor(s, args);
        case 'answer_event': return answerEvent(s, args.event, args.answer);
        case 'hold_court': return holdCourt(s, args.race);
        case 'temple_offering': return offer(s, args.temple, args.coin);
        case 'pressure': return changePressure(s, args);
        default: return fail(`Unknown action "${action}".`);
    }
}

function signLaw(s, race, branch) {
    const text = enact(s, race, resolveBranch(s, race, branch));
    spendTime(s, 'law');
    return text;
}

function signRepeal(s, race) {
    const text = repeal(s, race);
    spendTime(s, 'law');
    return text;
}

/** Runs a change on a copy: a broken rule leaves the realm exactly as it was. */
function attempt(state, change) {
    const draft = JSON.parse(JSON.stringify(state));
    try {
        const text = change(draft);
        return { state: draft, text: [text, settle(draft)].filter(Boolean).join(' '), ok: true };
    } catch (err) {
        if (!err.rule) throw err;
        return { state, text: err.message, ok: false };
    }
}

// ── Text for the narrator ────────────────────────────────────────────────────

function lawSummary(s, race) {
    const t = tiers(s, race);
    return `${race} ${Object.keys(BRANCHES).filter(b => t[b]).map(b => `${BRANCHES[b]} ${t[b]}/5`).join(' + ') || 'without laws'}`;
}

const dateLine = (s) => `Day ${s.day} (${PARTS[s.part] || 'late night, the day is spent'})`;
const statusLine = (s) => `${dateLine(s)}. ${Object.keys(s.laws).map(r => lawSummary(s, r)).join('; ') || 'No laws enacted'}. Coin ${s.coin}, supplies ${s.supplies}, unrest ${s.unrest}/100.`;

function reqStatus(reqs) {
    const missing = reqs.filter(r => !r.ok).map(r => (r.story ? `story beat "${r.label}"` : r.label));
    return missing.length ? `needs ${missing.join('; ')}` : 'ready for the player to sign';
}

function homelandText(s, race) {
    const h = homeland(s, race);
    return `${h.territories}/${BALANCE.territories} regions held, ${DATA.races[race].leader} ${h.leader}, resistance ${h.resistance}/100`;
}

function lawInfo(s, race) {
    const lines = [`${lawSummary(s, race)}. Ranks open: ${unlockedRanks(s, race).join(', ')}.`];
    for (const branch of openBranches(s, race)) {
        const n = nextLaw(s, race, branch);
        lines.push(`Next ${BRANCHES[branch]} law (${n.tier}/5) "${n.law.name}": ${sentence(n.law.effect)} Status: ${reqStatus(n.reqs)}.`);
    }
    if (tiers(s, race).conq) lines.push(`Homeland: ${homelandText(s, race)}.`);
    return lines.join(' ');
}

const crowdText = (s, race) => Object.entries(s.pop.races[race] || {}).map(([rank, n]) => `${n} ${rank}`).join(', ');
const tailText = (g) => (g.race === 'Fox' ? `${g.tails} tail${g.tails > 1 ? 's' : ''}` : '');

/** Named girls the narrator reads in full. The rest are only listed, to keep the block short. */
const MEMO_GIRLS = 12;

/** Those most likely to be on screen first: the party, the one open in the HUD, leaders, then high ranks. */
function rosterByWeight(s) {
    const weight = (g) => (s.party.includes(g.name) ? 1000 : 0) + (s.ui.girl === g.name ? 500 : 0) + (g.leader || g.rank === crownRank(g.race) ? 300 : 0)
        + ladder(g.race, lineOf(g.race, g.rank)).indexOf(g.rank) * 10 + (g.cls ? 5 : 0);
    return [...s.girls].sort((a, b) => weight(b) - weight(a));
}

function renderMemo(state) {
    const s = ensureState(state);
    const lines = [`Date: ${dateLine(s)}`];
    if (!s.started) lines.push('Setup: not chosen yet. Treat the realm as a Day 1 outpost with no laws unless the player says otherwise.');
    lines.push(`Treasury: ${s.coin} coin, ${s.supplies} supplies`, `Unrest: ${s.unrest}/100`, `Player's standing: ${s.title}`);
    for (const e of s.events) lines.push(eventBrief(s, e));
    for (const p of pressures(s).filter(x => x.from === 'scheming')) lines.push(`${p.race} Nobles scheming for Ascendancy: ${p.value}/100`);
    const governed = Object.keys(s.laws);
    if (!governed.length) lines.push('Laws: none enacted yet');
    for (const race of governed) {
        const crowd = crowdText(s, race);
        lines.push(`${lawSummary(s, race)}${crowd ? ` (besides named girls: ${crowd})` : ''}`);
        for (const branch of openBranches(s, race)) {
            const n = nextLaw(s, race, branch);
            lines.push(`  Next: ${BRANCHES[branch]} ${n.tier} "${n.law.name}", ${reqStatus(n.reqs)}`);
        }
        if (tiers(s, race).conq) lines.push(`  Homeland: ${homelandText(s, race)}`);
    }
    if (s.ascendant) lines.push(`Ascendant race: ${s.ascendant} (the only one this campaign)`);
    const built = builtList(s, 'level');
    if (built.length) lines.push(`Built: ${built.join(', ')}`);
    if (s.works.length) lines.push(`Under construction: ${storesView(s).works.join(', ')}`);
    if (Object.keys(s.stock).length) lines.push(`In store: ${goodsText(s.stock)}`);
    if (s.party.length) lines.push(`Expedition party: ${s.party.join(', ')}`);
    const temples = Object.keys(s.temples).filter(id => s.temples[id]).map(id => `${id} tier ${templeTier(s, id)}`);
    if (temples.length) lines.push(`Temples: ${temples.join(', ')}`);
    const known = rosterByWeight(s);
    for (const g of known.slice(0, MEMO_GIRLS)) {
        const extras = [tailText(g), ...g.body, ...g.gear].filter(Boolean).join(', ');
        lines.push(`- ${g.name}: ${g.race}, ${g.rank}${g.cls ? `, ${g.cls}` : ''}, compliance ${g.compliance}${extras ? `, ${extras}` : ''}${g.hurtUntil > s.day ? `, hurt until Day ${g.hurtUntil}` : ''}${g.note ? ` (${g.note})` : ''}`);
    }
    if (known.length > MEMO_GIRLS) lines.push(`Also on the roster: ${known.slice(MEMO_GIRLS).map(g => `${g.name} (${g.race})`).join(', ')}`);
    return lines.join('\n');
}

const builtList = (s, word) => Object.entries(s.buildings).map(([name, level]) => (level > 1 ? `${name} (${word} ${level})` : name));

// ── HUD data ─────────────────────────────────────────────────────────────────

function optionView(s, race, branch) {
    const n = nextLaw(s, race, branch);
    return {
        title: `${BRANCHES[branch]} ${n.tier}/5: ${n.law.name}`,
        effect: n.law.effect,
        race,
        branch: BRANCHES[branch],
        reqs: n.reqs.map(r => ({ text: `${r.ok ? '✅' : '⬜'} ${r.label}` })),
        ready: n.ready,
        story: n.reqs.some(r => r.story && !r.ok),
    };
}

/** The whole ladder of the path a race is on, or of both basic branches while none is chosen. */
function ladderView(s, race) {
    const t = tiers(s, race);
    const r = DATA.races[race];
    const path = t.tol ? ['tol', 'asc'] : t.sub ? ['sub', 'conq'] : ['sub', 'tol'];
    return path.filter(b => r[b].length).map(b => ({
        title: `${BRANCHES[b]} ${t[b]}/5${r.paths[b] ? `: ${r.paths[b].title}` : ''}`,
        laws: r[b].map((l, i) => ({ text: `${i < t[b] ? '✅' : `${i + 1}.`} ${l.name}: ${l.effect}` })),
    }));
}

function girlView(s, g) {
    const ranks = ladder(g.race, lineOf(g.race, g.rank));
    const next = ranks[ranks.indexOf(g.rank) + 1] || '';
    return {
        name: g.name,
        heading: `${DATA.races[g.race].icon} ${g.name}`,
        line: [g.race, g.rank, g.cls, tailText(g), g.hurtUntil > s.day ? `hurt until Day ${g.hurtUntil}` : ''].filter(Boolean).join(' · '),
        needs: g.leader && homeland(s, g.race).leader === 'captured' ? breakNeeds(g.race).filter(x => !g.gear.includes(x) && !g.body.includes(x)) : [],
        canTrain: g.trained !== s.day && !(g.hurtUntil > s.day) && partsLeft(s) > 0,
        compliance: g.compliance,
        body: g.body,
        gear: g.gear,
        skills: g.cls ? DATA.classes[g.cls].skills : [],
        note: g.note,
        nextRank: unlockedRanks(s, g.race).includes(next) ? next : '',
    };
}

/** Everything that can be done with the girl opened in the Roster tab. */
function girlDetail(s) {
    const g = s.girls.find(x => x.name === s.ui.girl) || s.girls[0];
    if (!g) return [];
    const { name, race } = g;
    const things = unlockedThings(s);
    const own = new Set(DATA.races[race].gear.flat());
    const gear = things.gear.filter(x => !g.gear.includes(x)).map(x => ({ name, item: x, label: `${x} (${s.armory[x] ? 'in the armory' : `${gearCost(x)} coin`})` }));
    const ranks = unlockedRanks(s, race).filter(r => r !== g.rank && lineOf(race, r) === lineOf(race, g.rank));
    return [{
        ...girlView(s, g),
        ranks: ranks.map(x => ({ name, item: x })),
        classes: Object.keys(DATA.classes).filter(c => c !== g.cls && !classBlocker(s, race, c)).map(x => ({ name, item: x })),
        worn: g.gear.map(x => ({ name, item: x })),
        treated: g.body.map(x => ({ name, item: x })),
        ownGear: gear.filter(x => own.has(x.item)),
        otherGear: gear.filter(x => !own.has(x.item)),
        treatments: things.treatments.filter(x => !g.body.includes(x)).map(x => ({ name, item: x })),
        treatmentNote: `Each costs ${WORLD.treatmentCost} coin.`,
    }];
}

function lawView(s, race) {
    const t = tiers(s, race);
    const tier = t.tol || t.sub;
    const repealable = Boolean(tier && !t.asc && !t.conq);
    return {
        race,
        heading: `${DATA.races[race].icon} ${race}`,
        desc: DATA.races[race].desc || 'The lorebook names this race without laws of its own, so it uses standard ones.',
        options: openBranches(s, race).map(b => optionView(s, race, b)),
        ladders: ladderView(s, race),
        ranks: unlockedRanks(s, race),
        repeal: repealable
            ? [{ race, note: repealBlocker(s, race) || `Costs ${repealCost(tier)} coin and ${tier * BALANCE.repeal.unrestPerTier} unrest.` }]
            : [],
    };
}

/** Display copies of the state. One-item lists are groups the HUD shows or hides as a whole. */
function buildView(s) {
    const phase = PHASES[s.setup.phase];
    const problem = setupProblem(s.setup);
    const things = unlockedThings(s);
    const options = buildable(s);
    const present = RACES.filter(x => raceCount(s, x));
    const heading = (race) => `${DATA.races[race].icon} ${race}`;
    return {
        date: dateLine(s),
        setup: { phase: phase.label, text: phase.text },
        setupSteps: s.started ? [] : [{
            races: phase.races,
            branch: phase.branch ? BRANCHES[s.setup.branch] : '',
            chosen: [s.setup.race, s.setup.race2].slice(0, phase.races).filter(Boolean).join(' + ') || 'none yet',
            problem,
            ready: !problem,
        }],
        population: [`Humans ${s.pop.humans}`, ...present.map(x => `${heading(x)} ${raceCount(s, x)}`)],
        crowds: present.filter(x => crowdText(s, x)).map(x => ({ heading: heading(x), text: crowdText(s, x) })),
        buildings: builtList(s, 'lv'),
        construction: Object.keys(options).filter(n => (s.buildings[n] || 0) < options[n])
            .filter(name => !s.works.some(w => w.name === name))
            .map(name => {
                const level = (s.buildings[name] || 0) + 1;
                return { name, label: `${level > 1 ? 'Upgrade' : 'Build'} ${name} (${buildCost(name, level)} coin)` };
            }),
        stores: storesView(s),
        expedition: expeditionView(s),
        partsLeft: `${partsLeft(s)} of ${WORLD.partsPerDay}`,
        realm: Object.keys(s.laws).map(x => ({
            race: x,
            heading: `${DATA.races[x].icon} ${lawSummary(s, x)}`,
            state: openBranches(s, x).map(b => nextLaw(s, x, b))
                .map(n => `${n.ready ? '🖋 Ready' : '⏳ Next'}: ${n.law.name}`).join(' · ') || 'Path complete',
        })),
        law: lawView(s, s.ui.race),
        girls: s.girls.map(g => girlView(s, g)),
        girl: girlDetail(s),
        hint: 'Begin a campaign in the Settlement tab, or just play: you start as a Day 1 outpost.',
        gear: things.gear,
        treatments: things.treatments,
        temples: templesView(s),
        events: eventsView(s),
        court: courtView(s),
    };
}

const withView = (s) => ({ ...s, view: buildView(s) });

// ── Hooks ────────────────────────────────────────────────────────────────────

function initState() {
    return withView(baseState());
}

const HUD_ONLY = ['setup', 'view', 'open', 'reset', 'target', 'party'];

function onBeforeGenerate(state, ctx) {
    const s = ensureState(state);
    const cmd = ctx?.command;
    if (!cmd) {
        const reminder = s.started ? clockReminder(s, ctx?.worldTime) : '';
        return { state: withView({ ...s, notice: '' }), promptInjection: reminder };
    }
    const res = attempt(s, draft => runCommand(draft, cmd.action, cmd.argsText));
    let promptInjection = '';
    if (res.ok && res.text) {
        promptInjection = `[COMMAND DONE] ${res.text} Narrate this; do not call the tool for it.`;
    } else if (!res.ok && !HUD_ONLY.includes(cmd.action)) {
        promptInjection = `[COMMAND REFUSED] ${res.text} Nothing changed. Let the player know in character why it can't happen yet.`;
    }
    return { state: withView({ ...res.state, notice: res.ok ? '' : res.text }), promptInjection };
}

function onToolCall(state, call) {
    const s = ensureState(state);
    const res = attempt(s, draft => runTool(draft, call.action, call.args || {}));
    return { state: withView(res.state), toolResult: res.ok ? { ok: true, result: res.text } : { ok: false, error: res.text } };
}
