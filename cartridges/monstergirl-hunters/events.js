/**
 * Stage 3: pressure meters, events, temples and the court. build.mjs joins this file to engine.js and
 * world.js, so all three share one scope.
 *
 * An event is stored as { id, key, race, temple, level, due }; its text and answers come from EVENTS.
 */
const REALM = {
    /** Pressure at which events of level 1, 2 and 3 become possible, and their chance per day. */
    levels: [40, 70, 100],
    chance: [25, 45, 100],
    petitionChance: 15,
    /** Every day without a new event adds this much to all of these chances. */
    perQuietDay: 6,
    /** Event sums are written for a settlement of this many people; larger ones pay and earn up to `maxWealth` times as much. */
    wealthPer: 100,
    maxWealth: 5,
    /** Days between two events from the same source, days to answer one, and most open at once. */
    rest: 4,
    daysToAnswer: 2,
    maxOpen: 3,

    scheming: { base: 2, perNoble: 1, maxNobles: 3, lawPassed: -40 },
    resistancePerDay: 2,
    /** Unrest settles at this level on its own: points per tier of each branch, less what Janne calms. */
    tension: { sub: 1, tol: 0, asc: 5, conq: 3, max: 35, perCalm: 3 },
    court: { unrest: -4, schemingAll: -5, schemingOne: -15 },
    storyPressure: 10,

    /** Nobles and fighters who help when an answer needs luck. */
    roll: { perHelper: 5, maxHelp: 15 },

    offering: { coinPerFavor: 10, max: 100 },
    worship: { perFollower: 2, humansPerFollower: 20, max: 60, perCleric: 1, maxClerics: 2 },
};

/** Blessings of the temples without an unlock list. `n` is added per tier. */
const BLESSINGS = {
    Dianthe: { key: 'train', n: 1, text: (n) => `Training gives ${n} more compliance` },
    Corvinia: { key: 'defend', n: 3, text: (n) => `+${n}% when answering raids and riots by force` },
    Hasumi: { key: 'capture', n: 2, text: (n) => `+${n}% on captures` },
    Eloise: { key: 'supplies', n: 3, text: (n) => `+${n} supplies every day` },
    Janne: { key: 'calm', n: 1, text: (n) => `Unrest falls ${n} faster every day and settles ${n * REALM.tension.perCalm} lower` },
    Rosaille: { key: 'assault', n: 3, text: (n) => `+${n}% on raids and conquests` },
};

/** How each race's Nobles push for Ascendancy, and how its wild kin fight back. */
const FLAVOR = {
    Harpy: { plot: 'has the choir rehearse new decrees under your window until half the town hums along', raid: 'swoop on the wagons from the cliffs, shrieking with laughter' },
    Dragonkin: { plot: 'offers to buy up the town debts and have every citizen appraised', raid: 'set the watchtowers alight and fly off with anything that glitters' },
    Wolfkin: { plot: 'invites the whole council into the pack and has name tags ready', raid: 'come howling out of the treeline on three sides at once' },
    Succubus: { plot: 'hosts a salon where every guest leaves having signed something', raid: 'lull the sentries with sweet dreams and empty the stores behind them' },
    Bunny: { plot: 'buys a round for the whole town and toasts to "new management"', raid: 'tunnel up under the warehouse and kick the doors out from inside' },
    Elf: { plot: 'sends a four-hundred-page treatise on why humans need gentle supervision', raid: 'turn the forest road into a maze and pick the escort apart with arrows' },
    Fox: { plot: 'slips a clause into the fine print and looks very pleased about it', raid: 'lead the patrol in circles with lantern lights while the carts vanish' },
    Bat: { plot: 'swings a pretty pendulum at council meetings and suggests everyone agree', raid: 'leave the sentries smiling blankly at a spiral chalked on the gate' },
};

const PART = 1;

/**
 * Event fields
 *   from     scheming | resistance | unrest | petition
 *   level    lowest pressure level that can cause it
 *   when     extra condition (s, race)
 *   answers  id: { label, part, coin, supplies (costs), roll (base chance), skill, win, lose }
 *   ignored  what happens when it is left unanswered
 * Changes (win, lose, ignored): coin, supplies, unrest, scheming, resistance, compliance, favor, intel,
 * humans, guests, captives, freed (bound girls who leave), hurt, region, wreck.
 */
