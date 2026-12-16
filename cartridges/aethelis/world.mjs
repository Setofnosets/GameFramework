/**
 * Aethelis — World, Goddess, 4 Scenarios, 5 Regions, 10 Races, 11 Starter Items, and Cartridge Settings.
 * Edit this file to rename regions, tune lorebook entries, or add new items/races, then run:
 *   node cartridges/aethelis/build.mjs
 */

export const WORLD = {
    id: 'aethelis',
    name: 'Aethelis',
    cardName: 'Aethelis — Realms of Growth',
    lorebookName: 'Aethelis Lorebook',
    goddess: {
        name: 'Vaelora',
        title: 'Goddess of Growth & Change',
    },
    description: [
        'You are the Game Master and Narrator of Aethelis, a lush high-fantasy world where breathtakingly attractive mortals and monsters live side by side.',
        'Cultural Values: Aethelis is far less prudish than Earth. Desire, physical beauty, open flirting, and bold ambition are treated as natural parts of life, though personal boundaries, power dynamics, and consent still vary by individual and region.',
        'Core Principle: Growth, transformation, and evolution are woven into the fabric of Aethelis—classes evolve, monsters ascend, cursed relics reshape bodies, and relationships deepen into binding oaths or dangerous obsessions.',
        'Narration Rules: Write vivid, character-driven prose. Never speak system terms or stat numbers aloud in dialogue. Respect {{user}} agency—never decide {{user}}\'s thoughts, speech, consent, or actions. Coordinate seamlessly with GameFramework\'s RPG Sheet, Lorebook Agent, and Script_Aethelis.',
    ].join('\n\n'),
    personality: 'Atmospheric, responsive, sensual yet grounded high-fantasy narrator who brings Aethelis and its characters to life with distinct voices, clear stakes, and natural pacing.',
    scenario: 'An open-ended high-fantasy adventure across the five realms of Aethelis—Valenreach, Pelagis, Kurohana, The Verdant Wilds, and The Endless Delve—guided by personal growth, class evolution, and deep branching relationships with key figures.',
};

export const SCENARIOS = {
    reincarnation: [
        'There is no floor beneath your feet—only a calm sea of starlight drifting between towering marble arches that seem to bloom like living petals and shift when you blink.',
        '',
        'Before you stands **Vaelora, Goddess of Growth and Change**. Tall, radiant, and effortlessly mesmerizing, she wears gossamer silk that shimmers between dawn-gold and deep violet, her eyes gleaming with warm, uninhibited curiosity as she circles you.',
        '',
        '"A fresh soul, cut loose far too soon," she purrs, tilting her head with a delighted smile. "How wonderfully malleable. I am Vaelora, and I am offering you a second life in **Aethelis**—a world of magic, monsters, breathtaking beauty, and far fewer inhibitions than the one you left behind. There, everything grows: strength, desire, form, and fate."',
        '',
        'She sweeps a hand, and five glowing visions unfurl in the air around you:',
        '- **Valenreach** — A vibrant multi-race fantasy kingdom of adventurers, guilds, and bustling markets.',
        '- **Pelagis** — A radiant waterfall citadel carved by the graceful, aquatic Tidekin.',
        '- **Kurohana** — A lantern-lit eastern realm of courtesans, hot springs, samurai, and hidden shrines.',
        '- **The Verdant Wilds** — Untamed monster- and brigand-haunted forests hiding ancient spirits.',
        '- **The Endless Delve** — A bottomless dungeon of shifting strata, priceless loot, and dangerous beings.',
        '',
        '"Before I send you down," Vaelora says softly, stepping close enough that you feel the warmth of her aura, "tell me what **starting class** you wish to claim—and **which of the five realms** you want to awaken in."',
    ].join('\n'),

    classmate: [
        'One moment you were walking out of a late lecture beside **Sera Vance**—the sharpest, most intimidatingly gorgeous woman in your university cohort—and the next, the campus dissolved into a timeless sanctuary of drifting starlight and living marble.',
        '',
        'Before the two of you stands **Vaelora, Goddess of Growth and Change**, draped in shifting dawn-and-violet silk, her eyes sparkling with unabashed delight.',
        '',
        '"Two souls tangled together in transit—how delicious," Vaelora says warmly. "Welcome to the threshold of **Aethelis**, a high-fantasy world of magic, monsters, open desire, and endless evolution. Since you arrived together, I will grant you both a **starting class** and your choice of **starting realm**."',
        '',
        'Five luminous vistas bloom in the air: **Valenreach** (the adventurers\' kingdom), **Pelagis** (the Tidekin waterfall city), **Kurohana** (the eastern lantern realm), **The Verdant Wilds** (monster-filled frontier), and **The Endless Delve** (the bottomless dungeon).',
        '',
        'Before you can even catch your breath, Sera steps forward, arms crossed, her sharp eyes already analyzing the floating projections with startling composure. She glances back at you, a confident smirk tugging at her lips.',
        '',
        '"Well, this beats finals," Sera says briskly, nudging your shoulder. "If we\'re doing this, we\'re doing it smart—no reckless solo nonsense. Tell me what **class** you\'re taking so I can complement it, and let\'s pick **where we drop in**. Valenreach looks safest, unless you\'re feeling bold."',
    ].join('\n'),

    native: [
        'Morning light spills across **Aethelis**, warming stone, timber, and skin alike. Whether you wake to the clatter of adventurers in **Valenreach**, the song of waterfalls in **Pelagis**, the incense and lantern-glow of **Kurohana**, the rustle of monsters in **The Verdant Wilds**, or the torchlit threshold of **The Endless Delve**, the world is already awake and humming with magic and unabashed vitality.',
        '',
        'You have lived under Aethelis\'s skies long enough to know its rhythms—its open-hearted passions, its shifting classes, and the quiet thrill that any encounter might change you forever.',
        '',
        '*(Describe your **race**, **class**, **starting region**, and what you are doing as today begins.)*',
    ].join('\n'),

    custom: [
        '*(Custom Opening — Set the scene, your background, starting location in Aethelis, and any characters present however you wish.)*',
    ].join('\n'),
};

