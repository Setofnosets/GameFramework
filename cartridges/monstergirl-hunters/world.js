/**
 * Stage 2: time, economy, training and expeditions. build.mjs joins this file to engine.js, so both
 * share one scope: helpers such as fail, tiers and homeland come from there.
 */
const WORLD = {
    partsPerDay: 4,
    actionParts: { law: 1, build: 1, train: 1, court: 1, expedition: 2 },

    // Daily economy. "per 5" means for every 5 girls of the race, rounded up.
    taxPerHuman: 0.25,
    coinPerFreeGirl: 0.5,
    coinPerBoundGirl: 0.3,
    eatPerPerson: 0.1,
    farmPerHuman: 0.1,
    farmPerGirl: 0.05,
    suppliesPerProduction: 2,
    coinPerCoinMod: 15,
    landmarkCoin: 20,
    supplyPrice: 1,
    goods: { 'Harpy eggs': 4, 'Wolf pelts': 8, Foxfur: 10, Honey: 6, 'Elven wine': 9, Crystal: 12, Perfume: 10, Lumber: 3 },

    // name: [coin, days of work, coin earned per day once built]. Higher levels multiply coin and days.
    buildings: {
        'Harpy Cage': [80, 1, 0], 'Gilded Harpy Cage': [200, 2, 5], Songtower: [150, 2, 6],
        'Golden Roads': [300, 3, 20], Hoards: [250, 2, 10], Kennels: [120, 2, 5], 'Communal Kennels': [120, 2, 5],
        'One Bar Prison': [60, 1, 0], 'Petting Pole': [60, 1, 5], "Worker's Tavern": [180, 2, 15],
        'Healing fountain': [150, 2, 0], 'Petting Zoo': [150, 2, 10], 'Bat Overseer Building': [150, 2, 0], 'Crystal Caverns': [200, 3, 5],
    },
    gearCost: [15, 30, 50, 80, 120],
    templeGearCostPerTier: 25,
    pathGearCost: 100,
    treatmentCost: 5,

    /** Newcomers drawn by kin already in town: share of a tolerated race's headcount per day, plus more per arrivals bonus. */
    kinGrowth: 0.005,
    kinGrowthPerBonus: 0.015,

    train: { gain: 8, perClassPower: 2 },

    // Chance in percent to capture a girl of the race before anything else counts.
    difficulty: {
        Harpy: 45, Dragonkin: 30, Wolfkin: 45, Succubus: 40, Bunny: 55, Elf: 40, Fox: 40, Bat: 45,
        Orc: 40, Lamia: 40, Centaur: 40, Arachnid: 40, Scorpion: 40, other: 50,
    },
    goals: {
        scout: { label: 'Scout', mod: 30 },
        negotiate: { label: 'Negotiate', mod: 10 },
        capture: { label: 'Capture', mod: 0 },
        raid: { label: 'Raid', mod: 0 },
        conquer: { label: 'Seize a region', mod: -5 },
        leader: { label: 'Hunt the leader', mod: -15 },
    },
    party: { size: 3, minCompliance: 25, perGirl: 4, classBonus: 3, statsBonus: 3, sameRace: 4 },
    intel: { max: 3, bonus: 8 },
    knowledgePerTier: 2,
    resistance: { start: 20, conquest: 60, perLaw: -10, factor: 0.3 },
    /** Regions that may be held once this many Conquest laws are signed. */
    regionCap: [0, 1, 2, 3, 5, 5],
    expeditionSupplies: 10,
    hurtDays: 2,
};

// ── Chance ───────────────────────────────────────────────────────────────────

const newSeed = () => Math.floor(Math.random() * 2147483646) + 1;

/** Seeded, so the same turn gives the same roll however often it is replayed. */
function rand(s) {
    if (!s.seed) s.seed = newSeed();
    s.seed = (s.seed * 48271) % 2147483647;
    return s.seed / 2147483647;
}

const die = (s, lo, hi) => lo + Math.floor(rand(s) * (hi - lo + 1));

// ── Time ─────────────────────────────────────────────────────────────────────

const partsLeft = (s) => Math.max(0, WORLD.partsPerDay - s.part);

/** Uses up part of the day, or refuses when too little of it is left. */
function spendTime(s, what) {
    const cost = WORLD.actionParts[what];
    if (partsLeft(s) < cost) {
        fail(partsLeft(s) ? `That takes ${cost} parts of the day and only ${partsLeft(s)} is left. End the day first.` : 'The day is spent. End it first.');
    }
    s.part += cost;
}