const EVENTS = {
    // ── Noble scheming ──
    draft: {
        from: 'scheming', level: 1,
        title: 'A draft for your signature',
        text: (s, e) => `A delegation of ${e.race} Nobles ${FLAVOR[e.race].plot}. They want "${nextAscendancy(s, e.race)}" signed into law.`,
        answers: {
            hear: { label: 'Hear them out', part: PART, win: { scheming: -15, compliance: 3 } },
            gifts: { label: 'Send gifts instead', coin: 60, win: { scheming: -25 } },
            refuse: { label: 'Refuse flatly', win: { scheming: -10, compliance: -4 } },
        },
        ignored: { scheming: 10 },
    },
    fineprint: {
        from: 'scheming', level: 1,
        title: 'Curious fine print',
        text: (s, e) => `A routine trade permit turns out to have a clause on the back that grants the ${e.race} rather more than trade.`,
        answers: {
            strike: { label: 'Go through every page', part: PART, win: { scheming: -15 } },
            allow: { label: 'Let it stand, for a fee', win: { coin: 80, scheming: 12 } },
            mock: { label: 'Read it aloud at the market', roll: 50, skill: 'talk', win: { scheming: -25, unrest: -2 }, lose: { scheming: 10 } },
        },
        ignored: { coin: -40, scheming: 8 },
    },
    charm: {
        from: 'scheming', level: 1,
        title: 'A charm offensive',
        text: (s, e) => `Invitations from ${e.race} Nobles pile up on your desk: dinners, dances, private tours. Every one of them comes with a small favor to ask.`,
        answers: {
            accept: { label: 'Accept an evening', part: PART, win: { compliance: 6, scheming: 6, unrest: -2 } },
            aide: { label: 'Send an aide with flowers', coin: 30, win: { scheming: -10 } },
            decline: { label: 'Decline politely', win: { scheming: -5, compliance: -3 } },
        },
        ignored: { scheming: 8, compliance: -2 },
    },
    sermon: {
        from: 'scheming', level: 2, temple: true,
        title: 'Sermons with an agenda',
        text: (s, e) => `The Temple of ${e.temple} has begun to preach that the ${e.race} were born to lead, and attendance is excellent.`,
        answers: {
            donate: { label: 'Donate for a change of topic', coin: 80, win: { favor: 8, scheming: -20 } },
            rebuke: { label: 'Rebuke the clergy', win: { favor: -8, scheming: -15, unrest: 3 } },
            permit: { label: 'Let them preach', win: { favor: 6, scheming: 10 } },
        },
        ignored: { scheming: 12 },
    },
    council: {
        from: 'scheming', level: 2,
        title: 'A council without you',
        text: (s, e) => `${e.race} Nobles have been settling town business among themselves, quite competently, and forgot to mention it.`,
        answers: {
            preside: { label: 'Walk in and take the chair', part: PART, roll: 55, skill: 'talk', win: { scheming: -35, compliance: 3 }, lose: { scheming: 5, unrest: 3 } },
            seats: { label: 'Grant them minor seats', win: { scheming: -30, unrest: 5 } },
            disband: { label: 'Disband it', win: { scheming: -25, compliance: -8, unrest: 3 } },
        },
        ignored: { coin: -100, scheming: 8 },
    },
    ultimatum: {
        from: 'scheming', level: 3,
        title: 'The Nobles walk out',
        text: (s, e) => `No ${e.race} Noble will lift a finger until "${nextAscendancy(s, e.race)}" is law. The town notices at once.`,
        answers: {
            settle: { label: 'Buy yourself time', coin: 200, win: { scheming: -55 } },
            outwait: { label: 'Outwait them', roll: 45, skill: 'talk', win: { scheming: -65 }, lose: { coin: -100, unrest: 8, scheming: -30 } },
        },
        ignored: { coin: -150, unrest: 12, scheming: -35 },
    },

    // ── Wild resistance ──
    raid: {
        from: 'resistance', level: 1,
        title: 'Frontier raid',
        text: (s, e) => `Wild ${e.race} raiders ${FLAVOR[e.race].raid}.`,
        answers: {
            defend: { label: 'Meet them in the field', part: PART, roll: 50, skill: 'fight', win: { resistance: -10, captives: 1 }, lose: { supplies: -20, unrest: 3, hurt: 1 } },
            toll: { label: 'Leave a chest by the road', coin: 50, win: { resistance: 2 } },
            walls: { label: 'Stay behind the walls', win: { supplies: -15, unrest: 1 } },
        },
        ignored: { supplies: -30, coin: -30, unrest: 3, resistance: 4 },
    },
    sabotage: {
        from: 'resistance', level: 1,
        title: 'Sabotaged stores',
        text: (s, e) => `Axles sawn through, sacks slit, and ${e.race} tracks all around the depot.`,
        answers: {
            repair: { label: 'Pay for repairs', coin: 40, win: { unrest: -1 } },
            hunt: { label: 'Hunt the saboteurs', part: PART, roll: 50, skill: 'fight', win: { captives: 1, resistance: -6 }, lose: { supplies: -15, unrest: 2 } },
        },
        ignored: { supplies: -25, unrest: 4 },
    },
    bait: {
        from: 'resistance', level: 1,
        title: 'A very friendly envoy',
        text: (s, e) => `A smiling ${e.race} envoy offers a private truce meeting in a secluded spot. The scouts are fairly sure it is a trap.`,
        answers: {
            spring: { label: 'Spring the trap', part: PART, roll: 45, skill: 'fight', win: { captives: 2, intel: 1, resistance: -6 }, lose: { hurt: 1, resistance: 5 } },
            decline: { label: 'Decline with thanks', win: { resistance: 2 } },
        },
        ignored: { hurt: 1, unrest: 3, resistance: 3 },
    },
    breakout: {
        from: 'resistance', level: 2, when: (s, race) => headcount(s, race, 'bound') >= 4,
        title: 'Breakout',
        text: (s, e) => `Wild kin cut through the fence at night, and a group of ${e.race} girls is already running for the hills.`,
        answers: {
            chase: { label: 'Chase them down', part: PART, roll: 60, skill: 'fight', win: { resistance: -6 }, lose: { freed: 3, resistance: 4 } },
            release: { label: 'Let them go', win: { freed: 3, unrest: -3 } },
        },
        ignored: { freed: 4, unrest: 4, resistance: 4 },
    },
    rally: {
        from: 'resistance', level: 2, when: (s, race) => homeland(s, race).leader === 'wild',
        title: 'The wild ones rally',
        text: (s, e) => `The ${DATA.races[e.race].leader} is calling every free ${e.race} to her side, and they are coming.`,
        answers: {
            strike: { label: 'Strike before they gather', part: PART, supplies: 20, roll: 45, skill: 'fight', win: { resistance: -22 }, lose: { resistance: 8, hurt: 1 } },
            divide: { label: 'Bribe the lesser chiefs', coin: 90, win: { resistance: -14 } },
            fortify: { label: 'Dig in', supplies: 25, win: { unrest: -2 } },
        },
        ignored: { resistance: 12, unrest: 3 },
    },
    uprising: {
        from: 'resistance', level: 3,
        title: 'Homeland uprising',
        text: (s, e) => `The whole ${e.race} homeland is up in arms, and every colonial post in it is asking for help at once.`,
        answers: {
            hold: { label: 'Hold the line', part: PART, supplies: 30, roll: 50, skill: 'fight', win: { resistance: -40 }, lose: { region: -1, resistance: -20, hurt: 1 } },
            withdraw: { label: 'Pull back', win: { region: -1, resistance: -30 } },
        },
        ignored: { region: -1, unrest: 10, resistance: -25 },
    },

    // ── Unrest in town ──
    brawl: {
        from: 'unrest', level: 1,
        title: 'Market brawl',
        text: () => 'It began with a spilled drink and an opinion about the new laws. Now it has taken over the market square.',
        answers: {
            mediate: { label: 'Step in yourself', part: PART, win: { unrest: -10 } },
            guards: { label: 'Pay for more guards', coin: 40, win: { unrest: -7 } },
            feast: { label: 'Serve everyone dinner', supplies: 30, win: { unrest: -10 } },
        },
        ignored: { unrest: 6, coin: -20 },
    },
    rumors: {
        from: 'unrest', level: 1,
        title: 'Ugly rumors',
        text: () => 'Word has it that the Law Ledger holds a secret page. Nobody agrees on what it says, only that it is outrageous.',
        answers: {
            open: { label: 'Open the ledger to all', part: PART, win: { unrest: -8 } },
            laugh: { label: 'Invent a sillier rumor', roll: 55, skill: 'talk', win: { unrest: -10 }, lose: { unrest: 4 } },
        },
        ignored: { unrest: 5, humans: -3 },
    },
    strike: {
        from: 'unrest', level: 2,
        title: 'Guild strike',
        text: () => 'The guilds have put down their tools and picked up signs. The signs are badly spelled but very clear.',
        answers: {
            pay: { label: 'Meet their price', coin: 120, win: { unrest: -18 } },
            bargain: { label: 'Bargain all afternoon', part: PART, roll: 55, skill: 'talk', win: { unrest: -18 }, lose: { coin: -60, unrest: -4 } },
        },
        ignored: { coin: -120, unrest: 6, humans: -5 },
    },
    riot: {
        from: 'unrest', level: 3,
        title: 'Riot',
        text: () => 'Torches, barricades, and a goat wearing your second-best hat. The settlement has had enough.',
        answers: {
            concede: { label: 'Open the treasury', coin: 200, win: { unrest: -45 } },
            face: { label: 'Face the crowd', part: PART, roll: 50, skill: 'talk', win: { unrest: -50 }, lose: { coin: -100, humans: -10, unrest: -20 } },
            guards: { label: 'Send in the guard', part: PART, roll: 60, skill: 'fight', win: { unrest: -35, humans: -5 }, lose: { humans: -15, hurt: 1, unrest: -15 } },
        },
        ignored: { wreck: 1, coin: -200, humans: -15, unrest: -35 },
    },

    // ── Petitions ──
    settlers: {
        from: 'petition', level: 0,
        title: 'Families at the gate',
        text: () => 'A wagon train of human settlers asks for land, tools and a kind word.',
        answers: {
            welcome: { label: 'Set them up', coin: 40, win: { humans: 8, unrest: -1 } },
            turn: { label: 'Send them on', win: { unrest: 2 } },
        },
        ignored: { unrest: 2 },
    },
    shrine: {
        from: 'petition', level: 0, temple: true,
        title: 'A temple envoy',
        text: (s, e) => `An envoy from the Temple of ${e.temple} would like a shrine in town and has brought a floor plan.`,
        answers: {
            coin: { label: 'Fund the shrine', coin: 60, win: { favor: 12 } },
            feed: { label: 'Feed the builders', supplies: 25, win: { favor: 7 } },
            decline: { label: 'Decline', win: { favor: -4 } },
        },
        ignored: { favor: -3 },
    },
    merchant: {
        from: 'petition', level: 0,
        title: 'A merchant in a hurry',
        fixedPrice: true,
        text: () => 'A merchant has to empty three wagons before sundown and would prefer not to say why.',
        answers: {
            buy: { label: 'Buy the lot', coin: 40, win: { supplies: 70 } },
            ask: { label: 'Ask why', roll: 50, skill: 'talk', win: { coin: 60, supplies: 20 }, lose: { unrest: 2 } },
            pass: { label: 'Wave the wagons through', win: {} },
        },
        ignored: {},
    },
    festival: {
        from: 'petition', level: 0, race: (s) => Object.keys(s.laws).filter(r => tiers(s, r).tol >= 2),
        title: 'A festival request',
        text: (s, e) => `The ${e.race} citizens want to hold a festival of their own and promise that most of the town will survive it.`,
        answers: {
            sponsor: { label: 'Sponsor it', coin: 50, supplies: 15, win: { compliance: 6, guests: 2, unrest: -4 } },
            allow: { label: 'Allow it, unpaid', win: { compliance: 2, unrest: 1 } },
            forbid: { label: 'Forbid it', win: { compliance: -4 } },
        },
        ignored: { compliance: -3 },
    },
    bounty: {
        from: 'petition', level: 0, race: (s) => Object.keys(s.laws).filter(r => tiers(s, r).sub),
        title: 'The Hunter Guild has a lead',
        text: (s, e) => `Guild hunters have found fresh ${e.race} tracks and want funding before they go cold.`,
        answers: {
            fund: { label: 'Fund the hunt', coin: 40, roll: 70, skill: 'fight', win: { captives: 2 }, lose: { unrest: 1 } },
            refuse: { label: 'Save the coin', win: {} },
        },
        ignored: {},
    },
};