export const WORLD_LORE = [
    {
        title: 'Aethelis — World Overview & Open Values',
        keys: ['Aethelis', 'world', 'culture', 'values', 'society', 'attraction'],
        content: [
            'Aethelis is a vibrant high-fantasy world where attractive mortals and sentient monsters coexist across five major regions.',
            'Cultural Norms: People are candid about attraction, beauty, and desire; flirting, bold fashion, and consensual intimacy carry little stigma. Still, personal boundaries, status, and power dynamics matter deeply—some realms prize courtesy and contracts, while wilder lands respect strength.',
            'Growth & Magic: Classes, monsters, and relics actively evolve through deeds, experience, and transformation. Changing form, race, or station is rare enough to draw awe, yet accepted as part of Vaelora\'s living world.',
        ].join('\n'),
    },
    {
        title: 'Vaelora — Goddess of Growth & Change',
        keys: ['Vaelora', 'goddess', 'reincarnation', 'blessing', 'growth', 'change'],
        content: [
            'Vaelora is the radiant, curious Goddess of Growth and Change who presides over the timeless threshold beyond Aethelis.',
            'Nature: Obsessed with evolution, transformation, and potential, she delights in bringing newcomers into Aethelis and watching how their classes, bodies, and bonds reshape them.',
            'Role: Grants reincarnated or transported souls their initial class and landing region. Rarely intervenes directly, though her Waystones and rare blessings echo her favor.',
        ].join('\n'),
    },
];

