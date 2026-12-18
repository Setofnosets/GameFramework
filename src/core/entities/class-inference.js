/**
 * Picks a class for a generated character from whatever context is available
 * (bio, personality, an explicit "Class:" line, the campaign's own custom classes)
 * instead of always falling back to the genre's showcase class.
 * Pure JS, no DOM or SillyTavern dependencies.
 */

/** Per-genre starter kits. The first kit of each genre is its Quick Start showcase class. */
export const CLASS_KITS = {
    fantasy: [
        { className: 'Spellblade', archetype: 'Wandering Ruin-Delver', keywords: ['spellblade', 'spellsword', 'runeblade', 'battlemage', 'battle mage', 'magic knight', 'rune'], traits: ['Arcane Riposte', 'Keen Eye for Traps', 'Battlefield Poise'], abilities: ['Runic Slash', 'Aegis Ward', 'Second Wind'] },
        { className: 'Arcanist', archetype: 'Tower-Trained Scholar', keywords: ['wizard', 'mage', 'sorcer*', 'arcane', 'spell', 'magic', 'tome', 'scholar', 'academy', 'enchant*', 'warlock', 'witch', 'mana'], traits: ['Arcane Insight', 'Bookish Memory', 'Mana Sense'], abilities: ['Arcane Bolt', 'Mage Shield', 'Detect Magic'] },
        { className: 'Shadowblade', archetype: 'Rooftop Opportunist', keywords: ['thief', 'rogue', 'assassin', 'stealth', 'sneak', 'shadow', 'pickpocket', 'burglar', 'spy', 'cunning', 'dagger', 'smuggl*'], traits: ['Light Fingers', 'Silent Step', 'Street Smarts'], abilities: ['Backstab', 'Vanish', 'Pick Lock'] },
        { className: 'Warden', archetype: 'Frontier Tracker', keywords: ['ranger', 'hunter', 'archer', 'bow', 'forest', 'wilds', 'woods', 'beast', 'tracker', 'scout', 'druid', 'nature', 'animal'], traits: ['Trailwise', 'Eagle Eye', 'Beast Empathy'], abilities: ['Aimed Shot', 'Hunter\'s Mark', 'Camouflage'] },
        { className: 'Oathsworn', archetype: 'Temple Guardian', keywords: ['paladin', 'knight', 'holy', 'oath', 'faith', 'temple', 'priest', 'cleric', 'divine', 'god', 'church', 'crusad*', 'templar'], traits: ['Unbroken Oath', 'Radiant Resolve', 'Shield Discipline'], abilities: ['Smite', 'Lay on Hands', 'Rallying Cry'] },
        { className: 'Sellsword', archetype: 'Battle-Scarred Mercenary', keywords: ['warrior', 'mercenary', 'soldier', 'fighter', 'brawl', 'barbarian', 'gladiator', 'axe', 'greatsword', 'veteran', 'muscle*', 'strong'], traits: ['Iron Constitution', 'Battle-Hardened', 'Intimidating Presence'], abilities: ['Cleave', 'Shield Bash', 'Second Wind'] },
        { className: 'Troubadour', archetype: 'Silver-Tongued Wanderer', keywords: ['bard', 'music*', 'singer', 'singing', 'song', 'lute', 'perform*', 'charm', 'noble', 'diplomat', 'courtier', 'merchant', 'trader', 'flirt*'], traits: ['Silver Tongue', 'Crowd Reader', 'Well-Travelled'], abilities: ['Inspiring Tune', 'Captivate', 'Cutting Words'] },
        { className: 'Hearthmender', archetype: 'Village Healer', keywords: ['healer', 'herb*', 'medic', 'nurse', 'apothecar*', 'alchem*', 'potion', 'caretak*', 'kind', 'gentle', 'maid', 'cook'], traits: ['Steady Hands', 'Herb Lore', 'Calming Presence'], abilities: ['Mend Wounds', 'Brew Remedy', 'Soothing Word'] },
    ],
    modern: [
        { className: 'Field Investigator', archetype: 'Urban Fixer', keywords: ['detective', 'investigat*', 'cop', 'police', 'journalist', 'reporter', 'private eye', 'fixer'], traits: ['Streetwise', 'Cold Read', 'Quick Reflexes'], abilities: ['Tactical Assessment', 'Breach & Clear', 'Call in a Favor'] },
        { className: 'Operator', archetype: 'Ex-Military Contractor', keywords: ['soldier', 'military', 'marine', 'mercenary', 'bodyguard', 'veteran', 'gun', 'sniper', 'fighter', 'boxer'], traits: ['Combat Drills', 'Situational Awareness', 'Hard to Kill'], abilities: ['Suppressing Fire', 'Tactical Reload', 'Close-Quarters Takedown'] },
        { className: 'Netrunner', archetype: 'Basement Hacker', keywords: ['hacker', 'hack*', 'programmer', 'coder', 'computer', 'tech', 'engineer*', 'nerd', 'gamer', 'student'], traits: ['Code Fluent', 'Pattern Spotter', 'Night Owl'], abilities: ['Backdoor Access', 'Signal Trace', 'Remote Override'] },
        { className: 'Face', archetype: 'Smooth Operator', keywords: ['charm', 'con artist', 'grifter', 'socialite', 'celebrity', 'idol', 'model', 'business', 'ceo', 'lawyer', 'politic*', 'flirt*', 'seduc*'], traits: ['Magnetic Charm', 'Poker Face', 'Well Connected'], abilities: ['Fast Talk', 'Read the Room', 'Leverage'] },
        { className: 'Medic', archetype: 'Off-Shift Paramedic', keywords: ['doctor', 'nurse', 'medic', 'paramedic', 'surgeon', 'healer', 'caretak*', 'kind', 'gentle'], traits: ['Steady Hands', 'Triage Instinct', 'Calm Under Pressure'], abilities: ['Field Dressing', 'Adrenaline Shot', 'Diagnose'] },
    ],
    scifi: [
        { className: 'Void Vanguard', archetype: 'Orbital Salvager', keywords: ['salvag*', 'spacer', 'void', 'zero-g', 'derelict'], traits: ['Zero-G Acrobat', 'Systems Overclock', 'Iron Nerves'], abilities: ['EMP Burst', 'Kinetic Barrier', 'Precision Thruster Dash'] },
        { className: 'Pilot', archetype: 'Hotshot Flyboy', keywords: ['pilot', 'fly', 'ship', 'captain', 'navigator', 'racer', 'smuggl*'], traits: ['Ace Reflexes', 'Stellar Navigation', 'Reckless Nerve'], abilities: ['Evasive Maneuvers', 'Strafing Run', 'Hard Burn'] },
        { className: 'Tech Specialist', archetype: 'Ship\'s Engineer', keywords: ['engineer*', 'mechanic*', 'hacker', 'tech', 'android', 'robot', 'scientist', 'drone'], traits: ['Jury-Rigger', 'Machine Whisperer', 'Analytical Mind'], abilities: ['Overload Circuit', 'Deploy Drone', 'Field Repair'] },
        { className: 'Psion', archetype: 'Awakened Telepath', keywords: ['psychic', 'psion', 'telepath*', 'mind', 'esper', 'mystic', 'force', 'precog'], traits: ['Mind Shield', 'Empathic Link', 'Uncanny Foresight'], abilities: ['Psychic Lance', 'Telekinetic Shove', 'Mind Read'] },
        { className: 'Marine', archetype: 'Colonial Trooper', keywords: ['marine', 'soldier', 'trooper', 'mercenary', 'bounty', 'hunter', 'warrior', 'gun', 'armor'], traits: ['Drop-Trained', 'Armor Discipline', 'Squad Tactics'], abilities: ['Suppressing Fire', 'Frag Toss', 'Shield Wall'] },
    ],
    horror: [
        { className: 'Occult Archivist', archetype: 'Reluctant Survivor', keywords: ['occult', 'folklor*', 'librar*', 'archiv*', 'scholar', 'historian', 'professor', 'ritual', 'witch'], traits: ['Steady Pulse', 'Occult Lore', 'Quiet Footsteps'], abilities: ['Banish Shadow', 'Desperate Dodge', 'Read the Signs'] },
        { className: 'Hunter', archetype: 'Monster Stalker', keywords: ['hunter', 'slayer', 'shotgun', 'gun', 'soldier', 'cop', 'police', 'veteran', 'vengeance'], traits: ['Grim Resolve', 'Trap Craft', 'Monster Lore'], abilities: ['Silver Round', 'Set Snare', 'Fearless Charge'] },
        { className: 'Medium', archetype: 'Haunted Sensitive', keywords: ['medium', 'psychic', 'ghost', 'spirit', 'seance', 'haunt', 'vision', 'dream', 'cursed'], traits: ['Spirit Sight', 'Uncanny Intuition', 'Restless Sleep'], abilities: ['Commune', 'Ward Circle', 'Exorcise'] },
        { className: 'Survivor', archetype: 'Wrong Place, Wrong Time', keywords: ['student', 'teen', 'nurse', 'doctor', 'janitor', 'worker', 'mechanic*', 'ordinary', 'mother', 'father'], traits: ['Quick Thinking', 'Adrenaline Surge', 'Hide in Plain Sight'], abilities: ['Improvised Weapon', 'Barricade', 'Run!'] },
    ],
    isekai: [
        { className: 'Aether Sovereign', archetype: 'Otherworlder Prodigy', keywords: ['summoned', 'reincarnat*', 'otherworld', 'chosen', 'prodigy', 'cheat'], traits: ['Appraisal Eye', 'Rapid Growth', 'Mana Affinity'], abilities: ['Aether Slash', 'Skill Copy', 'Overdrive Aura'] },
        { className: 'Sage', archetype: 'Overpowered Spellcaster', keywords: ['mage', 'wizard', 'magic', 'spell', 'sage', 'witch', 'mana', 'scholar'], traits: ['Infinite Mana Pool', 'Chant Skip', 'Library Mind'], abilities: ['Meteor', 'Barrier Dome', 'Teleport'] },
        { className: 'Tamer', archetype: 'Monster Befriender', keywords: ['tamer', 'beast', 'monster', 'slime', 'familiar', 'animal', 'summon*', 'pet'], traits: ['Monster Affinity', 'Bond Link', 'Gentle Voice'], abilities: ['Tame', 'Pack Tactics', 'Summon Familiar'] },
        { className: 'Blacksmith', archetype: 'Crafting Cheat', keywords: ['smith', 'craft*', 'forge', 'merchant', 'shop', 'cook', 'farmer', 'alchem*', 'slow life'], traits: ['Master Craftsman', 'Appraisal Eye', 'Haggler'], abilities: ['Forge Masterwork', 'Reinforce', 'Mass Production'] },
        { className: 'Hero', archetype: 'Summoned Champion', keywords: ['hero', 'sword', 'knight', 'warrior', 'champion', 'demon lord', 'fighter'], traits: ['Hero\'s Blessing', 'Indomitable', 'Natural Leader'], abilities: ['Holy Sword Art', 'Rally', 'Limit Break'] },
    ],
};