// ── Meters ───────────────────────────────────────────────────────────────────

const nextAscendancy = (s, race) => law(race, 'asc', Math.min(5, tiers(s, race).asc + 1)).name;

/** Nobles scheme from the end of Toleration until their race rules, unless another race already does. */
function canScheme(s, race) {
    const t = tiers(s, race);
    return t.tol >= 5 && t.asc < 5 && DATA.races[race].full && (!s.ascendant || s.ascendant === race);
}

/** Drastic laws keep a town on edge, so calm has to be worked for once races rule or homelands burn. */
function restingUnrest(s) {
    const tension = lawsInForce(s).reduce((sum, { branch }) => sum + REALM.tension[branch], 0);
    return Math.max(0, Math.min(REALM.tension.max, tension) - blessing(s, 'calm') * REALM.tension.perCalm);
}

const canResist = (s, race) => tiers(s, race).conq > 0 && tiers(s, race).conq < 5;

function nobles(s, race) {
    const isNoble = (rank) => lineOf(race, rank) === 'free' && atLeast(race, rank, 'Noble');
    return s.girls.filter(g => g.race === race && isNoble(g.rank)).length
        + Object.entries(s.pop.races[race] || {}).reduce((sum, [rank, n]) => sum + (isNoble(rank) ? n : 0), 0);
}