function spendCoin(s, coin, what) {
    if (s.coin < coin) fail(`${what} costs ${coin} coin and the treasury holds ${s.coin}.`);
    s.coin -= coin;
}

// ── Economy ──────────────────────────────────────────────────────────────────

const perFive = (n) => Math.ceil(Math.max(0, n) / 5);

function headcount(s, race, line) {
    const crowd = Object.entries(s.pop.races[race] || {}).reduce((sum, [rank, n]) => sum + (lineOf(race, rank) === line ? n : 0), 0);
    return crowd + s.girls.filter(g => g.race === race && lineOf(race, g.rank) === line).length;
}

/** What one ordinary day brings in and uses up, before chance and shortages. */
function dailyFlow(s) {
    const races = RACES.filter(r => raceCount(s, r));
    const girls = races.reduce((sum, r) => sum + raceCount(s, r), 0);
    const flow = {
        coin: s.pop.humans * WORLD.taxPerHuman,
        supplies: s.pop.humans * WORLD.farmPerHuman + girls * WORLD.farmPerGirl - (s.pop.humans + girls) * WORLD.eatPerPerson,
        goods: {},
    };
    for (const r of races) flow.coin += headcount(s, r, 'free') * WORLD.coinPerFreeGirl + headcount(s, r, 'bound') * WORLD.coinPerBoundGirl;
    for (const [name, level] of Object.entries(s.buildings)) {
        flow.coin += WORLD.buildings[name] ? WORLD.buildings[name][2] * level : WORLD.landmarkCoin;
    }
    for (const { race, branch, law: l } of lawsInForce(s)) {
        // Annexed land keeps producing even where few girls of the race live in the settlement.
        const hands = perFive(Math.max(raceCount(s, race), branch === 'conq' ? homeland(s, race).territories * 5 : 0));
        for (const [mod, n] of Object.entries(l.mods || {})) {
            if (mod === 'produce:Coin') flow.coin += n * WORLD.coinPerCoinMod;
            else if (mod.startsWith('produce:')) flow.goods[mod.slice(8)] = (flow.goods[mod.slice(8)] || 0) + n * hands;
            else if (mod === 'production') flow.supplies += n * hands * WORLD.suppliesPerProduction;
        }
    }
    flow.supplies += blessing(s, 'supplies');
    if (s.unrest >= 70) flow.coin /= 2;
    return { coin: Math.round(flow.coin), supplies: Math.round(flow.supplies), goods: flow.goods };
}

function addGoods(s, goods) {
    for (const [name, n] of Object.entries(goods)) if (n > 0) s.stock[name] = (s.stock[name] || 0) + n;
}

const goodsText = (goods) => Object.entries(goods).filter(([, n]) => n > 0).map(([name, n]) => `${n} ${name}`).join(', ');

function sell(s, nameIn) {
    const everything = ['', 'all'].includes(norm(nameIn));
    const name = everything ? '' : pick(Object.keys(s.stock), nameIn) || fail(`There is no ${nameIn} in store.`);
    const sold = everything ? s.stock : { [name]: s.stock[name] };
    const coin = Object.entries(sold).reduce((sum, [good, n]) => sum + n * WORLD.goods[good], 0);
    if (!coin) fail('There is nothing in store to sell.');
    const text = goodsText(sold);
    s.stock = everything ? {} : Object.fromEntries(Object.entries(s.stock).filter(([good]) => good !== name));
    s.coin += coin;
    return `SOLD: ${text} for ${coin} coin.`;
}

function buySupplies(s, amountIn) {
    const amount = clamp(toInt(amountIn), 0, 1000) || fail('Say how many supplies to buy.');
    spendCoin(s, amount * WORLD.supplyPrice, `${amount} supplies`);
    s.supplies += amount;
    return `BOUGHT: ${amount} supplies for ${amount * WORLD.supplyPrice} coin.`;
}

/** Story income and expenses the rules don't cover: bribes, gifts, fines, rewards. */
function treasury(s, args) {
    const coin = clamp(toInt(args.coin), -300, 300);
    const supplies = clamp(toInt(args.supplies), -100, 100);
    if (!coin && !supplies) fail('Give a coin or supplies amount.');
    if (s.coin + coin < 0) fail(`The treasury holds only ${s.coin} coin.`);
    s.coin += coin;
    s.supplies = Math.max(0, s.supplies + supplies);
    return `Treasury: ${s.coin} coin, ${s.supplies} supplies.`;
}