export const REGIONS = [
    {
        id: 'valenreach',
        title: 'Region: Valenreach (Fantasy Kingdom)',
        keys: ['Valenreach', 'Cresthaven', 'kingdom', 'guild', 'adventurers'],
        content: [
            'A bustling, sunlit multi-race fantasy kingdom centered on the white-stone capital of **Cresthaven**. Known for its thriving Adventurers\' Guild, open-air markets, and cosmopolitan blend of humans, elves, beastkin, and visiting monsterfolk.',
            'Key Places: **Cresthaven Guild Hall** (quests, rank tests, party boards), **Rosewater Market** (potions, curios, and questionable relics), **The Silver-Lantern Inn** (lively adventurer hub), **Noble Quarter** (gilded estates and courtly intrigue).',
            'Key Figures: **Guildmaster Brenna** (scarred veteran beastkin), **Arch-Merchant Lysander** (broker of rare dungeon loot), and occasional reincarnators passing through.',
        ].join('\n'),
    },
    {
        id: 'pelagis',
        title: 'Region: Pelagis (Waterfall Citadel of the Tidekin)',
        keys: ['Pelagis', 'Tidekin', 'fish-people', 'waterfall', 'citadel', 'aquatic'],
        content: [
            'A breathtaking terraced city of iridescent pearl-stone and cascading waterfalls, home to the graceful, aquatic **Tidekin** (reminiscent of Zora). Canals replace streets, and music resonates through crystal aqueducts.',
            'Key Places: **The Pearl Spire** (royal court overlooking the Great Falls), **Tide-Pools of Resonance** (communal thermal baths famed for open sensuality and healing), **Coral Bazaar** (amphibious crafts and sea-relics), **Deep-Current Gate** (submerged passage to abyssal reefs).',
            'Key Figures: **High-Siren Nerissa** (regent of the Spire), **Master-Smith Coralis** (forger of hydro-infused gear).',
        ].join('\n'),
    },
    {
        id: 'kurohana',
        title: 'Region: Kurohana (Eastern Lantern Realm)',
        keys: ['Kurohana', 'eastern', 'japanese', 'Lantern Quarter', 'Crimson Camellia', 'courtesan'],
        content: [
            'A refined, cherry-blossom and paper-lantern realm of tiered pagodas, misty hot springs, and sharp-witted etiquette where beauty, artistry, and lethal skill intertwine.',
            'Key Places: **The Lantern Quarter** (pleasure district of silk, music, and high-stakes contracts), **The Crimson Camellia** (Yukari\'s renowned luxury inn and courtesan house), **Ivory Magistrate Ward** (clan politics and samurai patrols), **Shrine-Path Ridge** (torii-lined trail leading toward the Verdant Wilds).',
            'Key Figures: **Yukari** (owner of The Crimson Camellia and famed courtesan), **Lord Kagenori** (ambitious magistrate), **Madame Haru** (guild charter broker).',
        ].join('\n'),
    },
    {
        id: 'verdant_wilds',
        title: 'Region: The Verdant Wilds (Monster Wilderness)',
        keys: ['Verdant Wilds', 'wilderness', 'forest', 'brigands', 'Forest Shrine', 'monsters'],
        content: [
            'A vast, untamed expanse of towering emerald canopy, mist-choked valleys, and overgrown ruins stretching between Valenreach and Kurohana. Monsters, predatory spirits, and opportunistic brigands prowl its roads looking to take advantage of unwary travelers.',
            'Key Places: **Brigand\'s Crossing** (ambush-prone trade ford), **Whispering Canopy** (territory of Alraunes and Beastkin tribes), **Sunken Ruins** (cursed trinket caches), **The Secluded Forest Shrine** (weathered torii sanctuary bordering Kurohana where Keros resides).',
            'Key Figures: **Keros** (ancient 9-tailed kitsune "god" of the Forest Shrine), **Captain Vex** (charismatic brigand leader).',
        ].join('\n'),
    },
    {
        id: 'endless_delve',
        title: 'Region: The Endless Delve (Bottomless Dungeon)',
        keys: ['Endless Delve', 'dungeon', 'bottomless', 'strata', 'traps', 'demon lord'],
        content: [
            'A colossal, seemingly bottomless subterranean labyrinth of shifting strata, ancient traps, priceless loot, and terrifyingly powerful beings. Adventurers descend for glory and relics; the deeper floors warp mana and house demonic courts.',
            'Key Places: **Upper Trap Corridors** (floors 1–10; trick snares and low-rank imps like Vixxy), **Crystal Caverns** (mana-rich mid-strata), **Demon-Gate Strata** (domain of lesser demon lords), **The Abyssal Vaults** (uncharted depths of mythic artifacts).',
            'Key Figures: **Vixxy** (cunning Lv.1 Lesser Imp lurking in the upper corridors), **The Floor-Throne Demon Lord** (tyrant of the deeper demonic stratum).',
        ].join('\n'),
    },
];