function addScheming(s, race, n) {
    s.scheming[race] = clamp((s.scheming[race] || 0) + n, 0, 100);
}

function raisePressure(s) {
    for (const race of Object.keys(s.laws)) {
        const present = canScheme(s, race) ? nobles(s, race) : 0;
        if (present) addScheming(s, race, REALM.scheming.base + Math.min(REALM.scheming.maxNobles, present) * REALM.scheming.perNoble);
        const h = homeland(s, race);
        if (canResist(s, race) && h.leader === 'wild') setHomeland(s, race, { resistance: clamp(h.resistance + REALM.resistancePerDay, 0, 100) });
    }
}

// ── Events ───────────────────────────────────────────────────────────────────

const sourceOf = (e) => `${EVENTS[e.key].from}.${EVENTS[e.key].from === 'petition' ? '' : e.race}`;
const patronOf = (race) => Object.keys(DATA.temples).find(id => DATA.classes[`Cleric of ${id}`].races.includes(race)) || '';

/** Everything pushing back right now, strongest first. */
function pressures(s) {
    return [
        { from: 'unrest', race: '', value: s.unrest },
        ...Object.keys(s.laws).filter(r => canScheme(s, r)).map(race => ({ from: 'scheming', race, value: s.scheming[race] || 0 })),
        ...Object.keys(s.laws).filter(r => canResist(s, r)).map(race => ({ from: 'resistance', race, value: homeland(s, race).resistance })),
    ].sort((a, b) => b.value - a.value);
}

const eventText = (s, e) => EVENTS[e.key].text(s, e);

function openEvent(s, key, race) {
    const temples = Object.keys(DATA.temples);
    const e = {
        id: (s.eventCount || 0) + 1,
        key,
        race,
        temple: EVENTS[key].temple ? patronOf(race) || temples[die(s, 0, temples.length - 1)] : '',
        due: s.day + REALM.daysToAnswer,
    };
    s.eventCount = e.id;
    s.quietDays = 0;
    s.events = [...s.events, e];
    s.lastEvents = { ...s.lastEvents, [sourceOf(e)]: { day: s.day, key } };
    log(s, `event: ${EVENTS[key].title}${race ? ` (${race})` : ''}`);
    return e;
}