/**
 * Starting spells of the spellcasting kits, by kit class: cantrips plus spell names per slot level.
 * Kits not listed here cast nothing.
 */
export const KIT_SPELLS = {
    Spellblade: { cantrips: ['Spark'], slots: { 1: ['Burning Edge', 'Shield Rune'], 2: ['Lightning Bolt'] } },
    Arcanist: { cantrips: ['Spark', 'Mage Hand'], slots: { 1: ['Magic Missile', 'Frost Cone'], 2: ['Lightning Bolt'] } },
    Warden: { cantrips: ['Druidcraft'], slots: { 1: ['Entangle', 'Speak with Animals'], 2: ['Pass Without Trace'] } },
    Oathsworn: { cantrips: ['Sacred Flame'], slots: { 1: ['Bless', 'Mend Wounds'], 2: ['Aura of Courage'] } },
    Troubadour: { cantrips: ['Minor Illusion'], slots: { 1: ['Charm Person', 'Healing Word'], 2: ['Suggestion'] } },
    Hearthmender: { cantrips: ['Spare the Dying'], slots: { 1: ['Mend Wounds', 'Purify Food'], 2: ['Restoration'] } },
    Psion: { cantrips: ['Mind Spike'], slots: { 1: ['Telekinetic Grip', 'Psychic Shield'], 2: ['Mind Blast'] } },
    'Occult Archivist': { cantrips: ['Candlelight'], slots: { 1: ['Ward of Salt'], 2: ['Banishing Rite'] } },
    Medium: { cantrips: ['Spirit Whisper'], slots: { 1: ['Ghostly Hand', 'Sense the Dead'], 2: ['Exorcism Rite'] } },
    'Aether Sovereign': { cantrips: ['Mana Spark'], slots: { 1: ['Aether Bolt', 'Barrier'], 2: ['Flame Lance'] } },
    Sage: { cantrips: ['Mana Spark', 'Light'], slots: { 1: ['Fireball', 'Barrier Dome'], 2: ['Teleport'] } },
    Tamer: { cantrips: ['Beast Call'], slots: { 1: ['Bond Heal'], 2: ['Summon Familiar'] } },
};

