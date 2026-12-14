/**
 * The GameFramework edition of the narrator card and the settings of the cartridge.
 *
 * The edition is made from the original card by exact replacements, so the original stays the source
 * of truth. If it changes in a way that no longer fits, the build stops and names the sentence.
 */

const FOOTER = /\n+---\n\*\*Location & Day:\*\*[\s\S]*$/;

const LEDGER_SECTION = `<Realm_Ledger>
The GameFramework script "Monstergirl Hunters" keeps the rules and the books: day, coin, laws, ranks, buildings, girls, pressure and events arrive as [REALM_LEDGER], and {{user}} sees them in a live HUD.
- Take every number, rank and law from the ledger. Show changes through the scene instead of listing them.
- Never end a reply with a status footer, tracker block or stat summary.
- Until a campaign has begun in the HUD, the realm is a Day 1 outpost with a blank Law Ledger.
</Realm_Ledger>`;

const setupNote = (preset) => `*(OOC: in the GameFramework HUD, open Scripts → Monstergirl Hunters → Settlement, choose **${preset}** and the race this scene is about, then press **Begin campaign**. The ledger will match this opening.)*`;

const CUSTOM_GREETING = `Welcome to **Monstergirl Hunters**! Before Scene 1, set up your campaign in the GameFramework HUD under **Scripts → Monstergirl Hunters → Settlement**:

- **Fresh Outpost**: Day 1, blank Law Ledger.
- **Growing Town**: Day 30, one race halfway through Toleration or Subjugation.
- **Brink of Ascendancy**: Day 90, Toleration complete, Nobles pushing for a Matriarchal Takeover.
- **Conquest War-Camp**: Day 95, Subjugation complete, wild homeland ahead.
- **Hybrid Empire**: Day 160, one Ascendant race ruling beside you while another is being conquered.

Choose your race or races there and press **Begin campaign**. Then tell me as much or as little as you like:

1. **Your role and settlement name**: Frontier Governor, Guildmaster, ambitious Warlord, or something custom?
2. **Temples** you would like to meet early, such as Liliana or Asena.
3. **Vibe and focus**: favorite themes, pacing, or house rules to emphasize.

Reply with your setup and we'll dive straight into the world!`;

function replaceOnce(text, from, to, where) {
    const parts = text.split(from);
    if (parts.length !== 2) throw new Error(`Card ${where}: expected exactly one match for ${String(from).slice(0, 70)}, found ${parts.length - 1}`);
    return parts.join(to);
}

function dropFooter(text, where) {
    if (!FOOTER.test(text)) throw new Error(`Card ${where}: no status footer found`);
    return text.replace(FOOTER, '').trimEnd();
}

export function buildCard(original) {
    const card = structuredClone(original);
    const d = card.data;
    d.description = replaceOnce(d.description, /<Status_Footer_Format>[\s\S]*?<\/Status_Footer_Format>/, LEDGER_SECTION, 'description');
    d.system_prompt = replaceOnce(
        d.system_prompt,
        'End every in-character reply with the compact 4-line status footer.',
        'The [REALM_LEDGER] block is the authority on rules and records; never print a status footer.',
        'system prompt',
    );
    d.post_history_instructions = replaceOnce(
        d.post_history_instructions,
        /Always include the compact status footer \([^)]*\) at the end of the reply\./,
        'Follow [REALM_LEDGER] and script results exactly. Do not add a status footer or tracker block.',
        'post-history instructions',
    );
    d.first_mes = dropFooter(d.first_mes, 'first message');
    d.mes_example = dropFooter(d.mes_example, 'example dialogue');

    const [ascendancy, conquest, ...rest] = d.alternate_greetings;
    if (rest.length !== 1) throw new Error(`Card greetings: expected 3 alternates, found ${d.alternate_greetings.length}`);
    const withSetup = (text, preset, where) => replaceOnce(dropFooter(text, where), /\*\(OOC Note:[\s\S]*?\)\*/, setupNote(preset), where);
    d.alternate_greetings = [
        withSetup(ascendancy, 'Brink of Ascendancy', 'alternate greeting 1'),
        withSetup(conquest, 'Conquest War-Camp', 'alternate greeting 2'),
        CUSTOM_GREETING,
    ];

    d.creator_notes = `GameFramework edition. The "Monstergirl Hunters" script keeps laws, economy, roster, expeditions, temples and events, so the status footer is gone.

Needs:
1. The "Monstergirl Hunters" lorebook, enabled in SillyTavern.
2. The GameFramework extension with monstergirl-hunters.cartridge.json imported while this character's chat is open (set the scope of its settings tabs to This Character first, or they apply to every character).
3. A model and API that support tool calling, with function calling switched on, so the narrator can record what happens.

The script is bound to the character name "${d.name}". Keep that name, or add the new one in Script Studio.

Openings:
1. Default: Fresh Outpost.
2. Alt 1: Brink of Ascendancy.
3. Alt 2: Conquest War-Camp.
4. Alt 3: Custom setup.
Pick the matching start in the HUD's Settlement tab.`;
    d.character_version = `${d.character_version}-gf`;
    d.tags = [...d.tags, 'GameFramework'];
    if (/status footer format|\*\*Location & Day/i.test(JSON.stringify(card))) throw new Error('Card: part of the status footer is still there');
    return card;
}

/** Settings for this card. Modules the script already covers stay off, so nothing is tracked twice. */
export const CARTRIDGE = {
    name: 'Monstergirl Hunters',
    description: 'Setup for Monstergirl Hunters: the colony script and its HUD, World State, Notebook, NPCs, CYOA and Writing Craft. Economy, Factions, Bonds, Combat and RPG Sheet stay off because the script covers them; the Lorebook Agent stays off so the lorebook is not sent twice.',
    config: {
        blueprints: {
            blueprintId: 'scripted_game',
            tokenBudget: 3200,
            modules: {
                world: true, bonds: false, notebook: true, npcs: true, customTrackers: false, chatter: false, cyoa: true,
                writingCraft: true, rpgSheet: false, economy: false, factions: false, combat: false, lorebookAgent: false,
                worldProgression: false, classSystem: false, scripting: true, dungeonMaps: false, sceneView: false, companion: true,
            },
        },
        trackers: {
            world: { timeFormat: 'day_12h', staleAfterTurns: 8, maxThreads: 4, maxTimers: 3, maxOffscreen: 4 },
        },
        writing: {
            writingCraft: {
                enabled: true,
                styleId: 'literary',
                banListMode: 'short',
                storyConfig: {
                    pov: 'second person',
                    pace: 'steady',
                    tone: 'playful, cheeky, tongue-in-cheek',
                    genre: 'fantasy frontier colony management',
                },
                addons: { strictUserAgency: true, noPlotArmor: false, immersiveHtml: false, thinkingCap: true },
            },
        },
    },
};
