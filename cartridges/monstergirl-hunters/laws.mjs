/**
 * What each lorebook law means to the script: the things it unlocks and the things it requires.
 * Law names, effect texts, gear tiers and class abilities are NOT written here; build.mjs reads them
 * from the lorebook and fails if a name below does not appear in it.
 *
 * Law fields
 *   ranks      ranks or castes this tier opens
 *   items      path-exclusive gear (shared tier 1-5 gear comes from the lorebook list)
 *   classes    classes opened for the race
 *   buildings  may be constructed; [name, level] raises the level an existing one can reach
 *   grants     built at once when the law passes (landmarks, colonial holdings)
 *   actions    treatments that become possible
 *   mods       bonuses, summed by the engine
 *   title      the player's court title
 *   req        requirements on top of the branch's standard ones
 *
 * Race fields
 *   leader     the wild leader Conquest 4 is about
 *   breakIn    what that law says must be done to her once captured
 *   good       what raids on the homeland bring home besides coin
 *
 * Requirement kinds
 *   noble(f) / bound(f)  a girl of the race matching every filter
 *   building(name, n)    something built        territories(n)  homeland regions held, 0-5
 *   leaderBroken()       wild leader taken      temple(id, n)   temple tier
 *   outnumber()          race outnumbers humans
 *   story()              the lorebook's own sentence, marked as a milestone when it happens on screen
 */
const noble = (f = {}) => ({ k: 'girl', min: 'Noble', ...f });
const bound = (f = {}) => ({ k: 'girl', min: 'Slave', ...f });
const building = (name, level = 1) => ({ k: 'building', name, level });
const territories = (n) => ({ k: 'territories', n });
const leaderBroken = () => ({ k: 'leader' });
const temple = (id, tier) => ({ k: 'temple', id, tier });
const outnumber = () => ({ k: 'outnumber' });
const story = () => ({ k: 'story' });