function gearCost(name) {
    const tierOf = (lists) => lists.findIndex(items => items.includes(name)) + 1;
    const raceTier = Math.min(...RACES.map(r => tierOf(DATA.races[r].gear)).filter(Boolean), 9);
    if (raceTier < 9) return WORLD.gearCost[raceTier - 1];
    const templeTierOf = Object.values(DATA.temples).map(t => tierOf(t.tiers)).find(Boolean);
    return templeTierOf ? templeTierOf * WORLD.templeGearCostPerTier : WORLD.pathGearCost;
}

/** Puts gear on a girl or treats her: from the armory if a piece is there, otherwise paid for. */
function outfit(s, g, key, nameIn) {
    if (pick(g[key], nameIn)) return;
    addThing(s, g, key, nameIn);
    const name = g[key][g[key].length - 1];
    if (key === 'gear' && s.armory[name]) {
        s.armory[name] -= 1;
        if (!s.armory[name]) delete s.armory[name];
        return;
    }
    spendCoin(s, key === 'gear' ? gearCost(name) : WORLD.treatmentCost, name);
}

// ── Training ─────────────────────────────────────────────────────────────────

/** Most tails a Fox can be taught under current laws; wild elders may arrive with more. */
const tailCap = (s) => Math.max(1, raceBonus(s, 'Fox', 'tails'));

function raceBonus(s, race, mod) {
    return lawsInForce(s).filter(x => x.race === race).reduce((sum, x) => sum + (x.law.mods?.[mod] || 0), 0);
}

function train(s, name) {
    const g = findGirl(s, name);
    if (g.hurtUntil > s.day) fail(`${g.name} is recovering until Day ${g.hurtUntil}.`);
    if (g.trained === s.day) fail(`${g.name} has already trained today.`);
    spendTime(s, 'train');
    g.trained = s.day;
    const before = g.compliance;
    g.compliance = clamp(g.compliance + WORLD.train.gain + raceBonus(s, g.race, 'classPower') * WORLD.train.perClassPower + blessing(s, 'train'), 0, 100);
    const newTail = g.race === 'Fox' && lineOf('Fox', g.rank) === 'free' && g.tails < tailCap(s);
    if (newTail) g.tails += 1;
    return `TRAINING: the player spends time with ${describeGirl(g)}. Compliance ${before} to ${g.compliance}.${newTail ? ` A new tail awakens; she now has ${g.tails}.` : ''}`;
}

// ── Construction ─────────────────────────────────────────────────────────────

const buildCost = (name, level) => WORLD.buildings[name][0] * level;

/** Says which law would allow the building, or what can be built instead. */
function buildRefusal(s, nameIn, options) {
    for (const race of RACES) for (const branch of Object.keys(BRANCHES)) {
        const i = (DATA.races[race][branch] || []).findIndex(l => (l.buildings || []).some(b => norm(buildingSpec(b)[0]) === norm(nameIn)));
        if (i >= 0) return `"${nameIn}" needs the law "${law(race, branch, i + 1).name}" (${race} ${BRANCHES[branch]} ${i + 1}) first.`;
    }
    const open = options.filter(x => !s.buildings[x]);
    return `There is no building "${nameIn}". ${open.length ? `The laws allow: ${open.join(', ')}.` : 'The current laws allow nothing new to build.'}`;
}

function startBuilding(s, nameIn) {
    const options = buildable(s);
    const name = pick(Object.keys(options), nameIn) || fail(buildRefusal(s, nameIn, Object.keys(options)));
    const level = (s.buildings[name] || 0) + 1;
    if (s.works.some(w => w.name === name)) fail(`${name} is already under construction.`);
    if (level > options[name]) fail(`${name} can't be raised beyond level ${level - 1} under current laws.`);
    spendCoin(s, buildCost(name, level), level > 1 ? `${name} level ${level}` : name);
    spendTime(s, 'build');
    const days = WORLD.buildings[name][1] * level;
    s.works.push({ name, level, days });
    return `CONSTRUCTION STARTED: ${name}${level > 1 ? ` level ${level}` : ''}, ready in ${days} day${days > 1 ? 's' : ''}.`;
}

// ── End of day ───────────────────────────────────────────────────────────────

function addToCrowd(s, race, rank, n) {
    const crowd = { ...(s.pop.races[race] || {}) };
    crowd[rank] = (crowd[rank] || 0) + n;
    if (crowd[rank] <= 0) delete crowd[rank];
    s.pop.races[race] = crowd;
}