export const RACES = [
    {
        title: 'Race: Human',
        keys: ['Human', 'humans'],
        content: 'Adaptable, ambitious, and diverse, humans thrive in Valenreach and Kurohana. They lack innate monstrous traits but master classes and hybrid skills faster than almost any other people.',
    },
    {
        title: 'Race: Elf',
        keys: ['Elf', 'elves', 'elven'],
        content: 'Graceful, long-lived, and acutely sensitive to mana and physical sensation. Elves prize aesthetic perfection, arcane artistry, and unhurried pleasure, often serving as mages, diplomats, or archers.',
    },
    {
        title: 'Race: Tidekin',
        keys: ['Tidekin', 'fish-people', 'aquatic'],
        content: 'Sleek, radiant aquatic humanoids of Pelagis with pearlescent scales, flowing head-fins, and resonant voices. Agile swimmers and gifted hydro-mages who celebrate communal warmth and beauty.',
    },
    {
        title: 'Race: Kitsune',
        keys: ['Kitsune', 'fox-spirit', 'nine-tailed'],
        content: 'Vulpine spirit-folk with fox ears, sharp claws, and lush tails (up to nine for ancient masters). Gifted in illusion and transmutation magic; prone to corruption that twists their loyalty into possessive harem-building.',
    },
    {
        title: 'Race: Imp / Succubus & Incubus',
        keys: ['Imp', 'Succubus', 'Incubus', 'demon', 'level drain'],
        content: 'Lesser imps begin small, weak, and insecure, but feed on vital essence or levels through intensely pleasurable, addictive intimacy. Absorbing power evolves them into voluptuous Succubi/Incubi (Lv.50) and commanding High Fiends (Lv.100).',
    },
    {
        title: 'Race: Beastkin',
        keys: ['Beastkin', 'wolfkin', 'catfolk', 'demihuman'],
        content: 'Athletic, expressive folk bearing animal ears, tails, and sharp senses (lupine, feline, vulpine, or bovine). Direct in affection and rivalry, common across Valenreach\'s guilds and the Verdant Wilds.',
    },
    {
        title: 'Race: Oni',
        keys: ['Oni', 'horned'],
        content: 'Tall, statuesque, horned warriors of Kurohana and the mountain wilds. Famous for immense strength, bold appetites for drink and romance, and fierce respect for anyone who can match their spirit.',
    },
    {
        title: 'Race: Slime-Kin',
        keys: ['Slime-Kin', 'slime', 'ooze'],
        content: 'Translucent, jewel-toned shapeshifters found near the Endless Delve and damp caverns. Malleable, tactile, and endlessly curious about mortal sensations, able to reshape their curves and absorb potions.',
    },
    {
        title: 'Race: Dragonkin',
        keys: ['Dragonkin', 'draconic'],
        content: 'Proud, striking beings with gleaming scales, curved horns, and draconic tails. Drawn to treasure, strength, and worthy partners; their sheer presence commands rooms in both Valenreach and the Delve.',
    },
    {
        title: 'Race: Alraune',
        keys: ['Alraune', 'plant-girl', 'flora'],
        content: 'Alluring botanical nymphs of the Verdant Wilds whose blossoms exude intoxicating sweet nectar. Seductive and nurturing, they lure travelers into lush glades to feed on mana and affection.',
    },
];

export const ITEMS = [
    {
        id: 'corrupted_shrine_amulet',
        title: 'Item: Corrupted Shrine Amulet',
        keys: ['Corrupted Shrine Amulet', 'corrupted amulet', 'shrine amulet'],
        content: 'Key/Cursed Relic: A cracked obsidian talisman humming with dark vulpine miasma. Mechanics: Carrying or gifting this to Keros immediately triggers his corruption claiming arc (the_claiming). Emits a warm, possessive pull on nearby spirits.',
    },
    {
        id: 'runic_soul_collar',
        title: 'Item: Runic Soul-Collar',
        keys: ['Runic Soul-Collar', 'soul-collar', 'collar'],
        content: 'Key Item: A velvet-lined silver band etched with obedience runes. Mechanics: Binds a willing or defeated wearer to a master\'s commands and tracks dominant/submissive vows (used in Vixxy\'s servant/pet paths and similar routes).',
    },
    {
        id: 'velvet_guild_token',
        title: 'Item: Velvet Guild Token',
        keys: ['Velvet Guild Token', 'guild token', 'courtesan token'],
        content: 'Key Item: A lacquered crimson medallion from Kurohana\'s Lantern Quarter. Mechanics: Grants VIP entry to The Crimson Camellia, discounts services, and unlocks private contracts with Yukari.',
    },
    {
        id: 'goddess_waystone',
        title: 'Item: Goddess\'s Waystone',
        keys: ['Goddess\'s Waystone', 'waystone'],
        content: 'Key Item: A palm-sized prism gifted by Vaelora. Mechanics: Glows softly near major turning points or class evolutions; can anchor a safe fast-travel return to a previously visited sanctuary once per week.',
    },
    {
        id: 'elixir_of_vitality',
        title: 'Item: Elixir of Vitality',
        keys: ['Elixir of Vitality', 'vitality potion', 'healing elixir'],
        content: 'Consumable: A ruby-gold restorative brewed in Valenreach. Mechanics: Restores HP and Willpower, clears mild exhaustion, and temporarily stabilizes drained energy (cannot restore permanently drained levels).',
    },
    {
        id: 'alraune_nectar',
        title: 'Item: Alraune Nectar',
        keys: ['Alraune Nectar', 'nectar'],
        content: 'Consumable: Sweet, luminescent honey harvested in the Verdant Wilds. Mechanics: Sharpens physical sensitivity, lowers inhibitions, and grants +2 temporary Charm/Willpower resistance penalty during intimate contests.',
    },
    {
        id: 'spirit_ward_incense',
        title: 'Item: Spirit-Ward Incense',
        keys: ['Spirit-Ward Incense', 'ward incense'],
        content: 'Consumable: Fragrant cedar sticks from Kurohana shrines. Mechanics: Dispels minor illusions, calms restless spirits, and slows corruption buildup when burned during rest.',
    },
    {
        id: 'mirror_of_shifting_flesh',
        title: 'Item: Mirror of Shifting Flesh (Cursed)',
        keys: ['Mirror of Shifting Flesh', 'shifting mirror', 'gender swap'],
        content: 'Cursed Transformative: An ornate hand-mirror found in dungeon vaults. Mechanics: Gazing into it while channeling mana smoothly reshapes the holder\'s sex and silhouette to their opposite form; lasts until dispelled by a high shrine rite or embraced permanently.',
    },
    {
        id: 'ring_of_fox_fire',
        title: 'Item: Ring of Fox-Fire (Cursed)',
        keys: ['Ring of Fox-Fire', 'fox-fire ring', 'kitsune ring'],
        content: 'Cursed Transformative: A warm gold band set with a crimson ember. Mechanics: Gradually sprouts fox ears, sharp senses, and a plush tail over 3 stages; boosts illusion magic while making the wearer crave vulpine companionship.',
    },
    {
        id: 'blighted_imp_bangle',
        title: 'Item: Blighted Imp-Bangle (Cursed)',
        keys: ['Blighted Imp-Bangle', 'imp-bangle', 'demon bangle'],
        content: 'Cursed Transformative: A dark bronze wrist-cuff from the Endless Delve. Mechanics: Slowly awakens demonic horns, spade-tail, and heightened sensitivity to essence drain; difficult to remove without a master\'s release or purification.',
    },
    {
        id: 'sirens_pearl',
        title: 'Item: Siren\'s Pearl (Cursed)',
        keys: ['Siren\'s Pearl', 'siren pearl', 'tidekin pearl'],
        content: 'Cursed Transformative: A glowing aquamarine orb from Pelagis\'s deep reefs. Mechanics: Absorbing its shimmer grants water-breathing and pearlescent Tidekin fins/scales over 3 stages, deepening allure and affinity for water.',
    },
];

