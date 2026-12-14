# Monstergirl Hunters cartridge: design

Status: all five stages are built. The playtest covered the opening days of three starts with one model (DeepSeek V4.1 Flash); long campaigns are only simulated. Items marked **(proposed)** are defaults nobody has confirmed.

Sources: `chartests/monsters/monstergirl-hunters-gm.json` (narrator card) and `monstergirl-hunters.json` (13-entry lorebook).

## Decisions

| Topic | Choice |
|---|---|
| Depth | Colony sim: law engine plus a light economy, buildings, roster, expeditions and day ticks |
| Law requirements | Hybrid: the script checks what it can count; story beats are milestones marked during play |
| Outcomes | The script rolls, the narrator describes |
| Races | 8 with the lorebook's four branches; the other 15 get generic Toleration and Subjugation only |
| HUD | 7 tabs: Settlement, Laws, Roster, Expeditions, Temples, Armory & Buildings, Court |
| Pushback | Pressure meters fire events that must be answered; laws never pass without the player |
| Temples | Liliana and Asena in full; the other six have favor, a Cleric class and a small blessing |
| Time | Four parts per day; big actions use time; End Day runs the tick |
| Status footer | Removed in a GameFramework edition of the card; the original card is not modified |
| Start | Setup panel in the HUD with phase presets and a race picker |
| Population | Named girls plus headcounts per race and rank |
| Changing branch | Repeal at a cost; impossible once Ascendancy or Conquest has begun |

## Laws

**Order.** Tiers are sequential. Toleration and Subjugation exclude each other per race. Both unlock the same Tier 1-5 gear.

**Toleration** raises the race's maximum rank: tier 1 Settler, 2 Citizen, 3 Patrician, 4 Noble. Each tier needs a girl of the previous rank. Tier 5 (Integration) needs a Noble **(proposed)**.

**Subjugation** needs at least one subjugated girl of that race, plus any requirement the lorebook writes into the law (pierced Elves, Dragonmaids, and so on).

**Ascendancy** needs Toleration 5/5. Only one race per campaign can start it. Each tier adds the lorebook's rank, landmark, class and item. Tier 5 sets the player's court title, such as First Listener or Crown-Jewel Consort.

**Conquest** needs Subjugation 5/5. Any number of races, and it can run beside another race's Ascendancy. Each tier adds castes, holdings, classes and items. Tier 4 needs the race's wild leader captured; tier 5 annexes the homeland.

**Requirements** are split in two:
- *Counted*: tiers, ranks, buildings, classes, gear, captures, headcounts.
- *Milestones*: story beats such as "Human citizens kneeling during noon hymns". The narrator marks them through the tool when they happen on screen, or the player marks them in the HUD.

**Repeal** resets a branch to zero, costs coin, adds unrest and lowers compliance for that race. Gear already made is kept; locked recipes and classes become unavailable **(proposed)**.

**Generic branches** (15 races) give compliance, capture chance, rank access and a small production bonus. They add no new named items and cannot reach Ascendancy or Conquest.

## Simulation

**Resources.** Coin and supplies, plus the goods the lorebook mentions: harpy eggs, wolf pelts, foxfur, honey, elven wine, crystal, succubus perfume and lumber. Goods are produced by laws and headcounts and sold for coin.

**Population.** Humans and each race are counted by rank or caste. Named girls have a card with race, rank or caste, class, compliance (0-100), conditioning, equipped gear, body changes and notes. Every girl is an adult; population grows through arrivals, recruits and captures. "Newborn" bonuses in the lorebook apply to new adult arrivals.

**Time.** Morning, Afternoon, Evening, Night. An expedition takes two parts; enacting a law, building or holding court takes one; trade and equipping are free **(proposed)**.

**End Day** runs production, upkeep, building progress, pressure changes and at most one event.

**Expeditions.** Pick a homeland, a goal (scout, negotiate, capture, raid; during Conquest also seizing a region and hunting the wild leader) and up to three named girls. The HUD shows the odds before you commit. The chance starts from race difficulty and is changed by gear, laws, classes and homeland resistance, then limited to 5-95%. Results are triumph, success, setback or ambush. A roll is stored with its message, so swiping a reply does not reroll it.

### Stage 2 rules **(proposed)**