/** Unnamed newcomers. Until the next day ends, the narrator may still give them names. */
function arrive(s, race, rank, n) {
    addToCrowd(s, race, rank, n);
    const line = lineOf(race, rank);
    const fresh = s.newcomers[race] || {};
    s.newcomers = { ...s.newcomers, [race]: { ...fresh, [line]: (fresh[line] || 0) + n } };
}

/** Headcounts climb on their own: newcomers settle in, and a few rise while the ranks above are thin. */
function driftRanks(s, race) {
    const open = unlockedRanks(s, race).filter(r => r !== crownRank(race));
    for (const line of ['free', 'bound']) {
        const steps = ladder(race, line).filter(r => open.includes(r));
        const crowd = () => s.pop.races[race] || {};
        if (steps.length < 2) continue;
        const entering = Math.min(2, crowd()[steps[0]] || 0);
        if (entering) {
            addToCrowd(s, race, steps[0], -entering);
            addToCrowd(s, race, steps[1], entering);
        }
        for (let i = steps.length - 2; i > 0; i--) {
            if ((crowd()[steps[i]] || 0) > 2 * (crowd()[steps[i + 1]] || 0) + 1) {
                addToCrowd(s, race, steps[i], -1);
                addToCrowd(s, race, steps[i + 1], 1);
                break;
            }
        }
    }
}

function arrivals(s) {
    const came = [];
    if (s.unrest < 40 && s.supplies > 0) {
        // Settlers come in groups now and then: the same two every morning is no news.
        const humans = die(s, 1, 3) === 1 ? Math.round(3 * (s.pop.humans * 0.005 + rand(s))) : 0;
        s.pop.humans += humans;
        if (humans) came.push(`${humans} human${humans > 1 ? 's' : ''}`);
    }
    for (const race of Object.keys(s.laws)) {
        const t = tiers(s, race);
        const extra = raceBonus(s, race, 'arrivals');
        const chance = t.tol ? 25 + t.tol * 7 + extra * 15 : extra * 20;
        if (die(s, 1, 100) > chance) continue;
        const kin = t.tol ? Math.round(raceCount(s, race) * (WORLD.kinGrowth + extra * WORLD.kinGrowthPerBonus)) : 0;
        const n = die(s, 1, 2 + extra) + kin;
        const rank = t.tol ? (raceBonus(s, race, 'domesticated') ? 'Settler' : 'Guest') : 'Captive';
        arrive(s, race, rank, n);
        came.push(`${n} ${race} (${rank})`);
    }
    return came;
}

function endOneDay(s) {
    s.newcomers = {};
    const flow = dailyFlow(s);
    const news = [];
    s.coin += flow.coin;
    addGoods(s, flow.goods);
    news.push(`Income ${flow.coin} coin${goodsText(flow.goods) ? `, ${goodsText(flow.goods)}` : ''}; supplies ${flow.supplies >= 0 ? '+' : ''}${flow.supplies}`);

    const stores = s.supplies + flow.supplies;
    s.supplies = Math.max(0, stores);
    if (stores < 0) {
        s.unrest = clamp(s.unrest + 5, 0, 100);
        for (const g of s.girls) g.compliance = clamp(g.compliance - 3, 0, 100);
        news.push('SHORTAGE: the stores are empty and people go hungry; unrest rises');
    } else {
        const rest = restingUnrest(s);
        s.unrest = s.unrest > rest ? Math.max(rest, s.unrest - 1 - blessing(s, 'calm')) : Math.min(rest, s.unrest + 1);
    }

    for (const w of s.works) w.days -= 1;
    for (const w of s.works.filter(x => x.days <= 0)) {
        s.buildings[w.name] = Math.max(s.buildings[w.name] || 0, w.level);
        news.push(`Finished: ${w.name}${w.level > 1 ? ` level ${w.level}` : ''}`);
    }
    s.works = s.works.filter(w => w.days > 0);

    for (const race of Object.keys(s.laws)) driftRanks(s, race);
    const came = arrivals(s);
    if (came.length) news.push(`Arrivals: ${came.join(', ')}`);
    news.push(...worship(s));
    raisePressure(s);

    s.day += 1;
    s.part = 0;
    const back = s.girls.filter(g => g.hurtUntil === s.day).map(g => g.name);
    if (back.length) news.push(`Recovered: ${back.join(', ')}`);
    const lapsed = lapseEvents(s);
    dropStaleEvents(s);
    return [`Day ${s.day - 1}: ${news.join('. ')}.`, ...lapsed].join(' ');
}