export const ANNOTATIONS = {
    Harpy: {
        entry: 'Harpies',
        leader: 'Cliff-Matriarch',
        breakIn: { gear: ['Falconry Hood'] },
        good: 'Harpy eggs',
        sub: [
            { actions: ['Clip Wings'], mods: { compliance: 10 } },
            { buildings: ['Harpy Cage'], actions: ['Declaw'] },
            { buildings: ['Songtower'], classes: ['Songbird'] },
            { mods: { capture: 10 } },
            { buildings: ['Gilded Harpy Cage'], mods: { classPower: 1 } },
        ],
        tol: [
            { mods: { compliance: 10 } },
            { mods: { 'produce:Harpy eggs': 1 } },
            { buildings: ['Songtower'], mods: { domesticated: 1 } },
            { classes: ['Songmage'], buildings: [['Songtower', 2]] },
            { buildings: [['Songtower', 3]], mods: { stats: 1 } },
        ],
        asc: [
            { req: [noble(), building('Songtower', 3)], ranks: ['Cantor'], items: ['Baton of Command'] },
            { req: [story()], items: ['Choir Robes of Hasumi'] },
            { req: [temple('Hasumi', 2)], grants: ['Grand Song-Cathedral'], classes: ['Choir Prelate'] },
            { req: [noble({ cls: 'Choir Prelate' }), story()], ranks: ['Choir-Matriarch'], items: ['Resonance Diadem'] },
            { req: [story()], ranks: ['Seraph of Hasumi'], title: 'First Listener' },
        ],
        conq: [
            { req: [building('Gilded Harpy Cage')], ranks: ['Hooded Raptor'], items: ['Talon-Jesses'] },
            { req: [territories(1)], grants: ['Aerie Garrison'], items: ['Imperial Falconry Hood'] },
            { req: [bound({ min: 'Hooded Raptor' }), story()], classes: ['Imperial Falcon'], items: ['Obedience Chimes'] },
            { req: [leaderBroken()], ranks: ['Crown Falcon'], grants: ['Grand Imperial Mews'] },
            { req: [territories(5)], mods: { capture: 10, scouting: 1 } },
        ],
    },
    Dragonkin: {
        entry: 'Dragonkin',
        leader: 'Elder Wyrm-Queen',
        breakIn: { gear: ['Frost collar'], body: ['Cut Tail'] },
        good: '',
        sub: [
            { mods: { compliance: 10 } },
            { req: [bound({ cls: 'Maid' })], mods: { compliance: 10 } },
            { req: [bound({ cls: 'Maid', gear: ['Frost collar'] })], actions: ['Cut Tail'] },
            { actions: ['Lung Reduction'] },
            { req: [bound({ cls: 'Maid', compliance: 90 })], mods: { compliance: 10 } },
        ],
        tol: [
            { mods: { compliance: 10 } },
            { classes: ['Auromancer'] },
            { buildings: ['Golden Roads'] },
            { buildings: ['Hoards'], mods: { compliance: 10 } },
            { mods: { stats: 1 } },
        ],
        asc: [
            { req: [noble(), building('Hoards')], ranks: ['Vault-Lady'], items: ["Auromancer's Scepter"] },
            { req: [story()], items: ['Sovereign Collar of Gold'] },
            { req: [story()], grants: ['Grand Gilded Vault-Palace'], classes: ['Hoard Sovereign'], ranks: ['Hoard-Matriarch'] },
            { req: [story()], items: ['Crown-Jewel Chains'] },
            { req: [story()], ranks: ['Hoard-Empress'], title: 'Crown-Jewel Consort' },
        ],
        conq: [
            { req: [bound({ cls: 'Maid', compliance: 90, gear: ['Frost collar'] })], ranks: ['Frost-Maid'], items: ['Hoard-Breaker Ledger'] },
            { req: [territories(1)], grants: ['Caldera Plunder-Camp'], items: ['Glacial Master-Collar'] },
            { req: [building('Caldera Plunder-Camp'), story()], grants: ['Volcanic Dragonmaid Academy'], classes: ['Imperial Dragonmaid'], items: ['Imperial Latex Maid-Uniform'] },
            { req: [leaderBroken()], ranks: ['Vault-Chattel'] },
            { req: [territories(5)], mods: { 'produce:Coin': 1 } },
        ],
    },
    Wolfkin: {
        entry: 'Wolfkin',
        leader: 'Forest Alpha',
        breakIn: { body: ['Defang', 'Inhibitor Chips'] },
        good: 'Wolf pelts',
        sub: [
            { mods: { compliance: 10 } },
            { actions: ['Enforced Barking'], mods: { 'produce:Wolf pelts': 1 } },
            { mods: { captureWithRace: 10 } },
            { actions: ['Inhibitor Chips', 'Defang'] },
            { buildings: ['Kennels'], mods: { classPower: 1 } },
        ],
        tol: [
            { mods: { compliance: 10 } },
            { classes: ['Druid'] },
            { buildings: ['Communal Kennels'], mods: { domesticated: 1 } },
            { mods: { 'produce:Wolf pelts': 1 } },
            { mods: { stats: 1 } },
        ],
        asc: [
            { req: [noble(), building('Communal Kennels')], ranks: ['Den-Beta'], items: ["Alpha's Pelt-Mantle"] },
            { req: [story()], items: ['Omega Velvet Collar'] },
            { req: [noble({ cls: 'Druid' }), story()], grants: ['Grand Communal Den'], classes: ['Pack Alpha'], ranks: ['Pack-Matriarch'] },
            { req: [temple('Asena', 2), story()], items: ['Moonlit Chase-Leash'] },
            { req: [story()], ranks: ['Grand Alpha'], title: 'Head-Omega' },
        ],
        conq: [
            { req: [building('Kennels'), bound({ cls: 'Pet' })], ranks: ['Kennelled Hound'], items: ["Master's Whistle"] },
            { req: [territories(1)], grants: ['Inhibitor Kennel-Fort'], items: ['Alpha-Breaker Chip'] },
            { req: [bound({ body: ['Inhibitor Chips'] }), story()], classes: ['Imperial Warhound'], items: ['Colonial Hunting-Harness'], mods: { capture: 10 } },
            { req: [leaderBroken()], ranks: ['Pack-Stock'], grants: ['Grand Imperial Kennels'] },
            { req: [territories(5)], mods: { 'produce:Wolf pelts': 2, capture: 5 } },
        ],
    },
    Succubus: {
        entry: 'Succubus',
        leader: 'Coven-Queen',
        breakIn: { gear: ['Brain Rewriter'], body: ['Dehorning'] },
        good: 'Perfume',
        sub: [
            { mods: { compliance: 10 } },
            { mods: { 'produce:Perfume': 1 } },
            { actions: ['Defang', 'Dehorning'] },
            { mods: { arrivals: 1 } },
            { items: ['Succubus Perfume'] },
        ],
        tol: [
            { mods: { compliance: 10 } },
            { classes: ['Drain Mage'] },
            { mods: { domesticated: 1, stats: 1 } },
            { mods: { compliance: 10 } },
            { mods: { compliance: 10, stats: 1 } },
        ],
        asc: [
            { req: [noble(), temple('Liliana', 1)], ranks: ['Pleasure-Deacon'], items: ['Censer of Velvet Haze'] },
            { req: [noble({ cls: 'Drain Mage' }), story()], items: ["Cardinal's Lust-Vestments"] },
            { req: [story()], grants: ['Velvet Basilica'], classes: ['Lust Cardinal'], ranks: ['Lust-Cardinal'] },
            { req: [story()], items: ['Mitre of Endless Desire'] },
            { req: [story()], ranks: ['Arch-Pontiff of Liliana'], title: 'High Devotee' },
        ],
        conq: [
            { req: [story()], ranks: ['Pleasure-Chattel'], items: ['Imperial Bathhouse Collar'] },
            { req: [territories(1), bound({ body: ['Dehorning'] })], grants: ['Garrison Bathhouse'], items: ['Restraint Silk-Veil'] },
            { req: [bound({ body: ['Dehorning'], gear: ['Joywire', 'Mark of Slavery'] })], classes: ['Imperial Courtesan'], items: ['Colonial Joywire-Crown'] },
            { req: [leaderBroken()], ranks: ['Bathhouse-Stock'], grants: ['Grand Imperial Pleasure-Palace'] },
            { req: [territories(5)], mods: { 'produce:Coin': 2, arrivals: 1 } },
        ],
    },
    Bunny: {
        entry: 'Bunny',
        leader: 'Warren-Mother',
        breakIn: { gear: ['Locked Heels'], body: ['Pierced'] },
        good: '',
        sub: [
            { mods: { compliance: 10 } },
            { classes: ['Waitress'], mods: { classPower: 1 } },
            { buildings: ['One Bar Prison', 'Petting Pole'] },
            { req: [bound({ body: ['Pierced'] })], actions: ['Calve Weakening'] },
            { req: [bound({ gearFrom: 'Liliana' })], mods: { classPower: 1 } },
        ],
        tol: [
            { mods: { compliance: 10 } },
            { classes: ['Waitress'], actions: ['Heel training'] },
            { mods: { domesticated: 1, arrivals: 1 } },
            { buildings: ["Worker's Tavern"] },
            { classes: ['Assassin'], mods: { stats: 1 } },
        ],
        asc: [
            { req: [noble(), building("Worker's Tavern")], ranks: ['Pit-Boss'], items: ['Loaded Dice of Liliana'] },
            { req: [outnumber()], items: ['High-Roller Bunnysuit'] },
            { req: [noble({ cls: 'Assassin' }), story()], grants: ['Grand Velvet Casino-Palace'], classes: ['Stiletto Matron'], ranks: ['Syndicate Matron'] },
            { req: [story()], items: ['Velvet Stiletto-Blades'] },
            { req: [story()], ranks: ['Grand Warren-Don'], title: 'House-Stud' },
        ],
        conq: [
            { req: [building('One Bar Prison'), building('Petting Pole')], ranks: ['Free-Use Bunny'], items: ['Master Thigh-Cuffs'] },
            { req: [territories(1), bound({ body: ['Calve Weakening'] })], grants: ['Highway Free-Use Tavern'], items: ['Franchise Locked-Heels'] },
            { req: [bound({ body: ['Calve Weakening'], gearFrom: 'Liliana' })], classes: ['Flagship Bunny'], items: ['Golden Petting-Pole'] },
            { req: [leaderBroken()], ranks: ['Bar-Chattel'], grants: ['Grand Imperial Warren-Casino'] },
            { req: [territories(5)], mods: { 'produce:Coin': 2, compliance: 5 } },
        ],
    },
    Elf: {
        entry: 'Elf',
        leader: 'Elder Forest-Queen',
        breakIn: { gear: ['Chastity Harness'], body: ['Pierced'] },
        good: 'Honey',
        sub: [
            { mods: { compliance: 10 } },
            { req: [bound({ body: ['Pierced'] })], buildings: ['Healing fountain'] },
            { actions: ['Blood Submission'] },
            { mods: { compliance: 10 } },
            { mods: { 'produce:Honey': 1 } },
        ],
        tol: [
            { mods: { compliance: 10 } },
            { classes: ['Sharpshooter', 'Ranger'] },
            { mods: { domesticated: 1, 'produce:Lumber': 1 } },
            { mods: { 'produce:Elven wine': 1 } },
            { mods: { stats: 1 } },
        ],
        asc: [
            { req: [noble()], ranks: ['Grove-Priestess'], items: ['Ivory Shrinemaiden Regalia'] },
            { req: [story()], items: ["Dianthe's Chastity-Key"] },
            { req: [story()], grants: ['Ivory Temple-Grove'], classes: ['High Shrinemaiden'], ranks: ['Arch-Shrinemaiden'] },
            { req: [story()], items: ['Sovereign Vibrating Staff'] },
            { req: [story()], ranks: ['High Oracle of Dianthe'], title: 'Temple-Ward' },
        ],
        conq: [
            { req: [bound({ body: ['Pierced'] })], ranks: ['Pierced Maiden'], items: ['Imperial Ear-Studs of Shame'] },
            { req: [territories(1), bound({ body: ['Pierced'] })], grants: ['Colonial Healing Fountain & Apiary'], items: ['Golden Honey-Harness'], mods: { 'produce:Honey': 2 } },
            { req: [bound({ body: ['Blood Submission'] })], classes: ['Humbled Shrine-Thrall'], items: ['Blood-Submission Circlet'] },
            { req: [leaderBroken()], ranks: ['Fountain-Serf'], grants: ['Grand Imperial Healing Pavilion'] },
            { req: [territories(5)], mods: { 'produce:Honey': 2, recovery: 1 } },
        ],
    },
    Fox: {
        entry: 'Fox',
        leader: 'Nine-Tailed Elder',
        breakIn: {},
        good: 'Foxfur',
        sub: [
            { mods: { compliance: 10 } },
            { classes: ['Pet'], mods: { 'produce:Foxfur': 1 } },
            { mods: { foxHunts: 1 } },
            { buildings: ['Petting Zoo'] },
            { mods: { classPower: 1, 'produce:Foxfur': 1 } },
        ],
        tol: [
            { mods: { compliance: 10 } },
            { mods: { tails: 2 } },
            { mods: { tails: 1, domesticated: 1 } },
            { mods: { tails: 2 } },
            { mods: { tails: 4, stats: 1 } },
        ],
        asc: [
            { req: [noble({ tails: 5 })], ranks: ['Five-Tail Councilor'], items: ['Contract of Hidden Ink'] },
            { req: [noble({ tails: 7 })], items: ['Kitsune Illusion-Fan'] },
            { req: [noble({ tails: 9 })], grants: ['Grand Kitsune Shrine-Palace'], classes: ['Nine-Tailed Sovereign'], ranks: ['Seven-Tail Regent'] },
            { req: [story()], items: ['Brush of Sacred Tails'] },
            { req: [story()], ranks: ['Celestial Nine-Tailed Empress'], title: 'Head Tail-Groomer' },
        ],
        conq: [
            { req: [building('Petting Zoo')], ranks: ['Show-Fox'], items: ['Lantern of Truth'] },
            { req: [territories(1)], grants: ['Colonial Hunt-Estate'], items: ['Gilded Armor of the Gullible'] },
            { req: [bound({ tails: 2, gear: ['Ponyboots'] }), bound({ tails: 2, gear: ['Ballet Boots'] })], classes: ['Prize Vixen'], items: ['Sovereign Ponyboots'] },
            { req: [leaderBroken()], ranks: ['Zoo-Pet'], grants: ['Grand Imperial Petting-Zoo'] },
            { req: [territories(5)], mods: { 'produce:Coin': 2, 'produce:Foxfur': 2 } },
        ],
    },
    Bat: {
        entry: 'Bat',
        leader: 'Hypno-Queen',
        breakIn: { body: ['Clip Wings', 'Deep Conditioning'] },
        good: 'Crystal',
        sub: [
            { mods: { compliance: 10 } },
            { mods: { conditionOnCapture: 1 } },
            { buildings: ['Bat Overseer Building'], actions: ['Declaw', 'Clip Wings'] },
            { mods: { alwaysLand: 1 } },
            { mods: { conditionOnCapture: 2 } },
        ],
        tol: [
            { mods: { compliance: 10 } },
            { mods: { alwaysLand: 1 } },
            { buildings: ['Crystal Caverns'], mods: { domesticated: 1, 'produce:Crystal': 1 } },
            { classes: ['Hypnomancer'] },
            { mods: { stats: 1 } },
        ],
        asc: [
            { req: [noble({ cls: 'Hypnomancer' }), building('Crystal Caverns')], ranks: ['Whisper-Lady'], items: ['Pendant of Endless Spirals'] },
            { req: [story()], items: ['Sovereign Hypno-Set'] },
            { req: [noble({ cls: 'Hypnomancer' }), story()], grants: ['Spiral Sanctuary'], classes: ['Spiral Sovereign'], ranks: ['Trance-Matron'] },
            { req: [temple('Hasumi', 2), story()], items: ['Whispering Crystal-Diadem'] },
            { req: [story()], ranks: ['Spiral Sovereign'], title: 'Puppet-Consort' },
        ],
        conq: [
            { req: [building('Bat Overseer Building')], ranks: ['Hypno-Drone'], items: ['Imperial Clarity-Visor'] },
            { req: [territories(1)], grants: ['Imperial Crystal Quarry'], items: ['Echolocation Beacon'], mods: { 'produce:Crystal': 2 } },
            { req: [bound({ body: ['Clip Wings', 'Drone Conditioning+'], gear: ['Hypno Set'] })], classes: ['Imperial Drone-Overseer'], items: ['Master Drone-Earrings'] },
            { req: [leaderBroken()], ranks: ['Crystal-Thrall'], grants: ['Grand Subterranean Conditioning-Nexus'] },
            { req: [territories(5)], mods: { alwaysLand: 1, 'produce:Crystal': 2 } },
        ],
    },
};