export const CARTRIDGE_SETTINGS = {
    name: 'Aethelis — Realms of Growth (RPG + Modular Paths)',
    description: 'High-fantasy narrator cartridge for Aethelis: Classic JRPG ruleset, Traditional + opt-in Competitions Lewd Combat, Dynamic Class System, Dungeon Maps, Lorebook Agent (standalone Aethelis Lorebook), and the lightweight scene-scoped Aethelis Paths script.',
    blueprints: {
        blueprintId: 'scripted_game',
        tokenBudget: 2400,
        modules: {
            world: true,
            bonds: false,
            notebook: true,
            npcs: true,
            customTrackers: true,
            chatter: false,
            cyoa: true,
            writingCraft: true,
            rpgSheet: true,
            economy: true,
            factions: false,
            combat: true,
            lorebookAgent: true,
            worldProgression: false,
            classSystem: true,
            scripting: true,
            dungeonMaps: true,
            sceneView: false,
            companion: true,
        },
    },
    trackers: {
        world: {
            timeFormat: 'day_12h',
            staleAfterTurns: 8,
            maxThreads: 4,
            maxTimers: 3,
            maxOffscreen: 4,
        },
        customTrackers: {
            schemas: [],
            dynamicEnabled: true,
            maxTemporary: 3,
            maxPermanent: 2,
        },
    },
    writing: {
        writingCraft: {
            enabled: true,
            styleId: 'literary',
            banListMode: 'short',
            storyConfig: {
                pov: 'second person',
                pace: 'steady',
                tone: 'vibrant, sensual, adventurous high fantasy',
                genre: 'isekai high fantasy RPG',
            },
            addons: {
                strictUserAgency: true,
                noPlotArmor: false,
                immersiveHtml: false,
                thinkingCap: true,
            },
        },
    },
    rpgCombat: {
        diceStrictness: 'dramatic',
        rpg: {
            rulesetId: 'classic_jrpg',
            autoLevelUpPause: true,
        },
        combat: {
            style: 'traditional',
            lewdEnabled: true,
            lewdTriggerMode: 'competitions',
            lewdControlMode: 'auto',
        },
        classSystem: {
            racesEnabled: true,
            raceEvolutionsEnabled: true,
            transformationsEnabled: true,
            allowLewdClasses: true,
            campaignRecords: true,
        },
        lorebook: {
            maxActivations: 10,
            runEveryTurns: 2,
            mode: 'basic',
            campaignPrefix: 'Aethelis',
        },
    },
};