function endDays(s, daysIn) {
    const days = clamp(toInt(daysIn, 1) || 1, 1, 7);
    s.report = [];
    let event = null;
    // Whatever happens, the player gets to react to it: an event ends a longer rest early.
    while (s.report.length < days && !event) {
        s.report.push(endOneDay(s));
        event = rollEvent(s);
        if (!s.events.length) s.quietDays += 1;
    }
    log(s, 'a new day begins');
    const passed = s.report.length;
    return [
        `DAY ENDED${days > 1 ? ` (${passed} of ${days} days pass)` : ''}. ${s.report.join(' ')} It is now ${dateLine(s)}.`,
        event ? `NEW EVENT. ${eventBrief(s, event)}. Play it out on screen and leave the choice to the player.` : '',
    ].filter(Boolean).join(' ');
}

/** GameFramework keeps its own clock. When that one moves on and this one hasn't, say so once. */
function clockReminder(s, worldTime) {
    const world = toInt(String(worldTime || '').match(/day\s*(\d+)/i)?.[1]);
    if (!world) return '';
    const seen = s.clock;
    s.clock = { world, day: s.day };
    if (!seen || world <= seen.world || s.day > seen.day) return '';
    return `[DAY CHECK] The scene seems to have moved on ${world - seen.world} day(s), but the ledger still says ${dateLine(s)}. If a day really ended, call end_day; otherwise keep to the ledger.`;
}

// ── Expeditions ──────────────────────────────────────────────────────────────

const partyOf = (s) => s.party.map(name => s.girls.find(g => g.name === name)).filter(Boolean);

function partyBlocker(s, g) {
    if (g.leader && homeland(s, g.race).leader !== 'broken') return `${g.name} would turn on the party.`;
    if (g.hurtUntil > s.day) return `${g.name} is recovering until Day ${g.hurtUntil}.`;
    if (g.compliance < WORLD.party.minCompliance) return `${g.name} needs compliance ${WORLD.party.minCompliance} to be taken along.`;
    return '';
}

function toggleParty(s, name) {
    const g = findGirl(s, name);
    if (s.party.includes(g.name)) {
        s.party = s.party.filter(x => x !== g.name);
        return;
    }
    const blocker = partyBlocker(s, g);
    if (blocker) fail(blocker);
    if (partyOf(s).length >= WORLD.party.size) fail(`A party takes at most ${WORLD.party.size} named girls.`);
    s.party = [...s.party, g.name];
}

/** Why a goal makes no sense for this race right now, or ''. */
function goalBlocker(s, race, goal) {
    const t = tiers(s, race);
    const h = homeland(s, race);
    if (goal === 'negotiate' && t.conq) return `The ${race} homeland is at war and won't talk.`;
    if (['capture', 'raid'].includes(goal) && t.asc) return `${race} rule here now; their kin are not prey.`;
    if (!['conquer', 'leader'].includes(goal)) return '';
    if (!DATA.races[race].conq.length) return `The ${race} have no homeland to conquer.`;
    if (!t.conq) return `Conquest of the ${race} homeland has not begun.`;
    if (goal === 'conquer') {
        if (h.territories >= BALANCE.territories) return `The ${race} homeland is fully annexed.`;
        return h.territories >= WORLD.regionCap[t.conq] ? 'The next Conquest law must be signed before more land can be held.' : '';
    }
    if (h.leader !== 'wild') return `The ${DATA.races[race].leader} is already ${h.leader}.`;
    return t.conq < 3 ? `Hunting the ${DATA.races[race].leader} needs Conquest 3.` : '';
}

/** Chance of success with every part that went into it, so the HUD can show its reasons. */
function odds(s, race, goal, party) {
    const t = tiers(s, race);
    const h = homeland(s, race);
    const b = bonuses(s);
    const hostile = ['capture', 'conquer', 'leader'].includes(goal);
    const parts = [
        [race, WORLD.difficulty[race] ?? WORLD.difficulty.other],
        [WORLD.goals[goal].label, WORLD.goals[goal].mod],
        ['Scouting reports', goal === 'scout' ? 0 : h.intel * WORLD.intel.bonus],
        ['Known race', Math.max(t.tol, t.sub) * WORLD.knowledgePerTier],
        ['Blessing', goal === 'capture' ? blessing(s, 'capture') : ['raid', 'conquer'].includes(goal) ? blessing(s, 'assault') : 0],
        ['Capture laws', hostile ? (b.capture || 0) + raceBonus(s, race, 'captureRace') : 0],
        ['Fox hunts', hostile && race === 'Fox' && b.foxHunts ? 10 : 0],
        ['Wolfkin trackers', hostile && party.some(g => g.race === 'Wolfkin') ? b.captureWithRace || 0 : 0],
        ['Aerial scouts', goal === 'scout' && b.scouting ? 15 : 0],
        ['Good name', goal === 'negotiate' ? t.tol * 4 - t.sub * 8 : 0],
        ['Party', party.reduce((sum, g) => sum + WORLD.party.perGirl + (g.cls ? WORLD.party.classBonus : 0) + Math.floor(g.compliance / 25)
            + raceBonus(s, g.race, 'stats') * WORLD.party.statsBonus + (g.race === race ? WORLD.party.sameRace : 0), 0)],
        ['Resistance', -Math.round(h.resistance * WORLD.resistance.factor)],
    ].filter(([, n]) => n);
    return { chance: clamp(parts.reduce((sum, [, n]) => sum + n, 0), 5, 95), parts };
}