/** Spellcasting class names with no kit of their own still get a basic arcane or divine list. */
const CASTER_WORD_RE = /necro|warlock|witch|sorcer|wizard|mage|magus|shaman|priest|cleric|druid|summon|enchant|illusion|oracle|mystic|occult|psychic|esper|alchem/i;
const DIVINE_WORD_RE = /priest|cleric|shaman|oracle|druid|healer|saint/i;

/** Starting spells for a kit (or, without one, a caster class name): `{ cantrips: [], slots: {} }`. */
export function spellsForKit(kit, className = '') {
    const own = kit && KIT_SPELLS[kit.className];
    if (own) return { cantrips: [...own.cantrips], slots: Object.fromEntries(Object.entries(own.slots).map(([l, v]) => [l, [...v]])) };
    if (!kit && CASTER_WORD_RE.test(String(className || ''))) {
        return DIVINE_WORD_RE.test(className)
            ? { cantrips: ['Sacred Flame'], slots: { 1: ['Bless', 'Mend Wounds'], 2: ['Spirit Guardians'] } }
            : { cantrips: ['Spark'], slots: { 1: ['Arcane Bolt', 'Mage Armor'], 2: ['Shadow Grasp'] } };
    }
    return { cantrips: [], slots: {} };
}

/** Class words that are kept as-is when they appear in a character's own text. */
const COMMON_CLASS_WORDS = [
    'paladin', 'rogue', 'ranger', 'cleric', 'wizard', 'sorcerer', 'sorceress', 'warlock', 'druid', 'bard', 'monk',
    'barbarian', 'fighter', 'knight', 'assassin', 'thief', 'necromancer', 'priest', 'priestess', 'alchemist',
    'samurai', 'ninja', 'witch', 'shaman', 'berserker', 'gunslinger', 'artificer', 'summoner', 'spellblade',
    'mage', 'archer', 'hunter', 'healer', 'templar', 'inquisitor', 'oracle', 'enchanter', 'enchantress',
    'illusionist', 'duelist', 'mercenary', 'gladiator', 'succubus', 'tamer', 'netrunner', 'pilot', 'medic',
];