/** At most one new event a day: the strongest pressure gets the first chance, petitions the last. */
function rollEvent(s) {
    if (s.events.length >= REALM.maxOpen) return null;
    const due = (chance) => die(s, 1, 100) <= chance + s.quietDays * REALM.perQuietDay;
    const rested = (source) => !s.lastEvents[source] || s.day - s.lastEvents[source].day >= REALM.rest;
    for (const p of pressures(s)) {
        const source = `${p.from}.${p.race}`;
        const level = REALM.levels.filter(n => p.value >= n).length;
        if (!level || !rested(source) || !due(REALM.chance[level - 1])) continue;
        const fits = Object.keys(EVENTS).filter(k => EVENTS[k].from === p.from && EVENTS[k].level <= level && (!EVENTS[k].when || EVENTS[k].when(s, p.race)));
        const worst = fits.filter(k => EVENTS[k].level === 3);
        const fresh = fits.filter(k => k !== s.lastEvents[source]?.key);
        const pool = worst.length ? worst : fresh.length ? fresh : fits;
        return openEvent(s, pool[die(s, 0, pool.length - 1)], p.race);
    }
    if (!rested('petition.') || !due(REALM.petitionChance)) return null;
    const options = Object.keys(EVENTS).filter(k => EVENTS[k].from === 'petition' && k !== s.lastEvents['petition.']?.key)
        .map(key => ({ key, races: EVENTS[key].race ? EVENTS[key].race(s) : [''] }))
        .filter(x => x.races.length);
    const { key, races } = options[die(s, 0, options.length - 1)];
    return openEvent(s, key, races[die(s, 0, races.length - 1)]);
}

/** A pressure that no longer exists takes its events with it: a signed law, a repeal, a broken homeland. */
function dropStaleEvents(s) {
    for (const race of Object.keys(s.scheming)) if (!canScheme(s, race)) delete s.scheming[race];
    s.events = s.events.filter(e => {
        const { from } = EVENTS[e.key];
        if (from === 'scheming') return canScheme(s, e.race);
        if (from === 'resistance') return canResist(s, e.race);
        return !e.race || Boolean(s.laws[e.race]);
    });
}

/** Signing the law they wanted calms the Nobles for a while. */
function satisfyNobles(s, race) {
    addScheming(s, race, REALM.scheming.lawPassed);
    s.events = s.events.filter(e => e.race !== race || EVENTS[e.key].from !== 'scheming');
}

// ── Consequences ─────────────────────────────────────────────────────────────

/** Moves up to n unnamed girls of one line out of the settlement, lowest ranks first. */
function releaseCrowd(s, race, n) {
    let left = n;
    for (const rank of ladder(race, 'bound')) {
        const gone = Math.min(left, s.pop.races[race]?.[rank] || 0);
        if (gone) addToCrowd(s, race, rank, -gone);
        left -= gone;
    }
    return n - left;
}

/** Applies a set of changes and returns what really happened, in words. */
function applyChanges(s, e, changes) {
    const out = [];
    const signed = (n) => `${n > 0 ? '+' : ''}${n}`;
    const steps = {
        coin: (n) => {
            const real = Math.max(n, -s.coin);
            s.coin += real;
            if (real) out.push(`${signed(real)} coin`);
        },
        supplies: (n) => {
            const real = Math.max(n, -s.supplies);
            s.supplies += real;
            if (real) out.push(`${signed(real)} supplies`);
        },
        unrest: (n) => {
            const before = s.unrest;
            s.unrest = clamp(before + n, 0, 100);
            if (s.unrest !== before) out.push(`unrest now ${s.unrest}`);
        },
        scheming: (n) => {
            addScheming(s, e.race, n);
            out.push(`${e.race} scheming now ${s.scheming[e.race]}`);
        },
        resistance: (n) => {
            setHomeland(s, e.race, { resistance: clamp(homeland(s, e.race).resistance + n, 0, 100) });
            out.push(`${e.race} resistance now ${homeland(s, e.race).resistance}`);
        },
        compliance: (n) => {
            adjustCompliance(s, e.race, n);
            out.push(`named ${e.race} girls ${signed(n)} compliance`);
        },
        favor: (n) => {
            if (n < 0 && !s.temples[e.temple]) return;
            out.push(templeFavor(s, { temple: e.temple, delta: n }).replace(/\.$/, ''));
        },
        intel: (n) => {
            setHomeland(s, e.race, { intel: Math.min(WORLD.intel.max, homeland(s, e.race).intel + n) });
            out.push('a new scouting report');
        },
        humans: (n) => {
            const real = Math.max(n, -s.pop.humans);
            s.pop.humans += real;
            if (real) out.push(`${signed(real)} humans`);
        },
        guests: (n) => {
            arrive(s, e.race, 'Guest', n);
            out.push(`${n} ${e.race} Guests arrive`);
        },
        captives: (n) => {
            arrive(s, e.race, 'Captive', n);
            out.push(`${n} ${e.race} captured`);
        },
        freed: (n) => {
            const gone = releaseCrowd(s, e.race, n);
            out.push(gone ? `${gone} ${e.race} escape into the wild` : 'nobody gets away in the end');
        },
        hurt: () => {
            const ready = s.girls.filter(g => !partyBlocker(s, g));
            const g = ready.length ? ready[die(s, 0, ready.length - 1)] : null;
            if (!g) return;
            hurtGirl(s, g);
            out.push(`${g.name} is hurt until Day ${g.hurtUntil}`);
        },
        region: (n) => {
            const held = homeland(s, e.race).territories;
            if (!held) return;
            setHomeland(s, e.race, { territories: held + n });
            out.push(`a region is lost, ${held + n}/${BALANCE.territories} held`);
        },
        wreck: () => {
            const names = Object.keys(s.buildings).filter(name => WORLD.buildings[name]);
            if (!names.length) return;
            const name = names[die(s, 0, names.length - 1)];
            s.buildings[name] -= 1;
            if (!s.buildings[name]) delete s.buildings[name];
            out.push(`${name} is ${s.buildings[name] ? 'damaged and loses a level' : 'wrecked'}`);
        },
    };
    for (const [key, n] of Object.entries(changes)) steps[key](n);
    return out.length ? `Result: ${out.join(', ')}.` : 'Nothing else changes.';
}