/** Races the lorebook names without laws. Wording follows the pattern of the detailed races. */
const GENERIC_LAWS = {
    sub: [
        ['{race} Subjugation', 'Increased collar compliance', { mods: { compliance: 10 } }],
        ['{race} Labor Duties', 'Assigned work raises settlement output', { mods: { production: 1 } }],
        ['{race} Obedience Drills', 'Increased collar compliance', { mods: { compliance: 10 } }],
        ['{race} Hunting Permits', 'Higher capture chance against this race', { mods: { captureRace: 10 } }],
        ['{race} Taming', 'Increased compliance and output', { mods: { compliance: 10, production: 1 } }],
    ],
    tol: [
        ['{race} Toleration', 'Increased compliance', { mods: { compliance: 10 } }],
        ['{race} Work Permits', 'Paid work raises settlement output', { mods: { production: 1 } }],
        ['{race} Residency', 'New arrivals start domesticated', { mods: { domesticated: 1 } }],
        ['{race} Privileges', 'Increased compliance', { mods: { compliance: 10 } }],
        ['{race} Integration', 'Increase all stats', { mods: { stats: 1 } }],
    ],
};

export function genericRaceLaws(race, branch) {
    return GENERIC_LAWS[branch].map(([name, effect, rest]) => ({ name: name.replace('{race}', race), effect, ...structuredClone(rest) }));
}

