/** Everything about the script except its code: identity, narrator tool, narrator rules and HUD layout. */
import { ANNOTATIONS, ICONS, TEMPLES } from './laws.mjs';

const FULL = Object.keys(ANNOTATIONS);
const OTHERS = Object.keys(ICONS).filter(r => !FULL.includes(r));
const raceButtons = (races, command) => races.map(r => ({ label: `${ICONS[r]} ${r}`, command: `!mg ${command} ${r}` }));

const RACE = { name: 'race', type: 'string', description: 'Monster-girl race, e.g. Harpy, Fox, Catgirl. "Humans" is allowed for population.' };
const BRANCH = { name: 'branch', type: 'string', enum: ['Toleration', 'Subjugation', 'Ascendancy', 'Conquest'], description: 'Law branch. Needed only when more than one is open.' };
const NAME = { name: 'name', type: 'string', description: 'Name of the girl, or of the building for build' };
const TEMPLE = { name: 'temple', type: 'string', enum: TEMPLES, required: true };
const need = (p) => ({ ...p, required: true });
const GIRL_FIELDS = [
    { name: 'rank', type: 'string', description: 'Rank or caste, limited by the laws in force: Guest, Captive, Settler, Citizen, Patrician, Noble, Slave or a path rank' },
    { name: 'class', type: 'string', description: 'Class name from the lorebook' },
    { name: 'gear', type: 'string', description: 'Comma-separated unlocked gear to put on' },
    { name: 'treatment', type: 'string', description: 'Comma-separated unlocked treatments, e.g. Collared, Pierced, Clip Wings' },
    { name: 'compliance_delta', type: 'number', description: 'Change in compliance, -25 to 25' },
    { name: 'tails', type: 'number', description: 'Foxes only: number of tails, 1 to 9' },
    { name: 'note', type: 'string', description: 'Short fact worth remembering about her' },
];
const DELTA = { name: 'delta', type: 'number', description: 'Amount to add or, if negative, remove' };

const NOTICE = { type: 'stat', label: '⚠ Not possible', path: 'notice', when: { path: 'notice', op: '!=', value: '' } };
const HINT = { type: 'stat', label: 'Not started', path: 'view.hint', when: { path: 'started', value: false } };
const itemButtons = (label, path, command, extra = {}) => ({
    type: 'repeat', label, path, inline: true, widgets: [{ type: 'button', label: '{item}', command: `!mg ${command} {name}: {item}`, direct: true, ...extra }],
});
const EVENT_LIST = {
    type: 'repeat', label: 'Waiting for your answer', path: 'view.events', empty: 'Nothing is waiting.', title: '{title}', subtitle: '{text}',
    widgets: [
        { type: 'badge', label: 'Time', path: 'due' },
        { type: 'stat', label: 'Otherwise', path: 'ignored' },
        {
            type: 'repeat', path: 'answers', title: '', subtitle: '{text}',
            widgets: [
                { type: 'button', label: '{label}', command: '!mg answer {event} {answer}', when: { path: 'open', value: true } },
                { type: 'badge', label: 'Not now', path: 'label', when: { path: 'open', value: false } },
            ],
        },
    ],
};