function outcomeOf(roll, chance) {
    if (roll <= Math.ceil(chance / 5)) return 'triumph';
    if (roll <= chance) return 'success';
    return roll > chance + (100 - chance) * 0.7 ? 'ambush' : 'setback';
}

function freeName(s, race) {
    const taken = s.girls.map(g => norm(g.name));
    const pool = [...(DATA.names[race] || []), ...DATA.moreNames].filter(n => !taken.includes(norm(n)));
    return pool.length ? pool[die(s, 0, pool.length - 1)] : '';
}

/** A girl worth a name joins the roster; with a full roster she joins the crowd instead. */
function notable(s, race, rank) {
    const name = s.girls.length < BALANCE.maxNamed ? freeName(s, race) : '';
    if (!name) {
        addToCrowd(s, race, rank, 1);
        return `one more ${race}`;
    }
    const g = addGirl(s, { name, race, rank });
    // War drives out the multi-tailed elders that Conquest 3 asks for.
    if (race === 'Fox') g.tails = die(s, tiers(s, race).conq ? 2 : 1, 3);
    conditionCaptive(s, g);
    return `${describeGirl(g)}, a notable one`;
}

/** Bat laws condition every captive on arrival. */
function conditionCaptive(s, g) {
    const depth = lineOf(g.race, g.rank) === 'bound' ? bonuses(s).conditionOnCapture || 0 : 0;
    if (!depth) return;
    g.body.push(depth > 1 ? 'Deep Conditioning' : 'Shallow Conditioning');
    g.compliance = clamp(g.compliance + (depth > 1 ? 30 : 15), 0, 100);
}

function loot(s, race, scale) {
    const good = DATA.races[race].good;
    const goods = good ? { [good]: die(s, 2, 5) * scale } : {};
    const coin = die(s, 25, 60) * scale;
    const supplies = die(s, 5, 15) * scale;
    s.coin += coin;
    s.supplies += supplies;
    addGoods(s, goods);
    return [`${coin} coin`, `${supplies} supplies`, goodsText(goods)].filter(Boolean).join(', ');
}

const setHomeland = (s, race, change) => { s.homelands[race] = { ...homeland(s, race), ...change }; };

function rewards(s, race, goal, great) {
    const h = homeland(s, race);
    // The first of her kind to come home is always somebody.
    // During a Fox war so is the first with several tails, since Conquest 3 needs one.
    const elderNeeded = race === 'Fox' && tiers(s, race).conq > 0;
    const named = great || !s.girls.some(g => g.race === race && !g.leader && (!elderNeeded || g.tails >= 2));
    if (goal === 'scout') {
        setHomeland(s, race, { intel: Math.min(WORLD.intel.max, h.intel + (great ? 2 : 1)) });
        return `Scouting reports now ${homeland(s, race).intel}/${WORLD.intel.max}.${great ? ` Found on the way: ${loot(s, race, 1)}.` : ''}`;
    }
    if (goal === 'negotiate') {
        const n = die(s, 1, 3);
        arrive(s, race, 'Guest', n);
        return `${n} ${race} come${n > 1 ? '' : 's'} back as Guest${n > 1 ? 's' : ''}${named ? `, and with them ${notable(s, race, 'Guest')}` : ''}.`;
    }
    if (goal === 'capture') {
        const n = die(s, 1, 2);
        arrive(s, race, 'Captive', n);
        return `${n} ${race} captured${named ? `, and with them ${notable(s, race, 'Captive')}` : ''}.`;
    }
    if (goal === 'raid') return `Plunder: ${loot(s, race, great ? 2 : 1)}.`;
    if (goal === 'conquer') {
        setHomeland(s, race, { territories: h.territories + 1, resistance: Math.max(0, h.resistance - (great ? 10 : 5)) });
        return `A region is taken; ${h.territories + 1}/${BALANCE.territories} held. Plunder: ${loot(s, race, great ? 2 : 1)}.`;
    }
    const leader = { name: DATA.races[race].leader, race, rank: 'Captive', cls: '', compliance: 5, body: [], gear: [], tails: race === 'Fox' ? 9 : 0, note: 'Wild leader of her kin', leader: true };
    conditionCaptive(s, leader);
    s.girls.push(leader);
    setHomeland(s, race, { leader: 'captured', resistance: Math.max(0, h.resistance - 10) });
    return `The ${leader.name} is captured and on the roster.${breakNeeds(race).length ? ` To break her in she still needs: ${breakNeeds(race).join(', ')}.` : ''}`;
}