export const ICONS = {
    Harpy: '🦅', Dragonkin: '🐉', Wolfkin: '🐺', Succubus: '😈', Bunny: '🐰', Elf: '🧝', Fox: '🦊', Bat: '🦇',
    Slimegirl: '💧', Scorpion: '🦂', Ratkin: '🐀', Ramgirl: '🐏', Orc: '👹', Lamia: '🐍', Jellyfish: '🌊', Dryad: '🌳',
    Crab: '🦀', Cowgirl: '🐄', Centaur: '🐎', Catgirl: '🐈', Beegirl: '🐝', Arachnid: '🕷', Alraune: '🌺',
};

export const ALIASES = {
    harpies: 'Harpy', dragon: 'Dragonkin', dragons: 'Dragonkin', wolf: 'Wolfkin', wolves: 'Wolfkin', wolfgirl: 'Wolfkin',
    succubi: 'Succubus', bunnies: 'Bunny', bunnygirl: 'Bunny', elves: 'Elf', foxes: 'Fox', foxgirl: 'Fox', bats: 'Bat', batgirl: 'Bat',
    slime: 'Slimegirl', rat: 'Ratkin', ram: 'Ramgirl', cow: 'Cowgirl', cat: 'Catgirl', bee: 'Beegirl', spider: 'Arachnid', jelly: 'Jellyfish',
};