- **Day budget:** enacting, repealing, building and training use one part; an expedition uses two parts and 10 supplies. Once four parts are spent, nothing big happens until End Day.
- **Building** costs coin and takes days. Higher levels cost and take more, and need a higher law.
- **Gear** is paid for once. Removed pieces go to the armory and can be reused free. Presets get theirs free.
- **Training** raises compliance, once per girl per day. Free Foxes also gain tails, up to the limit their laws set.
- **Shortage:** with no supplies left, unrest rises and compliance falls daily. At 70 unrest, coin income is halved.
- **Scouting** adds 8% per report (up to 3); every other expedition uses one up.
- **Betrayal:** raiding or capturing a race you tolerate costs unrest and that race's compliance.
- **First captive or recruit** of a race always gets a name and a card. During a Fox Conquest, so does the first with two or more tails.
- **Conquest:** regions held are capped by tier (1, 2, 3, then 5). From tier 3 the wild leader can be hunted. She joins the roster and counts as broken in once she has the gear and treatments the lorebook names for her.
- **Dice** come from a seed saved in the script's state, so replaying a turn repeats its result.
- **Clock:** if World State's day moves on and the script's doesn't, the narrator gets one reminder.

## Pressure

| Meter | Rises when | What it fires |
|---|---|---|
| Scheming (per race) | Toleration is complete and Nobles are present | Proposals, fine print, seduction, temple lobbying |
| Resistance (per homeland) | Conquest has begun; falls with each tier | Raids, sabotage, traps, matriarchs rallying |
| Unrest (settlement) | Repeals, ignored events, shortages | Riots, escapes, lost production |

Events trigger at 40, 70 and 100 **(proposed)**. Each gives 2-3 answers as HUD buttons and can also be settled in play. An ignored event applies its cost after two days. It never enacts a law.

### Stage 3 rules **(proposed)**

- **New events:** at most one a day and three open at once, rolled at End Day. The daily chance is 25% from 40 pressure, 45% from 70 and 100% at 100. The same source rests four days. A new event ends a multi-day rest early.
- **Petitions** are small events without a meter (settlers, merchants, festivals, temple envoys, guild bounties), 15% a day.
- **Quiet days:** each day without a new event or an open one adds 6% to all these chances.
- **Sums** in events are written for up to 100 humans and grow with the settlement, up to five times. Fixed-price trades do not.
- **Answers** show their cost, chance and effects in the HUD. Trained girls help with fights; loyal free girls help with talking.
- **Growth:** tolerated races also attract kin in proportion to their own numbers, more with arrival laws. Without it Bunnies could never outnumber humans, as their second Ascendancy law asks.
- **Scheming** rises 3 to 5 a day while the race has Nobles. Signing the next Ascendancy law lowers it by 40 and settles open demands.
- **Resistance** rises 2 a day until the wild leader is captured.
- **Resting unrest:** unrest drifts toward a level set by the laws in force: 5 per Ascendancy tier, 3 per Conquest tier, 1 per Subjugation tier, at most 35.
- **Court:** one audience a day, for one part of it. An open court lowers unrest by 4 and all scheming by 5; receiving one race's Nobles lowers their scheming by 15.
- **Narrator:** the `pressure` tool moves a meter by up to 10 for something the player did on screen.

## Temples

Favor (0-100) sets tiers 1-5. It rises with offerings, worshippers of the right race and story deeds.
- **Liliana, Asena:** the exact unlock lists, including clergy at tier 2.
- **Dianthe, Corvinia, Hasumi, Eloise, Janne, Rosaille:** Cleric class at tier 2 and a small passive blessing that grows with tier.
- **Offerings:** 10 coin per favor, up to 100 coin a day per temple. Once a temple has favor, followers in town and clergy add more each day.
- **Blessings per tier (proposed):** Dianthe +1 compliance from training; Corvinia +3% when fighting off raids and riots; Hasumi +2% on captures; Eloise +3 supplies a day; Janne calms unrest; Rosaille +3% on raids and conquests.

## HUD

| Tab | Contents |
|---|---|
| Settlement | Setup panel until the game starts. Then day, time, coin, goods, headcounts, unrest, waiting events, End Day |
| Laws | One card per race: branch, tier, next law, its effect, requirements met and missing, Enact, Repeal |
| Roster | Card per named girl with compliance, Train and Promote; Open shows her full record, where gear, treatments, class and rank are changed by click |
| Expeditions | Homelands with resistance, odds, party, launch; Conquest holdings and wild leaders |
| Temples | Favor and tier meters, unlocks, offerings |
| Armory & Buildings | Unlocked gear by race and tier, crafting, construction, landmarks |
| Court | Scheming meters, petitions, the player's title, human standing, milestone checklist |

Buttons that only change bookkeeping run at once. Buttons that begin a scene (enact, launch, answer an event) put the command in the chat box so the narrator plays it out.

## Start presets