function titleCase(s) {
    return String(s || '').trim().split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function escapeRe(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hashString(s) {
    let h = 0;
    for (const ch of String(s || '')) h = ((h * 31) + ch.charCodeAt(0)) >>> 0;
    return h;
}

/** Whole-word match (plurals allowed); a trailing `*` makes it a stem match ("sorcer*" hits sorcerer/sorcery). */
function wordRe(word) {
    const w = String(word).toLowerCase();
    if (w.endsWith('*')) return new RegExp(`(^|[^a-z])${escapeRe(w.slice(0, -1))}`, 'i');
    return new RegExp(`(^|[^a-z])${escapeRe(w)}(e?s)?([^a-z]|$)`, 'i');
}

/** An explicit "Class: X" / "Occupation: X" style field in a card or persona. */
export function findExplicitClass(text = '') {
    const m = String(text || '').match(/(?:^|\n|\.|;)\s*(?:class|job|role|occupation|profession|vocation)\s*[:=\-–]\s*([A-Za-z][A-Za-z' \-/]{1,40})/i);
    if (!m) return '';
    const val = m[1].split(/[\n,.;(]/)[0].trim().replace(/\s+/g, ' ');
    if (!val || val.split(' ').length > 4) return '';
    return titleCase(val);
}

function scoreKit(kit, lower) {
    let score = 0;
    for (const kw of kit.keywords || []) if (wordRe(kw).test(lower)) score++;
    return score;
}

/**
 * Chooses a class for a character.
 * @param {object} opts
 * @param {string} opts.text        Bio, personality, appearance, species… anything descriptive.
 * @param {string} opts.genre       fantasy | modern | scifi | horror | isekai.
 * @param {string[]} opts.knownClasses Class names already used in this campaign (custom classes included).
 * @param {string} opts.seed        Stable value (usually the name) used to vary the pick when the text gives no hint.
 * @returns {{ className: string, archetype: string, traits: string[], abilities: string[], reason: string }}
 */
export function inferClassFromContext(opts = {}) {
    const res = pickClass(opts);
    if (res.traits.length || res.abilities.length) return res;
    // A class picked by name with no matching kit: give it entries of its own, never the showcase kit's.
    const kit = kitForGivenClass({ className: res.className, text: opts.text, genre: opts.genre });
    return { ...res, archetype: res.archetype || kit.archetype, traits: kit.traits, abilities: kit.abilities, spells: kit.spells };
}

function pickClass({ text = '', genre = 'fantasy', knownClasses = [], seed = '' } = {}) {
    const kits = CLASS_KITS[genre] || CLASS_KITS.fantasy;
    const raw = String(text || '');
    const lower = raw.toLowerCase();

    // Best-matching starter kit (for archetype, traits and abilities).
    let best = null;
    let bestScore = 0;
    for (const kit of kits) {
        const s = scoreKit(kit, lower);
        if (s > bestScore) { best = kit; bestScore = s; }
    }
    const kitFields = (kit) => kit
        ? { archetype: kit.archetype, traits: [...kit.traits], abilities: [...kit.abilities], spells: spellsForKit(kit) }
        : { archetype: '', traits: [], abilities: [], spells: { cantrips: [], slots: {} } };

    const explicit = findExplicitClass(raw);
    if (explicit) return { className: explicit, ...kitFields(best), reason: 'explicit' };

    // Custom / campaign classes mentioned in the text win next, longest name first.
    const known = [...new Set((knownClasses || []).map(n => String(n || '').trim()).filter(n => n.length > 2))]
        .sort((a, b) => b.length - a.length);
    for (const name of known) {
        if (wordRe(name).test(lower)) return { className: name, ...kitFields(best), reason: 'known' };
    }

    for (const word of COMMON_CLASS_WORDS) {
        if (wordRe(word).test(lower)) {
            const kitHit = kits.find(k => k.className.toLowerCase() === word);
            return { className: kitHit ? kitHit.className : titleCase(word), ...kitFields(kitHit || best), reason: 'class-word' };
        }
    }

    if (best) return { className: best.className, ...kitFields(best), reason: 'keywords' };

    // No hint at all: vary the pick by name instead of always handing out the showcase class.
    const pick = kits[hashString(seed || raw) % kits.length];
    return { className: pick.className, ...kitFields(pick), reason: 'genre' };
}

/** A kit matching a class name: the kit's own class, or one whose keywords name it ("Paladin" → Oathsworn). */
function kitNamedBy(kits, className) {
    const lower = String(className || '').toLowerCase().trim();
    if (!lower) return null;
    const exact = kits.find(k => k.className.toLowerCase() === lower);
    if (exact) return exact;
    let best = null;
    let bestScore = 0;
    for (const kit of kits) {
        const s = scoreKit(kit, lower);
        if (s > bestScore) { best = kit; bestScore = s; }
    }
    return best;
}

/**
 * Starter traits and abilities for a character whose class was given by the user.
 * Looks for a kit named by the class (this genre first, then any genre), then one that fits the
 * character's text; a class no kit knows gets entries named after it instead of another class's kit.
 * @returns {{ archetype: string, traits: string[], abilities: string[], spells: { cantrips: string[], slots: object }, reason: string }}
 */
export function kitForGivenClass({ className = '', text = '', genre = 'fantasy' } = {}) {
    const name = titleCase(String(className || '').trim().replace(/\s+/g, ' '));
    const kits = CLASS_KITS[genre] || CLASS_KITS.fantasy;
    const fields = (kit, reason) => ({ archetype: kit.archetype, traits: [...kit.traits], abilities: [...kit.abilities], spells: spellsForKit(kit), reason });
    const own = kitNamedBy(kits, name);
    if (own) return fields(own, 'class');
    for (const [g, list] of Object.entries(CLASS_KITS)) {
        if (g === genre) continue;
        const hit = kitNamedBy(list, name);
        if (hit) return fields(hit, 'class-other-genre');
    }
    const lower = String(text || '').toLowerCase();
    let best = null;
    let bestScore = 0;
    for (const kit of kits) {
        const s = scoreKit(kit, lower);
        if (s > bestScore) { best = kit; bestScore = s; }
    }
    if (best) return { ...fields(best, 'keywords'), archetype: '' };
    const base = name || 'Adventurer';
    return {
        archetype: '',
        traits: [`${base} Training`, 'Keen Instincts', 'Steady Resolve'],
        abilities: [`${base}'s Signature Technique`, 'Focused Strike', 'Second Wind'],
        spells: spellsForKit(null, base),
        reason: 'generic',
    };
}