/** Taking girls or goods from a race that was promised tolerance costs trust at home. */
function betrayal(s, race, goal) {
    if (!['capture', 'raid'].includes(goal) || !tiers(s, race).tol) return '';
    s.unrest = clamp(s.unrest + 4, 0, 100);
    adjustCompliance(s, race, -3);
    return ` The tolerated ${race} at home are outraged.`;
}

function losses(s, race, party, ambushed) {
    const h = homeland(s, race);
    setHomeland(s, race, { resistance: Math.min(100, h.resistance + (ambushed ? 6 : 3)) });
    if (!ambushed) {
        const g = party.length ? party[die(s, 0, party.length - 1)] : null;
        if (g) g.compliance = clamp(g.compliance - 3, 0, 100);
        return `The party returns empty-handed${g ? `, ${g.name} shaken (compliance ${g.compliance})` : ''}.`;
    }
    const coin = Math.min(s.coin, die(s, 10, 30));
    const supplies = Math.min(s.supplies, die(s, 5, 15));
    s.coin -= coin;
    s.supplies -= supplies;
    s.unrest = clamp(s.unrest + 3, 0, 100);
    const g = party.length ? party[die(s, 0, party.length - 1)] : null;
    if (g) hurtGirl(s, g);
    return `Ambushed: ${coin} coin and ${supplies} supplies lost${g ? `, and ${g.name} is hurt until Day ${g.hurtUntil}` : ''}.`;
}

function launch(s, race, goalIn, names) {
    const goal = Object.keys(WORLD.goals).find(g => g === norm(goalIn) || norm(WORLD.goals[g].label) === norm(goalIn))
        || fail(`Expedition goals: ${Object.keys(WORLD.goals).join(', ')}.`);
    const blocker = goalBlocker(s, race, goal);
    if (blocker) {
        const open = Object.keys(WORLD.goals).filter(g => !goalBlocker(s, race, g));
        const first = DATA.races[race].conq.length && !tiers(s, race).conq && ['conquer', 'leader'].includes(goal) ? ` The player must sign "${law(race, 'conq', 1).name}" first.` : '';
        fail(`${blocker}${first}${open.length ? ` Goals possible now: ${open.join(', ')}.` : ''}`);
    }
    // Officers and other people of the story may come along; only girls on the roster sway the odds.
    const onRoster = (name) => s.girls.some(g => [norm(g.name), norm(g.name).split(' ')[0]].includes(norm(name)));
    const escort = (names || []).filter(name => !onRoster(name));
    if (names?.length) {
        s.party = [];
        for (const name of names.filter(onRoster)) if (!s.party.includes(findGirl(s, name).name)) toggleParty(s, name);
    }
    const party = partyOf(s);
    for (const g of party) if (partyBlocker(s, g)) fail(partyBlocker(s, g));
    if (s.supplies < WORLD.expeditionSupplies) fail(`An expedition needs ${WORLD.expeditionSupplies} supplies and ${s.supplies} are left.`);
    spendTime(s, 'expedition');
    s.supplies -= WORLD.expeditionSupplies;

    const { chance } = odds(s, race, goal, party);
    const roll = die(s, 1, 100);
    let outcome = outcomeOf(roll, chance);
    // "Expeditions can always land": the party is never caught off guard on arrival.
    if (outcome === 'ambush' && bonuses(s).alwaysLand) outcome = 'setback';
    const won = outcome === 'triumph' || outcome === 'success';
    // Reports go stale once they have been acted on.
    if (goal !== 'scout' && homeland(s, race).intel) setHomeland(s, race, { intel: homeland(s, race).intel - 1 });
    const result = won ? rewards(s, race, goal, outcome === 'triumph') : losses(s, race, party, outcome === 'ambush');
    const anger = betrayal(s, race, goal);
    s.ui = { ...s.ui, target: race };
    s.lastExpedition = { title: `${DATA.races[race].icon} ${WORLD.goals[goal].label}: ${race}`, text: `Rolled ${roll} against ${chance}: ${outcome}. ${result}` };
    log(s, `${WORLD.goals[goal].label} (${race}): ${outcome}`);
    return `EXPEDITION (${WORLD.goals[goal].label}, ${race} territory) with ${party.length ? party.map(describeGirl).join(', ') : 'guards only'}: ${outcome.toUpperCase()}. ${result}${anger}${escort.length ? ` Not on the roster, so only along as escort: ${escort.join(', ')}.` : ''} This outcome is final; play out how it happened.`;
}