| Preset | State |
|---|---|
| Fresh Outpost | Day 1, no laws |
| Growing Town | Chosen race at tier 2-3 of either branch |
| Brink of Ascendancy | Day 90, Toleration 5/5, a Noble delegation, high Scheming; their first law can be signed at once |
| Conquest War-Camp | Day 95, Subjugation 5/5, tamed auxiliaries, raided supplies |
| Hybrid Empire | One race in Ascendancy, another in Conquest |

A preset also creates the buildings and gear its laws imply.

## Technical shape

- **JavaScript script**, not Python: no Pyodide download, and the whole script can run in the Node tests. Hooks must finish within 1.5 seconds.
- **Data built from the lorebook.** A small build script reads the law, class and item names from the lorebook JSON, so names match it exactly. Numbers live in one separate balance table.
- **Command prefix** `!mg`; **tool** `Script_MonstergirlHunters` for milestones, roster changes, event answers and ending the day.
- **Narrator view:** a short tracker block with day, active laws, next requirements, girls in play and live events. The full data stays in the HUD to save tokens.
- **Cartridge:** scripting, World State, Notebook, NPCs, CYOA and Writing Craft on. Economy, Factions and RPG Sheet off, since the script covers them.
- **Deliverables:** `examples/monstergirl-hunters.script.json`, `examples/monstergirl-hunters.cartridge.json`, `examples/monstergirl-hunters-gm.card.json` and a test file. The script is bound to the card's name, "Monstergirl Hunters GM".

## Engine limits that shape the HUD

- Tabs cannot be hidden, so the setup panel sits inside Settlement and other tabs show a short note until the game starts.
- World State keeps its own clock. The script owns the day and time, and reminds the narrator when the two disagree, as the farm script does.
- There is no dropdown, so choosing a race or party uses buttons.

## Lorebook gaps to fill

- Dragonkin Subjugation needs "Dragonmaids" and "perfect dragonmaids", but no law unlocks them. Proposed: a Dragonmaid is a subjugated Dragonkin with the Maid class; a perfect one also has compliance 90 or more.
- Surgeon, Slave, Rogue and Songmage have no abilities listed. They stay as labels with a production or expedition bonus.
- No wild leader has a personal name. The script uses the lorebook titles (Cliff-Matriarch, Elder Wyrm-Queen, and so on) and lets the narrator name them.

## Working on it

Sources are in `cartridges/monstergirl-hunters/`: `laws.mjs` (what each law unlocks and requires), `engine.js` (laws, roster, presets, hooks), `world.js` (time, economy, expeditions), `events.js` (pressure, events, temples, court), each with its balance table at the top, `script-meta.mjs` (tool, narrator rules, HUD), `card.mjs` (card edition, cartridge settings) and `build.mjs`. `data.json` and the three `examples/monstergirl-hunters*` files are generated; rebuild after any change:

    node cartridges/monstergirl-hunters/build.mjs [path/to/monstergirl-hunters.json] [path/to/monstergirl-hunters-gm.json]

Subjugation tiers 2-5 need a Slave with 1-4 treatments or pieces of gear **(proposed)**. Generic races need compliance 20/40/60/80 instead.

## Installing

1. Import the lorebook `monstergirl-hunters.json` and enable it.
2. Import `examples/monstergirl-hunters-gm.card.json` as a character. It has the same name as the original card, because the script is bound to that name.
3. Open its chat, then GameFramework Settings → Game Cartridges, upload `examples/monstergirl-hunters.cartridge.json` and press Import. Settings go to every character by default. To keep them to this one, first set Scope to "This Character" on these five settings tabs: Blueprints & Modules, Trackers & World, Writing & Rules, Scripts & MVU, Prompt & Token X-Ray.
4. Use a model and API with tool calling, switch function calling on in SillyTavern, and raise the context size: the lorebook alone can take about 10,000 tokens.
5. Pick an opening, then the matching start in the HUD's Settlement tab.

## Build order

1. ~~Data build, law engine and presets, with tests~~ (done)
2. ~~Economy, time, roster and expeditions~~ (done)
3. ~~Pressure events, temples and Court~~ (done)
4. ~~HUD, narrator block, card edition and cartridge export~~ (done)
5. ~~Playtest in SillyTavern and tune the balance table~~ (done for the opening days)

## What the playtest changed

- GameFramework skipped its whole prompt when the player replied while the Clerk was still running, so the narrator had no ledger or rules. Fixed in `src/host/st.js` and `src/host/lifecycle.js`.
- A new arrival who gets a name leaves the headcount, so she no longer counts twice.
- Story characters named in a party go along as escort instead of stopping the expedition.
- Refused expeditions and buildings say what would work.
- The narrator settles every step of a message in order, and signing a law the Nobles want no longer also charges for another answer.