/** The same changes as a short forecast for the HUD. */
function forecast(e, changes) {
    const names = {
        coin: 'coin', supplies: 'supplies', unrest: 'unrest', scheming: 'scheming', resistance: 'resistance', compliance: 'compliance',
        favor: `favor with ${e.temple}`, humans: 'humans', guests: 'Guests', captives: 'captives', freed: 'escape', region: 'region',
    };
    const words = { intel: 'a scouting report', hurt: 'someone gets hurt', wreck: 'a building is wrecked' };
    return Object.entries(changes).map(([k, n]) => words[k] || (k === 'freed' ? `up to ${n} escape` : `${n > 0 ? '+' : '−'}${Math.abs(n)} ${names[k]}`)).join(', ') || 'No effect';
}

function hurtGirl(s, g) {
    g.hurtUntil = s.day + (bonuses(s).recovery ? 1 : WORLD.hurtDays);
    s.party = s.party.filter(x => x !== g.name);
}

/** Chance that a risky answer works. Trained girls help in a fight, loyal ones in an argument. */
function answerChance(s, e, a) {
    const helpers = a.skill === 'fight'
        ? s.girls.filter(g => g.cls && !partyBlocker(s, g))
        : s.girls.filter(g => g.compliance >= 70 && lineOf(g.race, g.rank) === 'free');
    const help = Math.min(REALM.roll.maxHelp, helpers.length * REALM.roll.perHelper);
    return clamp(a.roll + help + (a.skill === 'fight' ? blessing(s, 'defend') : 0), 5, 95);
}

const wealth = (s) => clamp(s.pop.humans / REALM.wealthPer, 1, REALM.maxWealth);

/** Changes or an answer of this event with its sums in proportion to the settlement. */
function scaled(s, e, x) {
    if (!x?.coin || EVENTS[e.key].fixedPrice) return x;
    return { ...x, coin: Math.round(x.coin * wealth(s) / 5) * 5 };
}

const answersOf = (s, e) => Object.fromEntries(Object.entries(EVENTS[e.key].answers).map(([id, a]) =>
    [id, { ...scaled(s, e, a), win: scaled(s, e, a.win), lose: scaled(s, e, a.lose) }]));
const ignoredOf = (s, e) => scaled(s, e, EVENTS[e.key].ignored);

function answerCost(a) {
    return [a.coin ? `${a.coin} coin` : '', a.supplies ? `${a.supplies} supplies` : '', a.part ? 'a part of the day' : ''].filter(Boolean).join(', ');
}

function answerProblem(s, a) {
    if (a.coin && s.coin < a.coin) return `costs ${a.coin} coin and the treasury holds ${s.coin}`;
    if (a.supplies && s.supplies < a.supplies) return `takes ${a.supplies} supplies and ${s.supplies} are left`;
    return a.part && partsLeft(s) < a.part ? 'takes a part of the day and none is left' : '';
}

const findAnswer = (e, text) => Object.keys(EVENTS[e.key].answers).find(id => id === norm(text) || norm(EVENTS[e.key].answers[id].label) === norm(text));