// ── Wild leaders ─────────────────────────────────────────────────────────────

const breakNeeds = (race) => [...(DATA.races[race].breakIn?.gear || []), ...(DATA.races[race].breakIn?.body || [])];

/** Follow-ups of any change: a captured leader who has had everything done to her is broken in. */
function settle(s) {
    const news = [];
    for (const race of Object.keys(s.homelands)) {
        if (homeland(s, race).leader !== 'captured') continue;
        const g = s.girls.find(x => x.leader && x.race === race);
        if (!g) {
            setHomeland(s, race, { leader: 'wild' });
            news.push(`The ${DATA.races[race].leader} is free again and rallies her kin.`);
        } else if (breakNeeds(race).every(x => g.gear.includes(x) || g.body.includes(x))) {
            setHomeland(s, race, { leader: 'broken', resistance: Math.max(0, homeland(s, race).resistance - 20) });
            g.compliance = Math.max(g.compliance, 50);
            log(s, `${g.name} is broken in`);
            news.push(`The ${DATA.races[race].leader} is broken in; ${race} resistance crumbles.`);
        }
    }
    s.party = s.party.filter(name => s.girls.some(g => g.name === name));
    dropStaleEvents(s);
    return news.join(' ');
}

// ── HUD data ─────────────────────────────────────────────────────────────────

function expeditionView(s) {
    const race = s.ui.target || s.ui.race;
    const h = homeland(s, race);
    const party = partyOf(s);
    const canGo = partsLeft(s) >= WORLD.actionParts.expedition && s.supplies >= WORLD.expeditionSupplies;
    return {
        race,
        heading: `${DATA.races[race].icon} ${race}`,
        resistance: h.resistance,
        intel: `${h.intel}/${WORLD.intel.max}`,
        war: tiers(s, race).conq ? [{ held: h.territories, leader: `${DATA.races[race].leader}: ${h.leader}` }] : [],
        party: party.map(g => g.name),
        candidates: s.girls.filter(g => !partyBlocker(s, g)).map(g => ({ name: g.name, label: `${s.party.includes(g.name) ? '✓ ' : '+ '}${g.name}` })),
        note: canGo ? `Takes ${WORLD.actionParts.expedition} parts of the day and ${WORLD.expeditionSupplies} supplies.`
            : s.supplies < WORLD.expeditionSupplies ? 'Not enough supplies to set out.' : 'Too little of the day is left. End it first.',
        goals: Object.keys(WORLD.goals).filter(goal => !goalBlocker(s, race, goal)).map(goal => {
            const o = odds(s, race, goal, party);
            return {
                goal,
                race,
                label: WORLD.goals[goal].label,
                chance: o.chance,
                parts: o.parts.map(([name, n]) => `${name} ${n > 0 ? '+' : ''}${n}`),
                canGo,
            };
        }),
        last: s.lastExpedition ? [s.lastExpedition] : [],
    };
}

function storesView(s) {
    const flow = dailyFlow(s);
    return {
        perDay: [`${flow.coin >= 0 ? '+' : ''}${flow.coin} coin`, `${flow.supplies >= 0 ? '+' : ''}${flow.supplies} supplies`, ...Object.entries(flow.goods).map(([g, n]) => `+${n} ${g}`)],
        stock: Object.entries(s.stock).map(([name, n]) => ({ name, label: `Sell ${n} ${name} (${n * WORLD.goods[name]} coin)` })),
        works: s.works.map(w => `${w.name}${w.level > 1 ? ` lv ${w.level}` : ''}: ${w.days} day${w.days > 1 ? 's' : ''}`),
        armory: Object.entries(s.armory).map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)),
    };
}