/** Only used when a preset has to fill a post; the narrator names everyone else. */
export const NAMES = {
    Harpy: ['Sirelle', 'Kestra'], Dragonkin: ['Vermithra', 'Ossandra'], Wolfkin: ['Hrefna', 'Tove'], Succubus: ['Lisarde', 'Nocturne'],
    Bunny: ['Clover', 'Pippa'], Elf: ['Ithriel', 'Saelwen'], Fox: ['Akane', 'Vesper'], Bat: ['Noctelle', 'Umbrine'],
};

/** Names for notable girls met on expeditions, whatever their race. */
export const MORE_NAMES = [
    'Maren', 'Ysolde', 'Brisa', 'Tamsin', 'Odalys', 'Runa', 'Fenja', 'Calla', 'Ilka', 'Sunniva', 'Damaris', 'Petra',
    'Zosia', 'Amarante', 'Linnea', 'Oriel', 'Kaya', 'Severine', 'Briar', 'Halcyon', 'Juna', 'Marisol', 'Niamh', 'Ottilie',
    'Roxana', 'Signe', 'Thessaly', 'Ulrika', 'Vanja', 'Wilhelmina', 'Xenia', 'Yara', 'Zelie', 'Agnete', 'Bettina', 'Corisande',
];

export const TEMPLES = ['Liliana', 'Asena', 'Dianthe', 'Corvinia', 'Hasumi', 'Eloise', 'Janne', 'Rosaille'];