/** "3 gifts", or just "gifts" when only one open event has such an answer. */
function answerEvent(s, idIn, answerIn) {
    if (!s.events.length) fail('No event is waiting for an answer.');
    const id = toInt(idIn);
    const matches = s.events.filter(e => (!id || e.id === id) && findAnswer(e, answerIn));
    if (matches.length !== 1) {
        fail(`${matches.length ? 'Several events fit; say which.' : 'No open event has that answer.'} ${s.events.map(e => `Event ${e.id} "${EVENTS[e.key].title}": ${Object.keys(EVENTS[e.key].answers).join(', ')}`).join('; ')}.`);
    }
    const [e] = matches;
    const a = answersOf(s, e)[findAnswer(e, answerIn)];
    const problem = answerProblem(s, a);
    if (problem) fail(`"${a.label}" ${problem}.`);
    s.coin -= a.coin || 0;
    s.supplies -= a.supplies || 0;
    s.part += a.part || 0;
    s.events = s.events.filter(x => x !== e);
    const chance = a.roll ? answerChance(s, e, a) : 100;
    const won = !a.roll || die(s, 1, 100) <= chance;
    const result = applyChanges(s, e, won ? a.win : a.lose);
    log(s, `${EVENTS[e.key].title}: ${a.label}${a.roll ? (won ? ', it works' : ', it backfires') : ''}`);
    return [
        `EVENT ANSWERED: "${EVENTS[e.key].title}"${e.race ? ` (${e.race})` : ''}. The player's choice: ${a.label}${answerCost(a) ? ` (cost: ${answerCost(a)})` : ''}.`,
        a.roll ? `Outcome: ${won ? 'SUCCESS' : 'FAILURE'}.` : '',
        result,
    ].filter(Boolean).join(' ');
}

/** Events nobody answered in time run their course. They never enact a law. */
function lapseEvents(s) {
    const late = s.events.filter(e => s.day >= e.due);
    s.events = s.events.filter(e => s.day < e.due);
    return late.map(e => {
        log(s, `${EVENTS[e.key].title}: left unanswered`);
        return `Left unanswered: "${EVENTS[e.key].title}"${e.race ? ` (${e.race})` : ''}. ${applyChanges(s, e, ignoredOf(s, e))}`;
    });
}

function eventBrief(s, e) {
    const { title } = EVENTS[e.key];
    const list = Object.entries(answersOf(s, e)).map(([id, a]) => `${id} (${a.label}${answerCost(a) ? `; ${answerCost(a)}` : ''})`).join(', ');
    return `Event ${e.id} "${title}", open until the end of Day ${e.due - 1}: ${eventText(s, e)} Answers: ${list}${EVENTS[e.key].from === 'scheming' ? '. Signing the law they want settles it as well: then call only enact_law' : ''}`;
}

// ── Court ────────────────────────────────────────────────────────────────────

/** An audience for one race's Nobles, or an open one for the whole town. */
function holdCourt(s, raceIn) {
    const race = raceIn ? needRace(findRace(raceIn), raceIn) : '';
    if (s.courtDay === s.day) fail('Court has already been held today.');
    if (race && !canScheme(s, race)) fail(`The ${race} have no Nobles pressing you.`);
    spendTime(s, 'court');
    s.courtDay = s.day;
    log(s, race ? `audience with the ${race} Nobles` : 'open court');
    if (race) {
        addScheming(s, race, REALM.court.schemingOne);
        return `AUDIENCE HELD: the player receives the ${race} Nobles. Their scheming falls to ${s.scheming[race]}/100; no law was passed.`;
    }
    for (const r of Object.keys(s.scheming)) addScheming(s, r, REALM.court.schemingAll);
    s.unrest = clamp(s.unrest + REALM.court.unrest, 0, 100);
    return `COURT HELD: the player hears the people's petitions. Unrest falls to ${s.unrest}/100.`;
}

/** Lets the narrator move a meter for something the player did on screen. */
function changePressure(s, args) {
    const meter = norm(args.meter);
    const delta = clamp(toInt(args.delta), -REALM.storyPressure, REALM.storyPressure) || fail('delta must be a non-zero number.');
    if (meter === 'unrest') {
        s.unrest = clamp(s.unrest + delta, 0, 100);
        return `Unrest: ${s.unrest}/100.`;
    }
    const race = needRace(findRace(args.race), args.race);
    if (meter === 'scheming') {
        if (!canScheme(s, race)) fail(`The ${race} have no Nobles scheming for Ascendancy.`);
        addScheming(s, race, delta);
        return `${race} scheming: ${s.scheming[race]}/100.`;
    }
    if (meter !== 'resistance') fail('Meters are unrest, scheming and resistance.');
    setHomeland(s, race, { resistance: clamp(homeland(s, race).resistance + delta, 0, 100) });
    return `${race} resistance: ${homeland(s, race).resistance}/100.`;
}

/** Where humans stand, from the ladder of the one race that can rise above them. */
function humanStanding(s) {
    const asc = s.ascendant ? tiers(s, s.ascendant).asc : 0;
    if (asc >= 5) return `Subjects of ${s.ascendant} rule`;
    if (asc >= 3) return `Favored, but the ${s.ascendant} decide`;
    if (asc) return `Sharing power with the ${s.ascendant}`;
    return Object.keys(s.laws).some(r => tiers(s, r).tol >= 4) ? 'Equals of the Nobles' : 'In charge';
}

// ── Temples ──────────────────────────────────────────────────────────────────

const blessing = (s, key) => Object.keys(BLESSINGS).filter(id => BLESSINGS[id].key === key)
    .reduce((sum, id) => sum + BLESSINGS[id].n * templeTier(s, id), 0);
const followersOf = (id) => DATA.classes[`Cleric of ${id}`].races;