export const SCRIPT_META = {
    id: 'monstergirl_hunters',
    name: 'Monstergirl Hunters',
    icon: '📜',
    description: 'Colony game for Monstergirl Hunters: Toleration, Subjugation, Ascendancy and Conquest laws for every race, ranks, classes and gear, a daily economy, construction, training, dice-rolled expeditions and campaign presets.',
    language: 'javascript',
    scope: 'character',
    boundCharacters: ['Monstergirl Hunters GM'],
    commandPrefix: '!mg',
    stripCommand: true,
    toolEnabled: true,
    toolName: 'Script_MonstergirlHunters',
    toolDescription: 'Update the Monstergirl Hunters law ledger, roster and settlement records when something is settled on screen.',
    trackerTag: 'REALM_LEDGER',
    trackerLabel: 'Realm Ledger',
    actions: [
        { name: 'enact_law', description: 'The player clearly signs the next law of a branch', params: [need(RACE), BRANCH] },
        { name: 'mark_milestone', description: 'The story beat the next law is waiting for has just happened on screen', params: [need(RACE), BRANCH] },
        { name: 'add_girl', description: 'A monster girl joins the realm or is captured and has a name, or one of the unnamed new arrivals gets one', params: [need(NAME), need(RACE), ...GIRL_FIELDS] },
        { name: 'update_girl', description: 'Change the record of a named girl', params: [need(NAME), ...GIRL_FIELDS, { name: 'new_name', type: 'string', description: 'Rename her' }] },
        { name: 'remove_girl', description: 'A named girl leaves for good', params: [need(NAME)] },
        { name: 'launch_expedition', description: 'The player clearly sets out into a homeland. The script rolls the outcome; never decide it yourself', params: [need(RACE), { name: 'goal', type: 'string', enum: ['scout', 'negotiate', 'capture', 'raid', 'conquer', 'leader'], description: 'conquer takes a region and leader hunts the wild leader, both only during Conquest', required: true }, { name: 'party', type: 'string', description: 'Comma-separated named girls to take, at most 3; leave out to keep the chosen party' }] },
        { name: 'end_day', description: 'The day is clearly over. Runs income, upkeep, construction and arrivals', params: [{ name: 'days', type: 'number', description: 'Days that pass, 1 to 7; default 1' }] },
        { name: 'train', description: 'The player spends part of the day training or bonding with a named girl', params: [need(NAME)] },
        { name: 'build', description: 'Start or upgrade a building the laws allow; costs coin and takes days', params: [need(NAME)] },
        { name: 'sell_goods', description: 'Sell stored goods', params: [{ ...NAME, description: 'Name of the good, or all', required: true }] },
        { name: 'buy_supplies', description: 'Buy supplies at the market', params: [need(DELTA)] },
        { name: 'treasury', description: 'Coin or supplies change hands for a story reason the rules do not cover', params: [{ name: 'coin', type: 'number', description: 'Coin gained, or lost if negative; at most 300' }, { name: 'supplies', type: 'number', description: 'Supplies gained, or lost if negative; at most 100' }] },
        { name: 'population', description: 'Unnamed people arrive, leave or change rank', params: [need(RACE), need(DELTA), GIRL_FIELDS[0]] },
        { name: 'temple_favor', description: 'A deed or offering changes favor with a temple, -20 to 20', params: [TEMPLE, need(DELTA)] },
        { name: 'temple_offering', description: 'The player donates coin to a temple, once a day per temple', params: [TEMPLE, { name: 'coin', type: 'number', description: '10 to 100', required: true }] },
        { name: 'answer_event', description: 'The player has clearly decided how to deal with an open event in the ledger. The script works out the result', params: [{ name: 'event', type: 'number', description: 'Number of the event' }, { name: 'answer', type: 'string', description: 'The listed answer closest to what the player did', required: true }] },
        { name: 'hold_court', description: 'The player spends part of the day hearing petitions, or receiving the Nobles of one race', params: [{ ...RACE, description: 'Race whose Nobles are received; leave out for an open court' }] },
        { name: 'pressure', description: 'Something the player did on screen clearly calms or stirs people up, -10 to 10', params: [{ name: 'meter', type: 'string', enum: ['unrest', 'scheming', 'resistance'], required: true }, { ...RACE, description: 'Needed for scheming and resistance' }, need(DELTA)] },
        { name: 'law_info', description: 'Look up the next laws and requirements of a race; changes nothing', params: [need(RACE)] },
    ],
    gmPrompt: `<monstergirl_hunters>
- [REALM_LEDGER] is kept by script and shown to the player in a live HUD. Treat its day, coin, laws, ranks, buildings and girls as fact, also where World State or older messages say otherwise. Never change them in prose alone.
- Laws pass only when the player signs them. Nobles, guilds, temples and wild matriarchs may push, plead, scheme or sabotage, but never enact a law for the player.
- Expeditions, captures, raids and conquests are decided by the script's dice. When the player sets out, call \`launch_expedition\` and play out exactly the result it gives. Scenes at home, talks and arrivals at the gate are yours; record every named monster girl who stays or is taken with \`add_girl\`.
- Time is counted in four parts a day. Call \`end_day\` only when the day clearly ends, and narrate the morning report briefly.
- Open events in the ledger are happening now: bring them into the scene. The player chooses the answer; then call \`answer_event\` with the closest listed one and play out its result. An ignored event runs its course by itself when its time is up.
- The higher scheming, resistance and unrest are, the bolder the Nobles, wild homelands and townsfolk behave.
- A law's "story beat" is something to build toward through play. Call \`mark_milestone\` only once it has really happened on screen.
- When the player's message holds several steps, settle every one in order, for example \`end_day\` and then \`enact_law\`, before you write the scene.
- Call \`Script_MonstergirlHunters\` for settled facts, never for questions, plans or offers. If it returns an error, the change did not happen: work the reason into the scene.
- [COMMAND DONE] means the change is already recorded: narrate it and do not call the tool for it. [COMMAND REFUSED] means nothing changed.
- Every monster girl is an adult. New arrivals, including any the lorebook calls newborn, come to the settlement as adults.
</monstergirl_hunters>`,
    hudLayout: {
        title: 'Monstergirl Hunters',
        tabs: [
            {
                id: 'settlement',
                label: '🏘 Settlement',
                widgets: [
                    NOTICE,
                    ...[
                        { type: 'section', label: 'Campaign setup' },
                        {
                            type: 'buttons', label: 'Where does the story begin?', direct: true,
                            buttons: [
                                { label: 'Fresh Outpost', command: '!mg setup phase outpost' },
                                { label: 'Growing Town', command: '!mg setup phase town' },
                                { label: 'Brink of Ascendancy', command: '!mg setup phase ascendancy' },
                                { label: 'Conquest War-Camp', command: '!mg setup phase conquest' },
                                { label: 'Hybrid Empire', command: '!mg setup phase hybrid' },
                            ],
                        },
                        { type: 'badge', label: 'Start', path: 'view.setup.phase' },
                        { type: 'stat', label: 'Begins at', path: 'view.setup.text' },
                    ].map(w => ({ ...w, when: { path: 'started', value: false } })),
                    {
                        type: 'repeat', path: 'view.setupSteps', widgets: [
                            { type: 'buttons', label: 'Race', direct: true, buttons: raceButtons(FULL, 'setup race'), when: { path: 'races', op: '>=', value: 1 } },
                            { type: 'buttons', label: 'Conquered race', direct: true, buttons: raceButtons(FULL, 'setup race2'), when: { path: 'races', op: '>=', value: 2 } },
                            {
                                type: 'buttons', label: 'Branch', direct: true, when: { path: 'branch', op: '!=', value: '' },
                                buttons: [{ label: 'Toleration', command: '!mg setup branch toleration' }, { label: 'Subjugation', command: '!mg setup branch subjugation' }],
                            },
                            { type: 'badge', label: 'Chosen', path: 'chosen', when: { path: 'races', op: '>=', value: 1 } },
                            { type: 'badge', label: 'Branch', path: 'branch', when: { path: 'branch', op: '!=', value: '' } },
                            { type: 'stat', label: 'Still needed', path: 'problem', when: { path: 'problem', op: '!=', value: '' } },
                            { type: 'button', label: '▶ Begin campaign', command: '!mg setup begin', direct: true, when: { path: 'ready', value: true } },
                        ],
                    },
                    { type: 'divider', when: { path: 'started', value: false } },
                    EVENT_LIST,
                    { type: 'stat', label: 'Date', path: 'view.date' },
                    { type: 'stat', label: 'Parts of the day left', path: 'view.partsLeft' },
                    { type: 'button', label: '🌙 End day', command: '!mg endday' },
                    { type: 'badge', label: 'Your standing', path: 'title' },
                    { type: 'stat', label: 'Coin', path: 'coin' },
                    { type: 'stat', label: 'Supplies', path: 'supplies' },
                    { type: 'meter', label: 'Unrest', path: 'unrest', max: 100, colorThresholds: [{ gte: 70, color: 'red' }, { gte: 40, color: 'orange' }, { gte: 0, color: 'green' }] },
                    { type: 'pills', label: 'Each day', path: 'view.stores.perDay' },
                    { type: 'pills', label: 'People', path: 'view.population' },
                    { type: 'spoiler_list', label: 'Morning report', path: 'report' },
                    { type: 'section', label: 'Market' },
                    { type: 'repeat', path: 'view.stores.stock', inline: true, empty: 'Nothing in store to sell.', widgets: [{ type: 'button', label: '{label}', command: '!mg sell {name}', direct: true }] },
                    {
                        type: 'buttons', label: 'Buy supplies (1 coin each)', direct: true,
                        buttons: [10, 25, 50].map(n => ({ label: `+${n}`, command: `!mg buy ${n}` })),
                    },
                    { type: 'spoiler_list', label: 'Recent events', path: 'log' },
                ],
            },
            {
                id: 'laws',
                label: '📜 Laws',
                widgets: [
                    NOTICE,
                    HINT,
                    {
                        type: 'repeat', label: 'In force', path: 'view.realm', empty: 'The Law Ledger is blank.', title: '{heading}', subtitle: '{state}',
                        widgets: [{ type: 'buttons', direct: true, buttons: [{ label: 'Open', command: '!mg view {race}' }] }],
                    },
                    { type: 'buttons', label: 'Open the ledger at', direct: true, buttons: raceButtons(FULL, 'view') },
                    { type: 'buttons', label: 'Other races (Toleration and Subjugation only)', direct: true, buttons: raceButtons(OTHERS, 'view') },
                    { type: 'divider' },
                    { type: 'badge', label: 'Race', path: 'view.law.heading' },
                    { type: 'stat', label: 'About', path: 'view.law.desc' },
                    { type: 'pills', label: 'Ranks open', path: 'view.law.ranks' },
                    {
                        type: 'repeat', label: 'Next laws', path: 'view.law.options', empty: 'This path is complete.', title: '{title}', subtitle: '{effect}',
                        widgets: [
                            { type: 'repeat', path: 'reqs', title: '', subtitle: '{text}', widgets: [] },
                            {
                                type: 'buttons', buttons: [
                                    { label: '🖋 Enact', command: '!mg enact {race} {branch}', primary: true, when: { path: 'ready', value: true } },
                                    { label: '✓ Story beat happened', command: '!mg milestone {race} {branch}', direct: true, when: { path: 'story', value: true } },
                                ],
                            },
                        ],
                    },
                    {
                        type: 'repeat', label: 'Whole path', path: 'view.law.ladders', title: '{title}',
                        widgets: [{ type: 'repeat', path: 'laws', title: '', subtitle: '{text}', widgets: [] }],
                    },
                    { type: 'repeat', path: 'view.law.repeal', title: 'Repeal', subtitle: '{note}', widgets: [{ type: 'button', label: 'Repeal {race} laws', command: '!mg repeal {race}' }] },
                ],
            },
            {
                id: 'roster',
                label: '👥 Roster',
                widgets: [
                    NOTICE,
                    HINT,
                    {
                        type: 'repeat', label: 'Named girls', path: 'view.girls', empty: 'Nobody has made a name for herself yet.', title: '{heading}', subtitle: '{line}',
                        widgets: [
                            { type: 'meter', label: 'Compliance', path: 'compliance', max: 100, color: 'purple' },
                            {
                                type: 'buttons', buttons: [
                                    { label: 'Open', command: '!mg open {name}', direct: true },
                                    { label: 'Train', command: '!mg train {name}', when: { path: 'canTrain', value: true } },
                                    { label: 'Promote to {nextRank}', command: '!mg rank {name}: {nextRank}', when: { path: 'nextRank', op: '!=', value: '' } },
                                ],
                            },
                        ],
                    },
                    { type: 'repeat', label: 'Everyone else', path: 'view.crowds', empty: 'Only humans so far.', title: '{heading}', subtitle: '{text}', widgets: [] },
                    {
                        type: 'repeat', label: 'Open record', path: 'view.girl', title: '{heading}', subtitle: '{line}',
                        widgets: [
                            { type: 'stat', label: 'Note', path: 'note', when: { path: 'note', op: '!=', value: '' } },
                            { type: 'pills', label: 'Skills', path: 'skills' },
                            { type: 'pills', label: 'To break her in', path: 'needs' },
                            itemButtons('Wearing (click to take off)', 'worn', 'gear'),
                            itemButtons('Treatments (click to undo)', 'treated', 'treat'),
                            itemButtons('Change rank', 'ranks', 'rank', { direct: false }),
                            itemButtons('Give a class', 'classes', 'class'),
                            itemButtons('Gear of her race', 'ownGear', 'gear', { label: '{label}' }),
                            itemButtons('Other unlocked gear', 'otherGear', 'gear', { label: '{label}' }),
                            itemButtons('Apply a treatment', 'treatments', 'treat'),
                            { type: 'stat', label: 'Treatments', path: 'treatmentNote' },
                            { type: 'input_action', label: 'Rename', placeholder: 'New name', buttonLabel: 'Rename', command: '!mg rename {name}: {value}', direct: true },
                            { type: 'button', label: 'Let her go', command: '!mg remove {name}' },
                        ],
                    },
                ],
            },
            {
                id: 'expeditions',
                label: '🧭 Expeditions',
                widgets: [
                    NOTICE,
                    HINT,
                    { type: 'repeat', path: 'view.expedition.last', title: 'Last: {title}', subtitle: '{text}', widgets: [] },
                    { type: 'buttons', label: 'Homeland', direct: true, buttons: raceButtons(FULL, 'target') },
                    { type: 'buttons', label: 'Other territories', direct: true, buttons: raceButtons(OTHERS, 'target') },
                    { type: 'divider' },
                    { type: 'badge', label: 'Target', path: 'view.expedition.heading' },
                    { type: 'meter', label: 'Resistance', path: 'view.expedition.resistance', max: 100, color: 'red' },
                    { type: 'stat', label: 'Scouting reports', path: 'view.expedition.intel' },
                    {
                        type: 'repeat', path: 'view.expedition.war', widgets: [
                            { type: 'meter', label: 'Regions held', path: 'held', max: 5, color: 'green' },
                            { type: 'stat', label: 'Wild leader', path: 'leader' },
                        ],
                    },
                    { type: 'repeat', label: 'Party (up to 3 named girls)', path: 'view.expedition.candidates', inline: true, empty: 'No named girl is ready to go; guards will.', widgets: [{ type: 'button', label: '{label}', command: '!mg party {name}', direct: true }] },
                    { type: 'section', label: 'Set out' },
                    { type: 'stat', label: 'Cost', path: 'view.expedition.note' },
                    {
                        type: 'repeat', path: 'view.expedition.goals', title: '{label}',
                        widgets: [
                            { type: 'meter', label: 'Chance of success', path: 'chance', max: 100, colorThresholds: [{ gte: 60, color: 'green' }, { gte: 35, color: 'orange' }, { gte: 0, color: 'red' }] },
                            { type: 'pills', path: 'parts' },
                            { type: 'button', label: 'Go: {label}', command: '!mg launch {goal} {race}', when: { path: 'canGo', value: true } },
                        ],
                    },
                ],
            },
            {
                id: 'temples',
                label: '⛩ Temples',
                widgets: [
                    NOTICE,
                    HINT,
                    { type: 'stat', label: 'Coin', path: 'coin' },
                    {
                        type: 'repeat', path: 'view.temples', title: '{title}', subtitle: '{line}',
                        widgets: [
                            { type: 'meter', label: 'Favor', path: 'favor', max: 100, color: 'pink' },
                            { type: 'stat', label: 'Blessing', path: 'blessing', when: { path: 'blessing', op: '!=', value: '' } },
                            { type: 'pills', label: 'Unlocked', path: 'unlocked' },
                            { type: 'stat', label: 'Next tier', path: 'next' },
                            {
                                type: 'buttons', label: 'Offering', direct: true, when: { path: 'open', value: true },
                                buttons: [20, 50, 100].map(n => ({ label: `${n} coin`, command: `!mg offer {id} ${n}` })),
                            },
                        ],
                    },
                ],
            },
            {
                id: 'court',
                label: '👑 Court',
                widgets: [
                    NOTICE,
                    HINT,
                    { type: 'badge', label: 'Your standing', path: 'title' },
                    { type: 'badge', label: 'Humans', path: 'view.court.humans' },
                    { type: 'stat', label: 'Unrest settles at', path: 'view.court.tension' },
                    { type: 'stat', label: 'Holding court', path: 'view.court.note' },
                    { type: 'button', label: 'Hold open court', command: '!mg court', when: { path: 'view.court.canHold', value: true } },
                    {
                        type: 'repeat', label: 'Nobles', path: 'view.court.nobles', empty: 'No Nobles are pressing you for power.', title: '{heading}', subtitle: '{wants}',
                        widgets: [
                            { type: 'meter', label: 'Scheming', path: 'scheming', max: 100, colorThresholds: [{ gte: 70, color: 'red' }, { gte: 40, color: 'orange' }, { gte: 0, color: 'green' }] },
                            { type: 'button', label: 'Grant an audience', command: '!mg court {race}', when: { path: 'canHold', value: true } },
                        ],
                    },
                    EVENT_LIST,
                    {
                        type: 'repeat', label: 'Story beats to play toward', path: 'view.court.beats', empty: 'No law is waiting for a story beat.', title: '{title}', subtitle: '{text}',
                        widgets: [{ type: 'button', label: '✓ It happened', command: '!mg milestone {race} {branch}', direct: true }],
                    },
                ],
            },
            {
                id: 'armory',
                label: '⚒ Armory & Buildings',
                widgets: [
                    NOTICE,
                    HINT,
                    { type: 'pills', label: 'Buildings', path: 'view.buildings' },
                    { type: 'pills', label: 'Under construction', path: 'view.stores.works' },
                    { type: 'repeat', label: 'Can be built', path: 'view.construction', inline: true, empty: 'No construction is open under current laws.', widgets: [{ type: 'button', label: '{label}', command: '!mg build {name}' }] },
                    { type: 'divider' },
                    { type: 'pills', label: 'Armory', path: 'view.stores.armory' },
                    { type: 'pills', label: 'Gear', path: 'view.gear' },
                    { type: 'pills', label: 'Treatments', path: 'view.treatments' },
                ],
            },
        ],
    },
};