function offer(s, templeIn, coinIn) {
    const id = pick(Object.keys(DATA.temples), String(templeIn || '').replace(/^temple of /i, '')) || fail(`Temples: ${Object.keys(DATA.temples).join(', ')}.`);
    if (s.offered[id] === s.day) fail(`The Temple of ${id} has already received an offering today.`);
    if ((s.temples[id] || 0) >= 100) fail(`The Temple of ${id} could not think more highly of you.`);
    const favor = Math.floor(clamp(toInt(coinIn), 0, REALM.offering.max) / REALM.offering.coinPerFavor)
        || fail(`An offering is ${REALM.offering.coinPerFavor} to ${REALM.offering.max} coin.`);
    spendCoin(s, favor * REALM.offering.coinPerFavor, 'That offering');
    s.offered[id] = s.day;
    return `OFFERING: ${favor * REALM.offering.coinPerFavor} coin. ${templeFavor(s, { temple: id, delta: favor })}`;
}

/** Once a temple has any favor, its followers in town and its clergy keep adding to it. */
function worship(s) {
    const news = [];
    for (const id of Object.keys(s.temples).filter(x => s.temples[x] > 0 && s.temples[x] < 100)) {
        const followers = followersOf(id).reduce((sum, r) => sum + (r === 'Human' ? Math.floor(s.pop.humans / REALM.worship.humansPerFollower) : raceCount(s, r)), 0);
        const clerics = s.girls.filter(g => g.cls === `Cleric of ${id}`).length;
        const gain = (die(s, 1, 100) <= Math.min(REALM.worship.max, followers * REALM.worship.perFollower) ? 1 : 0)
            + Math.min(REALM.worship.maxClerics, clerics) * REALM.worship.perCleric;
        if (!gain) continue;
        const before = templeTier(s, id);
        const text = templeFavor(s, { temple: id, delta: gain });
        if (templeTier(s, id) > before) news.push(text.replace(/\.$/, ''));
    }
    return news;
}

// ── HUD data ─────────────────────────────────────────────────────────────────

function eventsView(s) {
    return s.events.map(e => {
        const def = EVENTS[e.key];
        const left = e.due - s.day;
        return {
            title: `${e.race ? `${DATA.races[e.race].icon} ` : ''}${def.title}`,
            text: eventText(s, e),
            due: left > 1 ? `${left} days left` : 'Answer today',
            ignored: `If ignored: ${forecast(e, ignoredOf(s, e))}`,
            answers: Object.entries(answersOf(s, e)).map(([id, a]) => {
                const problem = answerProblem(s, a);
                const cost = answerCost(a);
                return {
                    event: e.id,
                    answer: id,
                    label: a.label,
                    text: [
                        cost ? `Costs ${cost}.` : '',
                        a.roll ? `${answerChance(s, e, a)}%: ${forecast(e, a.win)}. Otherwise: ${forecast(e, a.lose)}.` : `${forecast(e, a.win)}.`,
                        problem ? `Not now: it ${problem}.` : '',
                    ].filter(Boolean).join(' '),
                    open: !problem,
                };
            }),
        };
    });
}

function courtView(s) {
    const waiting = RACES.flatMap(race => Object.keys(BRANCHES).map(branch => ({ race, branch, next: nextLaw(s, race, branch) })))
        .filter(x => s.laws[x.race] && x.next.reqs.some(r => r.story && !r.ok));
    const canHold = s.courtDay !== s.day && partsLeft(s) >= WORLD.actionParts.court;
    return {
        humans: humanStanding(s),
        tension: restingUnrest(s),
        note: s.courtDay === s.day ? 'Court has been held today.' : canHold ? 'Takes one part of the day.' : 'No time left today.',
        canHold,
        nobles: Object.keys(s.laws).filter(r => canScheme(s, r)).map(race => ({
            race,
            heading: `${DATA.races[race].icon} ${race} Nobles`,
            wants: `They want "${nextAscendancy(s, race)}".`,
            scheming: s.scheming[race] || 0,
            canHold,
        })),
        beats: waiting.map(({ race, branch, next }) => ({ race, branch: BRANCHES[branch], title: `${DATA.races[race].icon} ${next.law.name}`, text: next.law.reqText })),
    };
}

function templesView(s) {
    return Object.keys(DATA.temples).map(id => {
        const tier = templeTier(s, id);
        const list = DATA.temples[id].tiers;
        const bless = BLESSINGS[id];
        return {
            id,
            title: `Temple of ${id}`,
            line: `Tier ${tier}/5 · Followers: ${followersOf(id).join(', ')}`,
            favor: s.temples[id] || 0,
            unlocked: [...list.slice(0, tier).flat(), ...(tier >= 2 ? [`Class: Cleric of ${id}`, ...(DATA.classes[`Paladin of ${id}`] ? [`Class: Paladin of ${id}`] : [])] : [])],
            next: tier >= 5 ? 'Nothing left to earn.' : [
                ...(list[tier] || []),
                ...(tier === 1 ? ['clergy classes'] : []),
                ...(bless ? [bless.text(bless.n * (tier + 1))] : []),
            ].join(', '),
            blessing: bless && tier ? bless.text(bless.n * tier) : '',
            open: s.offered[id] !== s.day && (s.temples[id] || 0) < 100,
        };
    });
}
