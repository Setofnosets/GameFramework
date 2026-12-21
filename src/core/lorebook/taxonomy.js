/**
 * Hierarchical 2-Stage Coarse-to-Fine Lorebook Taxonomy & Cached Entry Cards (Proposal B).
 *
 * Pure native ESM — zero DOM or SillyTavern dependencies.
 * Works on both organized lorebooks (explicit `group` / `Prefix:` / `[Tag]`)
 * and completely flat, ungrouped mega-lorebooks (e.g. 484-entry `savarra.json`).
 */

import { extractJsonObject } from '../prompt/json-extract.js';

const TITLE_COLON_PREFIX_RE = /^([A-Za-z][A-Za-z\s]{1,18}):\s/;
const TITLE_BRACKET_PREFIX_RE = /^\[([A-Za-z][A-Za-z\s]{1,18})\]\s*/;

const CODE_FENCE_RE = /```[\s\S]*?```/g;
const HTML_TAG_RE = /<[^>]+>/g;
const MD_LINK_RE = /\[([^\]]+)\]\([^)]+\)/g;
const MD_HEADING_LINE_RE = /^\s{0,3}#{1,6}\s+.*$/gm;
const MD_BLOCKQUOTE_RE = /^\s*>\s*/gm;
const MD_DECOR_RE = /(\*\*|__|\*|_|`+|~~)/g;
const MD_BULLET_RE = /^\s*[-*•]\s+/gm;
const MULTI_WS_RE = /\s+/g;

const TOKEN_SPLIT_RE = /[^a-z0-9']+/i;
const SENTENCE_SPLIT_RE = /(?<=[.!?])\s+(?=[A-Z"'(\[])/;

const STOP_WORDS = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'but', 'by',
    'can', 'could', 'did', 'do', 'does', 'done', 'during', 'each', 'either',
    'for', 'from', 'get', 'got', 'had', 'has', 'have', 'having', 'he', 'her',
    'here', 'hers', 'herself', 'him', 'himself', 'his', 'how', 'if', 'in',
    'into', 'is', 'it', 'its', 'itself', 'just', 'known', 'like', 'made',
    'make', 'many', 'may', 'me', 'might', 'more', 'most', 'much', 'must',
    'my', 'myself', 'no', 'nor', 'not', 'now', 'of', 'off', 'often', 'on',
    'once', 'one', 'only', 'or', 'other', 'our', 'ours', 'out', 'over', 'own',
    'same', 'she', 'should', 'since', 'so', 'some', 'such', 'than', 'that',
    'the', 'their', 'theirs', 'them', 'themselves', 'then', 'there', 'these',
    'they', 'this', 'those', 'through', 'to', 'too', 'two', 'under', 'until',
    'up', 'upon', 'us', 'very', 'was', 'we', 'were', 'what', 'when', 'where',
    'which', 'while', 'who', 'whom', 'whose', 'why', 'will', 'with', 'within',
    'without', 'would', 'yet', 'you', 'your', 'yours', 'also', 'well', 'both',
    'all', 'any', 'about', 'above', 'after', 'again', 'against', 'along',
    'already', 'always', 'among', 'another', 'around', 'because', 'before',
    'behind', 'below', 'between', 'beyond', 'called', 'cannot', 'every',
    'first', 'found', 'however', 'including', 'later', 'life', 'long', 'main',
    'makes', 'never', 'new', 'next', 'part', 'people', 'place', 'play',
    'player', 'possible', 'rather', 'really', 'several', 'short', 'side',
    'small', 'still', 'story', 'take', 'taken', 'tall', 'tend', 'thing',
    'things', 'though', 'time', 'times', 'told', 'turn', 'used', 'uses',
    'using', 'usually', 'way', 'ways', 'world', 'years', 'young', 'old',
    'large', 'great', 'high', 'low', 'good', 'bad', 'true', 'false', 'major',
    'minor', 'common', 'uncommon', 'rare', 'standing', 'appear', 'appears',
    'appeared', 'encountered', 'features', 'featured', 'introduced', 'added',
    'version', 'series', 'game', 'entry', 'lore', 'character', 'characters',
    'npc', 'npcs', 'location', 'locations', 'item', 'items', 'quest', 'quests',
    'race', 'races', 'species', 'faction', 'factions', 'female', 'male',
    'woman', 'man', 'girl', 'boy', 'human', 'non', 'half', 'full', 'former',
    'current', 'local', 'native', 'named', 'nicknamed', 'serves', 'serving',
    'resides', 'residing', 'lives', 'living', 'member', 'members', 'group',
    'type', 'kind', 'form', 'forms', 'body', 'bodies', 'eyes', 'hair', 'skin',
    'voice', 'wears', 'wearing', 'carries', 'carrying', 'holds', 'holding',
    'desc', 'description', 'overview', 'history', 'notes', 'summary', 'info',
    'details', 'profile', 'background', 'appearance', 'personality',
]);

// Generic structural words we don't want as standalone facet split labels.
const GENERIC_FACET_WORDS = new Set([
    'transformative', 'consumable', 'corruption', 'champions', 'coc2',
    'champion', 'effect', 'effects', 'drink', 'potion', 'food', 'dish',
    'plant', 'herb', 'settlement', 'village', 'city', 'town', 'region',
    'area', 'district', 'kingdom', 'empire', 'forest', 'valley', 'cave',
    'temple', 'ruins', 'tribe', 'clan', 'guild', 'order', 'mercenary',
    'mercenaries', 'captain', 'leader', 'queen', 'king', 'prince', 'princess',
    'lord', 'lady', 'witch', 'mage', 'knight', 'warrior', 'bard', 'guard',
    'priest', 'priestess', 'goddess', 'god', 'deity', 'spirit', 'creature',
    'monster', 'beast', 'folk', 'kin', 'tribe', 'magic', 'spell', 'skill',
    'weapon', 'sword', 'armor', 'ring', 'event', 'ritual', 'battle', 'war',
    'lore', 'general', 'misc', 'other', 'various',
]);

const ENTITY_CATEGORIES = {
    characters: {
        label: 'Characters & NPCs',
        desc: 'Named people, rulers, merchants, companions, bosses, and NPCs',
    },
    locations: {
        label: 'Locations & Regions',
        desc: 'Cities, villages, dungeons, landmarks, realms, shops, and sites',
    },
    items: {
        label: 'Items & Relics',
        desc: 'Consumables, potions, herbs, food, gear, weapons, and artifacts',
    },
    species: {
        label: 'Species & Creatures',
        desc: 'Races, ancestries, tribes of beings, monsters, and wildlife',
    },
    factions: {
        label: 'Factions & Groups',
        desc: 'Guilds, mercenary companies, tribes, orders, armies, and courts',
    },
    quests: {
        label: 'Quests & Events',
        desc: 'Quests, story arcs, wars, rituals, festivals, and laws',
    },
    magic: {
        label: 'Deities & Magic',
        desc: 'Gods, pantheons, spells, curses, blessings, skills, and traits',
    },
    world: {
        label: 'World & General Lore',
        desc: 'Setting overview, concepts, customs, and uncategorized lore',
    },
};

// Precompiled entity-type definitional & lexical patterns
const RE_DEF_QUEST = /\b(?:is|was)\s+(?:a|an|the)\s+(?:(?:side|main|major|minor|optional|repeatable|companion|short|long|multi-?part|hidden|secret|special|story|prologue|epilogue|tutorial)\s+)*(?:quest|mission|task|storyline|arc|event|incident|conflict|battle|siege|war|ritual|ceremony|festival|holiday|tournament|trial|encounter|law|edict|treaty|pact|prophecy)\b/i;
const RE_DEF_ITEM = /\b(?:is|was)\s+(?:a|an|the)\s+(?:(?:consumable|transformative|rare|common|uncommon|magical|enchanted|legendary|ancient|cursed|blessed|alchemical|potent|sweet|bitter|spicy|staple|special|unique|key|quest|useful|valuable|small|gold-tinted|crafted|brewed|cooked|fermented|dried|bottled|edible|drinkable|ornate|silver|golden|dark|enchanted)\s+)*(?:item|consumable|dish|meal|stew|soup|broth|roast|pie|tart|pastry|drink|beverage|liquor|wine|ale|sherry|beer|cider|mead|rum|whiskey|tea|coffee|brew|elixir|tonic|potion|philter|draught|tincture|cream|paste|salve|balm|lotion|ointment|oil|powder|incense|perfume|spice|plant|herb|weed|flower|leaf|leaves|bulb|root|fruit|berry|pepper|mushroom|fungus|seed|grain|nectar|honey|juice|sap|syrup|egg|weapon|sword|blade|dagger|knife|axe|hammer|mace|club|spear|lance|halberd|whip|bow|crossbow|staff|wand|rod|shield|armor|armour|helmet|helm|cloak|cape|mantle|garment|outfit|dress|robe|shirt|boots|gloves|belt|mask|crown|ring|amulet|necklace|pendant|bracelet|collar|chain|lantern|lamp|mirror|orb|relic|artifact|tool|bottle|vial|jar|book|tome|scroll|grimoire|ingredient|reagent|material|ore|gem|crystal|stone|coin|token|food|snack|sweet|candy|cake|bread|cheese|milk|medicine|drug|poison|venom|antidote|accessory|transformative)\b/i;
const RE_DEF_SPECIES = /\b(?:are|is)\s+(?:a|an|the)\s+(?:(?:[\w-]+)\s+){0,3}(?:race|subrace|species|subspecies|breed|lineage|bloodline|ancestry|type|kind|class|variety|family)\s+of\b|\b(?:are)\s+(?:a|an)?\s*(?:(?:[\w-]+)\s+){0,3}(?:race|species|creatures?|beasts?|monsters?|spirits?|humanoids?|demihumans?|fiends?|constructs?|elementals?|beings?|folk|kin)\b/i;
const RE_DEF_LOCATION = /\b(?:is|was)\s+(?:a|an|the)\s+(?:(?:major|minor|small|large|vast|remote|ancient|bustling|ruined|abandoned|hidden|sacred|cursed|wealthy|poor|northern|southern|eastern|western|central|coastal|mountain|subterranean|underground|frozen|snowy|dense|sprawling|fortified|walled|historic|infamous|popular|local|primary|main|quiet|peaceful|dangerous|treacherous|notable|prominent|secret)\s+)*(?:location|region|continent|kingdom|empire|nation|realm|country|province|territory|land|area|zone|district|quarter|city|town|village|settlement|hamlet|outpost|camp|fort|fortress|keep|castle|citadel|palace|tower|watchtower|spire|temple|shrine|sanctuary|cathedral|church|monastery|abbey|ruin|ruins|dungeon|cave|cavern|grotto|lair|den|mine|pit|rift|chasm|canyon|valley|basin|plain|plains|meadow|pasture|field|forest|woods?|woodland|grove|jungle|swamp|marsh|bog|desert|wasteland|tundra|glacier|mountain|peak|ridge|hill|foothills|pass|lake|river|stream|sea|ocean|bay|cove|coast|shore|island|isle|harbor|port|dock|bridge|road|path|street|avenue|square|plaza|market|bazaar|tavern|inn|pub|bar|brothel|shop|store|smithy|forge|bakery|farm|ranch|estate|manor|villa|house|hall|library|academy|college|school|guildhall|arena|garden|graveyard|cemetery|tomb|crypt|landmark|building|structure|establishment|hub|site|island)\b|\bare\s+the\s+(?:[\w-]+\s+){0,3}(?:ruins|remains|mountains|hills|islands|plains|lands|territories|forests|caverns|caves|streets|districts|markets|docks|peaks|wastes|woods)\b/i;
const RE_DEF_FACTION = /\b(?:is|was|are)\s+(?:a|an|the)\s+(?:(?:secret|noble|criminal|military|religious|ancient|powerful|small|large|loosely|mercenary|nomadic|rival|neutral|militant|elite|notorious|infamous|independent|wandering|regional|royal|imperial|outlaw|merchant|tribal)\s+)*(?:faction|guild|order|clan|tribe|sect|cult|cabal|syndicate|cartel|brotherhood|sisterhood|company|mercenary|mercenaries|army|legion|regiment|battalion|brigade|squad|militia|corps|force|coalition|alliance|federation|confederation|council|senate|court|dynasty|organization|organisation|society|association|fellowship|circle|coven|band|gang|crew|troupe|caravan|group|enclave|force)\b/i;
const RE_DEF_MAGIC = /\b(?:is|was)\s+(?:the|a|an)\s+(?:(?:chief|major|minor|ancient|dark|light|forgotten|fallen|twin|high|supreme|patron|solar|lunar|divine|arcane|forbidden|rare|passive|active|cursed|blessed|signature)\s+)*(?:goddess|god|deity|deities|pantheon|angel|archangel|patron|spell|magic|magical|enchantment|curse|hex|blessing|boon|ability|skill|talent|technique|ritual\s+spell|perk|trait|status|condition|mechanic|class|profession|transformation|aura|power|power\s+system)\b/i;
const RE_DEF_CHARACTER = /\b(?:is|was)\s+(?:the|a|an)\s+(?:(?:[\w'-]+)\s+){0,4}(?:monarch|queen|king|prince|princess|emperor|empress|ruler|lord|lady|duke|duchess|baron|baroness|count|countess|noble|governor|mayor|sheriff|judge|commander|captain|general|admiral|leader|chief|chieftain|boss|villain|champion|hero|adventurer|mercenary|knight|warrior|fighter|soldier|guard|warden|sentinel|paladin|ranger|hunter|scout|spy|rogue|thief|assassin|bandit|pirate|bard|minstrel|mage|wizard|witch|sorcerer|sorceress|warlock|druid|shaman|cleric|priest|priestess|monk|nun|oracle|prophet|healer|alchemist|scholar|sage|elder|mentor|trainer|teacher|merchant|shopkeeper|vendor|innkeeper|bartender|tavernkeeper|blacksmith|smith|farmer|rancher|baker|cook|chef|maid|servant|butler|slave|captive|prisoner|companion|follower|ally|rival|daughter|son|sister|brother|wife|husband|mother|father|widow|orphan|resident|inhabitant|citizen|denizen|member|recruit|agent|envoy|ambassador|diplomat|artisan|craftsman|courtesan|prostitute|entertainer|dancer|singer|hermaphrodite|futanari|npc|character|person|woman|man|girl|boy|female|male|matron|patriarch|matriarch|owner|proprietor|keeper|mistress|master|doctor|nurse|librarian|tailor|brewer|herbalist|apothecary|smuggler|outlaw|cultist|fanatic|demoness|succubus|incubus|vampire|werewolf|genie|nymph|dryad|drider|harpy|centaur|minotaur|tanuki|kitsune|lamia|slime)\b|\bwho\s+(?:resides?|lives?|runs?|leads?|serves?|operates?|roams?|dwells?|owns?|guards?|works?|watches?|commands?|Rules?|manages?|sells?|frequents?|travels?|wanders?|controls?|tends?|inhabits?|haunts?)\b|\b(?:standing|measuring)\s+\d+'\s*\d+"/i;

const RE_KEY_QUEST = /\b(quest|quests|storyline|mission|event|festival|ritual|war|battle|siege)\b/i;
const RE_KEY_ITEM = /\b(transformative|consumable|item|potion|elixir|tonic|stew|soup|tea|sherry|wine|ale|cider|mead|cream|paste|salve|balm|oil|powder|pepper|herb|plant|leaf|bulb|root|fruit|berry|nectar|honey|egg|weapon|sword|blade|dagger|spear|axe|hammer|mace|bow|armor|armour|cloak|cape|necklace|pendant|bracelet|collar|relic|artifact|gear|ring|amulet|scroll|tome|lamp|lantern|accessory|jewelry)\b/i;
const RE_KEY_SPECIES = /\b(race|species|subrace|breed|lineage|beast-?kin|demihuman|monsters?|creatures?|spirits?|humanoids?|folk|kin)\b/i;
const RE_KEY_LOCATION = /\b(location|region|kingdom|empire|realm|territory|province|city|town|village|settlement|fort|wayfort|castle|palace|keep|tower|watchtower|temple|shrine|ruins?|dungeon|cave|cavern|den|rift|valley|forest|woods?|woodland|grove|meadow|pasture|farm|ranch|lake|river|mountain|foothills|street|district|quarter|market|tavern|inn|shop|island|harbor|port)\b/i;
const RE_KEY_FACTION = /\b(faction|guild|order|tribe|clan|cult|sect|mercenar\w+|company|army|legion|coalition|alliance|council|court|caravan|band|gang|crew|pantheon|church|clergy)\b/i;
const RE_KEY_MAGIC = /\b(goddess|god|deity|pantheon|magic|spell|curse|blessing|boon|skill|ability|perk|trait|class|alchemy|necromancy|summoning)\b/i;

/**
 * Fast deterministic 32-bit FNV-1a hex hash for fallback content hashing.
 * @param {string} input
 * @returns {string}
 */
function quickHash(input) {
    const str = String(input ?? '');
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
}

function isGenericPhrase(phrase) {
    if (!phrase) return true;
    const p = String(phrase).toLowerCase().trim();
    if (GENERIC_FACET_WORDS.has(p) || STOP_WORDS.has(p)) return true;
    const toks = tokenize(p);
    if (!toks.length) return true;
    return toks.every(t => GENERIC_FACET_WORDS.has(t) || STOP_WORDS.has(t));
}

/**
 * Strip markdown/HTML noise into clean single-line prose.
 * @param {string} text
 * @returns {string}
 */
function cleanMarkdownText(text) {
    if (!text) return '';
    return String(text)
        .replace(CODE_FENCE_RE, ' ')
        .replace(HTML_TAG_RE, ' ')
        .replace(MD_LINK_RE, '$1')
        .replace(MD_HEADING_LINE_RE, ' ')
        .replace(MD_BLOCKQUOTE_RE, ' ')
        .replace(MD_BULLET_RE, ' ')
        .replace(MD_DECOR_RE, '')
        .replace(MULTI_WS_RE, ' ')
        .trim();
}

/**
 * Normalize an array or comma-separated string of keywords.
 * @param {string[]|string|undefined} raw
 * @returns {string[]}
 */
function normalizeKeyList(raw) {
    if (Array.isArray(raw)) {
        return raw.map(k => String(k ?? '').trim()).filter(Boolean);
    }
    if (typeof raw === 'string' && raw.trim()) {
        return raw.split(',').map(k => k.trim()).filter(Boolean);
    }
    return [];
}

/**
 * Normalize either a `NormalizedLoreEntry` or a raw SillyTavern World Info entry.
 * @param {object} raw
 * @param {number} index
 * @returns {object}
 */
function normalizeEntry(raw, index = 0) {
    const entry = raw && typeof raw === 'object' ? raw : {};
    const keys = normalizeKeyList(entry.keys ?? entry.key);
    const secondaryKeys = normalizeKeyList(entry.secondaryKeys ?? entry.keysecondary);
    const bookName = String(entry.bookName || 'Lore').trim() || 'Lore';
    const uid = entry.uid !== undefined && entry.uid !== null ? entry.uid : index;
    const id = String(entry.id || `${bookName}::${uid}`);
    const title = String(entry.title || entry.comment || keys[0] || id).trim();
    const content = String(entry.content ?? '');
    const group = String(entry.group ?? '').trim();
    const constant = Boolean(entry.constant);
    const contentHash = String(entry.contentHash || quickHash(`${title}\n${keys.join(',')}\n${content}`));
    return {
        id,
        uid,
        bookName,
        title,
        keys,
        secondaryKeys,
        group,
        constant,
        content,
        contentHash,
    };
}

/**
 * Tokenize text into lowercase content-bearing tokens (stop-words removed).
 * @param {string} text
 * @param {Set<string>} [extraStop]
 * @returns {string[]}
 */
function tokenize(text, extraStop = null) {
    if (!text) return [];
    const parts = String(text).toLowerCase().split(TOKEN_SPLIT_RE);
    const out = [];
    for (let i = 0; i < parts.length; i++) {
        let t = parts[i];
        if (!t || t.length < 3) continue;
        if (t.endsWith("'s")) t = t.slice(0, -2);
        if (t.length < 3) continue;
        if (/^\d+$/.test(t)) continue;
        if (STOP_WORDS.has(t)) continue;
        if (extraStop && extraStop.has(t)) continue;
        out.push(t);
    }
    return out;
}

/**
 * Create a stable URL/ID-safe slug.
 * @param {string} text
 * @returns {string}
 */
function slugify(text) {
    return String(text || 'folder')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 42) || 'folder';
}

/**
 * Title-case a facet label nicely.
 * @param {string} text
 * @returns {string}
 */
function titleCase(text) {
    return String(text || '')
        .trim()
        .split(/\s+/)
        .map(w => w ? w[0].toUpperCase() + w.slice(1) : '')
        .join(' ');
}

/**
 * Truncate cleanly at a word boundary to fit within `maxChars`.
 * @param {string} text
 * @param {number} maxChars
 * @returns {string}
 */
function truncateAtWord(text, maxChars) {
    const clean = String(text || '').replace(MULTI_WS_RE, ' ').trim();
    if (clean.length <= maxChars) return clean;
    if (maxChars <= 1) return '…'.slice(0, Math.max(0, maxChars));
    const slice = clean.slice(0, maxChars - 1);
    const lastSpace = slice.lastIndexOf(' ');
    const cut = lastSpace >= Math.floor(maxChars * 0.55) ? slice.slice(0, lastSpace) : slice;
    return `${cut.replace(/[,;:\-–—]+$/, '').trim()}…`;
}

/**
 * Extract the salient first sentence or clause from cleaned content.
 * @param {string} cleanedContent
 * @param {string} title
 * @returns {string}
 */
function extractSalientLead(cleanedContent, title) {
    if (!cleanedContent) return title || '';
    const sample = cleanedContent.slice(0, 420);
    const sentences = sample.split(SENTENCE_SPLIT_RE).map(s => s.trim()).filter(Boolean);
    let chosen = sentences[0] || sample;
    // If the first sentence is just the title or a tiny label, append the next sentence.
    if (chosen.length < 28 && sentences.length > 1) {
        chosen = `${chosen} ${sentences[1]}`.trim();
    }
    // Strip minor meta clauses like ", added in version 0.2.14" or ", introduced in v1.2".
    chosen = chosen.replace(/,?\s*(?:added|introduced|updated)\s+in\s+(?:version|v\.?)\s*[\d.]+[a-z0-9-]*/gi, '');
    return chosen.replace(MULTI_WS_RE, ' ').trim();
}

/**
 * Pick distinctive entry keys not already present in `title` or `summaryText`.
 * @param {string[]} keys
 * @param {string} title
 * @param {string} summaryText
 * @param {number} limit
 * @returns {string[]}
 */
function pickDistinctiveKeys(keys, title, summaryText, limit = 3) {
    if (!keys.length) return [];
    const titleLower = String(title || '').toLowerCase();
    const summaryLower = String(summaryText || '').toLowerCase();
    const seen = new Set();
    const out = [];
    for (const rawKey of keys) {
        const key = String(rawKey || '').trim();
        if (!key || key.length < 2 || key.length > 36) continue;
        const kl = key.toLowerCase();
        if (seen.has(kl)) continue;
        if (titleLower && (titleLower === kl || titleLower.includes(kl))) continue;
        // Skip keys whose entire text already appears verbatim in the summary lead.
        if (summaryLower && summaryLower.includes(kl)) continue;
        seen.add(kl);
        out.push(key);
        if (out.length >= limit) break;
    }
    return out;
}

/**
 * Generate a dense deterministic 1-line summary card for a lore entry,
 * returning a cached AI summary when available for `entry.contentHash`.
 *
 * @param {object} entry Normalized or raw SillyTavern lore entry
 * @param {{ maxChars?: number, aiSummaryCache?: Record<string, string>|null }} [options]
 * @returns {string}
 */
export function summarizeEntryCard(entry, { maxChars = 140, aiSummaryCache = null } = {}) {
    const norm = normalizeEntry(entry);
    const cacheKey = norm.contentHash;
    if (aiSummaryCache && cacheKey) {
        const cached = aiSummaryCache instanceof Map
            ? aiSummaryCache.get(cacheKey)
            : (Object.prototype.hasOwnProperty.call(aiSummaryCache, cacheKey) ? aiSummaryCache[cacheKey] : undefined);
        if (typeof cached === 'string' && cached.trim()) {
            return cached.replace(MULTI_WS_RE, ' ').trim();
        }
    }

    const limit = Math.max(24, Number(maxChars) || 140);
    const cleaned = cleanMarkdownText(norm.content.slice(0, 600));
    let lead = extractSalientLead(cleaned, norm.title);

    // Ensure the entry's title is clearly represented if the lead doesn't open with it.
    if (norm.title && lead) {
        const titleLower = norm.title.toLowerCase();
        const baseTitleLower = titleLower.replace(/\s*\([^)]*\)\s*$/, '').trim();
        const leadLower = lead.toLowerCase();
        const covered = leadLower.startsWith(titleLower)
            || leadLower.includes(titleLower)
            || (baseTitleLower.length >= 3 && leadLower.startsWith(baseTitleLower));
        if (!covered) {
            lead = `${norm.title}: ${lead}`;
        } else if (baseTitleLower && titleLower !== baseTitleLower && leadLower.startsWith(baseTitleLower)) {
            // Preserve short disambiguator like "(Quest)" without repeating the full title.
            const suffixMatch = norm.title.match(/\s*(\([^)]{1,18}\))\s*$/);
            if (suffixMatch) {
                lead = `${suffixMatch[1]} ${lead}`;
            }
        }
    } else if (!lead) {
        lead = norm.title;
    }

    // Reserve room for up to 2–3 distinctive keys not already in title/lead.
    const extraKeys = pickDistinctiveKeys(norm.keys, norm.title, '', 3);
    const suffixCandidates = extraKeys.filter(k => !lead.toLowerCase().includes(k.toLowerCase())).slice(0, 2);

    if (!suffixCandidates.length) {
        return truncateAtWord(lead, limit);
    }

    const keyTag = ` [${suffixCandidates.join(', ')}]`;
    if (lead.length + keyTag.length <= limit) {
        return `${lead}${keyTag}`;
    }

    // Keep the key tag when it leaves enough room for a meaningful lead clause.
    if (keyTag.length <= Math.floor(limit * 0.42)) {
        const leadBudget = limit - keyTag.length;
        if (leadBudget >= 42) {
            return `${truncateAtWord(lead, leadBudget)}${keyTag}`;
        }
    }

    // Try a single distinctive key if two didn't fit.
    const singleTag = ` [${suffixCandidates[0]}]`;
    if (singleTag.length <= Math.floor(limit * 0.35) && limit - singleTag.length >= 42) {
        return `${truncateAtWord(lead, limit - singleTag.length)}${singleTag}`;
    }

    return truncateAtWord(lead, limit);
}

/**
 * Extract an explicit group label from `entry.group` or title prefix (`Region:`, `[Skill]`).
 * @param {object} norm
 * @returns {string}
 */
function extractExplicitGroup(norm) {
    if (norm.group) {
        // Normalize comma/slash-separated ST groups slightly by taking first group segment if huge
        const g = norm.group.trim();
        if (g.length <= 36) return g;
        return g.slice(0, 36).trim();
    }
    const colonMatch = norm.title.match(TITLE_COLON_PREFIX_RE);
    if (colonMatch) return colonMatch[1].trim();
    const bracketMatch = norm.title.match(TITLE_BRACKET_PREFIX_RE);
    if (bracketMatch) return bracketMatch[1].trim();
    return '';
}

/**
 * Classify an ungrouped entry into a coarse entity-type category using lead definitions + keys.
 * @param {object} norm
 * @param {string} cleanLead
 * @returns {string}
 */
function classifyEntityType(norm, cleanLead) {
    const title = norm.title;
    const keysText = norm.keys.join(' | ');
    const lead = cleanLead.slice(0, 240);
    const firstSentence = lead.split(SENTENCE_SPLIT_RE)[0] || lead;

    const scores = {
        characters: 0,
        locations: 0,
        items: 0,
        species: 0,
        factions: 0,
        quests: 0,
        magic: 0,
        world: 0.1,
    };

    // Title parenthetical hints like "Winter Wolf (Quest)" or "Ashelander (weapon)"
    if (/\(\s*(?:quest|mission|event|arc)\s*\)/i.test(title)) scores.quests += 8;
    if (/\(\s*(?:location|region|city|town|village|dungeon|area|site)\s*\)/i.test(title)) scores.locations += 8;
    if (/\(\s*(?:item|weapon|armor|armour|consumable|relic|gear|potion)\s*\)/i.test(title)) scores.items += 8;
    if (/\(\s*(?:npc|character)\s*\)/i.test(title)) scores.characters += 8;
    if (/\(\s*(?:race|species|creature|monster)\s*\)/i.test(title)) scores.species += 8;
    if (/\(\s*(?:faction|guild|group|tribe|clan|order)\s*\)/i.test(title)) scores.factions += 8;
    if (/\(\s*(?:spell|skill|ability|deity|god|goddess|magic)\s*\)/i.test(title)) scores.magic += 8;

    // Strong definitional first-sentence patterns
    if (RE_DEF_QUEST.test(firstSentence)) scores.quests += 6;
    if (RE_DEF_ITEM.test(firstSentence)) scores.items += 6;
    if (RE_DEF_SPECIES.test(firstSentence)) scores.species += 6;
    if (RE_DEF_LOCATION.test(firstSentence)) scores.locations += 5.5;
    if (RE_DEF_FACTION.test(firstSentence)) scores.factions += 5.5;
    if (RE_DEF_MAGIC.test(firstSentence)) scores.magic += 5.5;
    if (RE_DEF_CHARACTER.test(firstSentence)) scores.characters += 5;

    // Explicit plural subject cue ("Driders are...", "Centaurs are...") favors species/factions
    if (/^[A-Z][a-z]+s\s+are\s+/.test(firstSentence)) {
        scores.species += 2;
    }
    // Title honorifics strongly indicate characters
    if (/^(?:Queen|King|Prince|Princess|Lord|Lady|Sir|Dame|Duke|Duchess|Baron|Baroness|Count|Countess|Captain|Commander|General|Admiral|Master|Elder|Brother|Sister|Father|Mother|Professor|Dr\.?|Chief)\s+/i.test(title)) {
        scores.characters += 3.5;
    }
    // Multi-word location-style titles
    if (/\b(?:City|Town|Village|Hamlet|Castle|Keep|Fort|Wayfort|Citadel|Palace|Temple|Shrine|Ruins|Dungeon|Cave|Cavern|Grotto|Den|Rift|Valley|Forest|Woods|Woodland|Grove|Pasture|Meadow|Farm|Ranch|Lake|River|Sea|Mountain|Mountains|Foothills|Pass|Street|District|Quarter|Tavern|Inn|Shop|Market|Island|Isle|Watchtower|Tower|Spire|Hall|Academy|Manor|Estate)\b/i.test(title)) {
        scores.locations += 3;
    }
    // Multi-word faction-style titles
    if (/\b(?:Guild|Order|Tribe|Clan|Mercenaries|Company|Legion|Army|Council|Court|Brotherhood|Sisterhood|Cult|Sect|Syndicate|Cartel|Caravan|Empire|Syndicate|Corps|Force|Enclave|Guard|Watch)\b/i.test(title)) {
        if (/\b(?:Empire|Kingdom)\b/i.test(title)) scores.locations += 1.5;
        else scores.factions += 3;
    }
    // Multi-word item-style titles
    if (/\b(?:Potion|Elixir|Tonic|Stew|Soup|Broth|Tea|Coffee|Sherry|Wine|Ale|Beer|Cider|Mead|Cream|Paste|Salve|Balm|Oil|Powder|Pepper|Leaf|Leaves|Bulb|Root|Berry|Fruit|Mushroom|Seed|Nectar|Honey|Egg|Sword|Blade|Dagger|Knife|Axe|Hammer|Mace|Spear|Lance|Halberd|Bow|Staff|Wand|Shield|Armor|Armour|Cloak|Cape|Necklace|Pendant|Bracelet|Collar|Helm|Helmet|Ring|Amulet|Scroll|Tome|Grimoire|Charm|Relic|Artifact|Drink|Brew|Milk|Cheese|Cake|Bread|Candy|Cookie|Lantern|Lamp)\b/i.test(title)) {
        scores.items += 3;
    }

    // Secondary lexical signals from keys (weaker than definitional first sentence)
    if (RE_KEY_QUEST.test(keysText)) scores.quests += 2;
    if (RE_KEY_ITEM.test(keysText)) scores.items += 2.2;
    if (RE_KEY_SPECIES.test(keysText)) scores.species += 2;
    if (RE_KEY_LOCATION.test(keysText)) scores.locations += 1.4;
    if (RE_KEY_FACTION.test(keysText)) scores.factions += 1.8;
    if (RE_KEY_MAGIC.test(keysText)) scores.magic += 1.8;

    // Resolve individual vs species tie: if someone is explicitly "is a <role/species> who ..."
    if (/\b(?:is|was)\s+(?:a|an)\s+[\w'-]+(?:\s+[\w'-]+){0,3}\s+who\b/i.test(firstSentence)) {
        scores.characters += 2.5;
    }
    // Avoid classifying consumables as characters/locations just because their description names a place
    if (/\b(?:consumable|transformative\s+item|can\s+be\s+(?:consumed|drunk|eaten|ingested|refined|stacked|purchased))\b/i.test(lead)) {
        scores.items += 4;
    }
    // Avoid classifying deities as ordinary characters
    if (/\b(?:goddess|god|deity)\s+of\b/i.test(firstSentence)) {
        scores.magic += 4;
    }

    let bestCat = 'world';
    let bestScore = 1.2; // Require at least modest confidence to leave 'world'
    for (const [cat, val] of Object.entries(scores)) {
        if (cat === 'world') continue;
        if (val > bestScore) {
            bestScore = val;
            bestCat = cat;
        }
    }
    return bestCat;
}

/**
 * Precompute lightweight feature record for fast clustering and facet splitting.
 * @param {object} norm
 * @param {string} cleanLead
 * @returns {object}
 */
function buildEntryFeature(norm, cleanLead) {
    const titleLower = norm.title.toLowerCase();
    const keyPhrases = new Set();
    const keyTokens = new Set();
    for (const k of norm.keys) {
        const kl = k.toLowerCase().trim();
        if (!kl || kl === titleLower || kl.length < 3 || kl.length > 36) continue;
        // Skip very generic standalone key labels or phrases made solely of generic words
        if (isGenericPhrase(kl)) continue;
        keyPhrases.add(kl);
        for (const t of tokenize(kl)) keyTokens.add(t);
    }
    const titleTokens = new Set(tokenize(norm.title));
    const leadTokens = new Set(tokenize(cleanLead.slice(0, 460)));

    // Weighted term frequency bag for TF-IDF similarity / bisection
    const tf = new Map();
    const bump = (tok, w) => {
        if (!tok) return;
        tf.set(tok, (tf.get(tok) || 0) + w);
    };
    for (const t of titleTokens) bump(t, 2.5);
    for (const t of keyTokens) bump(t, 2.0);
    for (const t of leadTokens) bump(t, 1.0);

    return {
        id: norm.id,
        title: norm.title,
        titleLower,
        keyPhrases,
        keyTokens,
        titleTokens,
        leadTokens,
        tf,
    };
}

/**
 * Compute top distinctive keys/tokens for a folder of entries.
 * @param {object[]} features
 * @param {Map<string, number>} globalDf
 * @param {number} totalEntries
 * @param {number} limit
 * @returns {string[]}
 */
function computeTopKeys(features, globalDf, totalEntries, limit = 8) {
    const phraseCounts = new Map();
    const tokenCounts = new Map();
    for (const f of features) {
        for (const kp of f.keyPhrases) {
            phraseCounts.set(kp, (phraseCounts.get(kp) || 0) + 1);
        }
        const seenTok = new Set();
        for (const t of f.keyTokens) {
            if (seenTok.has(t)) continue;
            seenTok.add(t);
            tokenCounts.set(t, (tokenCounts.get(t) || 0) + 1);
        }
        for (const t of f.titleTokens) {
            if (seenTok.has(t) || GENERIC_FACET_WORDS.has(t)) continue;
            seenTok.add(t);
            tokenCounts.set(t, (tokenCounts.get(t) || 0) + 0.6);
        }
    }

    const candidates = new Map();
    const addScore = (term, rawCount, phraseBonus) => {
        if (rawCount < 1) return;
        const normKey = term.toLowerCase();
        const gdf = globalDf.get(normKey) || rawCount;
        const idf = Math.log((totalEntries + 1) / (gdf + 1)) + 1;
        const score = rawCount * idf * phraseBonus;
        if (!candidates.has(normKey) || candidates.get(normKey).score < score) {
            candidates.set(normKey, { term, score });
        }
    };

    for (const [kp, cnt] of phraseCounts.entries()) {
        if (cnt >= 2 || features.length <= 4) {
            addScore(kp, cnt, kp.includes(' ') ? 1.6 : 1.25);
        }
    }
    for (const [tok, cnt] of tokenCounts.entries()) {
        if (cnt >= 2 || features.length <= 4) {
            addScore(tok, cnt, 1.0);
        }
    }

    // Fallback: include distinctive single-entry keys if folder had no repeats
    if (candidates.size < 3) {
        for (const [kp, cnt] of phraseCounts.entries()) {
            addScore(kp, cnt, 1.15);
        }
    }

    const ranked = [...candidates.values()].sort((a, b) => b.score - a.score || a.term.localeCompare(b.term));
    const out = [];
    const covered = new Set();
    for (const item of ranked) {
        // Avoid emitting both "frost marches" and bare "frost" when already covered closely
        if (covered.has(item.term)) continue;
        out.push(item.term);
        covered.add(item.term);
        if (out.length >= limit) break;
    }
    return out;
}

/**
 * Compute cosine similarity between two sparse Map<string, number> vectors.
 * @param {Map<string, number>} a
 * @param {Map<string, number>} b
 * @param {number} normA
 * @param {number} normB
 * @returns {number}
 */
function cosineMap(a, b, normA, normB) {
    if (!normA || !normB) return 0;
    const [small, big] = a.size <= b.size ? [a, b] : [b, a];
    let dot = 0;
    for (const [k, v] of small.entries()) {
        const bv = big.get(k);
        if (bv) dot += v * bv;
    }
    return dot / (normA * normB);
}

/**
 * Build IDF-weighted sparse vector for an entry within a bucket.
 * @param {object} feature
 * @param {Map<string, number>} bucketDf
 * @param {number} bucketSize
 * @returns {{ vec: Map<string, number>, norm: number }}
 */
function toWeightedVector(feature, bucketDf, bucketSize) {
    const vec = new Map();
    let sumSq = 0;
    for (const [tok, raw] of feature.tf.entries()) {
        const df = bucketDf.get(tok) || 1;
        // Ignore hapax legomena only when bucket is large enough; ignore overly common terms
        if (df >= bucketSize * 0.7) continue;
        const idf = Math.log((bucketSize + 1) / (df + 0.5));
        const w = raw * idf;
        if (w <= 0) continue;
        vec.set(tok, w);
        sumSq += w * w;
    }
    return { vec, norm: Math.sqrt(sumSq) };
}

/**
 * Split a bucket using a strong shared facet (key phrase or distinctive token).
 * Returns `null` if no facet yields a balanced split.
 * @param {object} bucket
 * @param {Map<string, object>} featuresById
 * @param {number} minSplitSize
 * @returns {[object, object]|null}
 */
function tryFacetSplit(bucket, featuresById, minSplitSize) {
    const n = bucket.entryIds.length;
    const minSide = Math.max(minSplitSize, Math.floor(n * 0.1));
    const maxSide = Math.ceil(n * 0.65);

    // Map each candidate facet (phrase or token) -> matching entryIds set
    const facetSets = new Map();
    const facetIsPhrase = new Map();
    const addMatch = (facet, id, isPhrase) => {
        if (!facet || facet.length < 3 || facet.length > 26 || isGenericPhrase(facet)) return;
        let set = facetSets.get(facet);
        if (!set) {
            set = new Set();
            facetSets.set(facet, set);
            facetIsPhrase.set(facet, isPhrase);
        } else if (isPhrase) {
            facetIsPhrase.set(facet, true);
        }
        set.add(id);
    };

    for (const id of bucket.entryIds) {
        const f = featuresById.get(id);
        if (!f) continue;
        for (const kp of f.keyPhrases) addMatch(kp, id, true);
        for (const t of f.keyTokens) addMatch(t, id, false);
        for (const t of f.titleTokens) addMatch(t, id, false);
    }

    // Score facets: balance near target (~25-40% of bucket) + multi-word phrase quality
    const target = Math.max(minSide, Math.min(28, n * 0.35));
    let bestFacet = null;
    let bestScore = -1;
    let bestMatchSet = null;

    // Avoid reusing a facet token already in the bucket's label prefix
    const parentLabelLower = String(bucket.label || '').toLowerCase();
    const baseLabelLower = String(bucket.baseLabel || bucket.label || '').toLowerCase();

    for (const [facet, initialSet] of facetSets.entries()) {
        if (parentLabelLower.includes(facet) || baseLabelLower.includes(facet)) continue;
        // Skip tiny shards early before lead expansion
        if (initialSet.size < Math.max(2, Math.floor(minSide * 0.5)) || initialSet.size > maxSide) continue;

        // Also include entries whose lead text mentions the exact phrase/token
        let expanded = initialSet;
        const isPhrase = facetIsPhrase.get(facet);
        if (isPhrase && facet.includes(' ')) {
            expanded = new Set(initialSet);
            // Only expand multi-word phrases via lead substring check when fast
            for (const id of bucket.entryIds) {
                if (expanded.has(id)) continue;
                const f = featuresById.get(id);
                if (f && f.titleLower.includes(facet)) expanded.add(id);
            }
        }

        const sz = expanded.size;
        if (sz < minSide || sz > maxSide) continue;
        if (n - sz < minSide) continue;

        const balancePenalty = Math.abs(sz - target) / n;
        const phraseBoost = (isPhrase && facet.includes(' ')) ? 1.8 : (isPhrase ? 1.25 : 1.0);
        const score = phraseBoost * (1 - balancePenalty);
        if (score > bestScore || (score === bestScore && facet.localeCompare(bestFacet || '') < 0)) {
            bestScore = score;
            bestFacet = facet;
            bestMatchSet = expanded;
        }
    }

    if (!bestFacet || !bestMatchSet) return null;

    const matchedIds = [];
    const restIds = [];
    for (const id of bucket.entryIds) {
        if (bestMatchSet.has(id)) matchedIds.push(id);
        else restIds.push(id);
    }

    const baseLabel = bucket.baseLabel || bucket.label;
    const facetTitle = titleCase(bestFacet);
    return [
        {
            baseLabel,
            parentKey: bucket.parentKey,
            label: `${baseLabel}: ${facetTitle}`,
            description: `${baseLabel} connected to ${facetTitle}`,
            entryIds: matchedIds,
            isExplicit: bucket.isExplicit,
            splitDepth: (bucket.splitDepth || 0) + 1,
        },
        {
            baseLabel,
            parentKey: bucket.parentKey,
            label: baseLabel,
            description: bucket.description,
            entryIds: restIds,
            isExplicit: bucket.isExplicit,
            splitDepth: (bucket.splitDepth || 0) + 1,
        },
    ];
}

/**
 * Deterministic 2-seed TF-IDF cosine bisection fallback so oversized buckets
 * with sparse repeated keys still split into balanced, coherent folders.
 * @param {object} bucket
 * @param {Map<string, object>} featuresById
 * @param {Map<string, number>} globalDf
 * @param {number} totalEntries
 * @returns {[object, object]}
 */
function bisectBySimilarity(bucket, featuresById, globalDf, totalEntries) {
    const ids = [...bucket.entryIds].sort();
    const n = ids.length;
    if (n <= 2) {
        const mid = Math.ceil(n / 2);
        return [
            { ...bucket, entryIds: ids.slice(0, mid) },
            { ...bucket, entryIds: ids.slice(mid) },
        ];
    }

    const bucketDf = new Map();
    for (const id of ids) {
        const f = featuresById.get(id);
        if (!f) continue;
        for (const tok of f.tf.keys()) {
            bucketDf.set(tok, (bucketDf.get(tok) || 0) + 1);
        }
    }

    const vectors = ids.map(id => toWeightedVector(featuresById.get(id), bucketDf, n));

    // Seed A: entry with richest vector norm
    let seedA = 0;
    for (let i = 1; i < n; i++) {
        if (vectors[i].norm > vectors[seedA].norm) seedA = i;
    }

    // Seed B: entry least similar to Seed A (with non-zero norm preferred)
    let seedB = (seedA + 1) % n;
    let minSim = Infinity;
    for (let i = 0; i < n; i++) {
        if (i === seedA) continue;
        if (vectors[i].norm === 0) continue;
        const sim = cosineMap(vectors[seedA].vec, vectors[i].vec, vectors[seedA].norm, vectors[i].norm);
        if (sim < minSim) {
            minSim = sim;
            seedB = i;
        }
    }

    const assign = (centA, normA, centB, normB) => {
        const groupA = [];
        const groupB = [];
        for (let i = 0; i < n; i++) {
            const simA = cosineMap(vectors[i].vec, centA, vectors[i].norm, normA);
            const simB = cosineMap(vectors[i].vec, centB, vectors[i].norm, normB);
            if (simA > simB) groupA.push(i);
            else if (simB > simA) groupB.push(i);
            else if (groupA.length <= groupB.length) groupA.push(i);
            else groupB.push(i);
        }
        return [groupA, groupB];
    };

    const buildCentroid = (indices) => {
        const cent = new Map();
        for (const idx of indices) {
            for (const [tok, w] of vectors[idx].vec.entries()) {
                cent.set(tok, (cent.get(tok) || 0) + w);
            }
        }
        let sumSq = 0;
        for (const w of cent.values()) sumSq += w * w;
        return { cent, norm: Math.sqrt(sumSq) };
    };

    let [groupA, groupB] = assign(vectors[seedA].vec, vectors[seedA].norm, vectors[seedB].vec, vectors[seedB].norm);
    // Two lightweight Lloyd refinement passes
    for (let iter = 0; iter < 2; iter++) {
        if (!groupA.length || !groupB.length) break;
        const cA = buildCentroid(groupA);
        const cB = buildCentroid(groupB);
        [groupA, groupB] = assign(cA.cent, cA.norm, cB.cent, cB.norm);
    }

    // Balance fallback if cosine ties produced an extreme split (e.g. >80/20)
    const minKeep = Math.max(2, Math.floor(n * 0.25));
    if (groupA.length < minKeep || groupB.length < minKeep) {
        // Sort deterministically by title and halve cleanly
        const byTitle = [...ids].sort((a, b) => {
            const ta = featuresById.get(a)?.titleLower || a;
            const tb = featuresById.get(b)?.titleLower || b;
            return ta.localeCompare(tb);
        });
        const mid = Math.ceil(byTitle.length / 2);
        const baseLabel = bucket.baseLabel || bucket.label;
        const firstA = (featuresById.get(byTitle[0])?.title || 'A').charAt(0).toUpperCase();
        const lastA = (featuresById.get(byTitle[mid - 1])?.title || 'M').charAt(0).toUpperCase();
        const firstB = (featuresById.get(byTitle[mid])?.title || 'N').charAt(0).toUpperCase();
        const lastB = (featuresById.get(byTitle[byTitle.length - 1])?.title || 'Z').charAt(0).toUpperCase();
        return [
            {
                baseLabel,
                parentKey: bucket.parentKey,
                label: `${baseLabel} (${firstA}–${lastA})`,
                description: bucket.description,
                entryIds: byTitle.slice(0, mid),
                isExplicit: bucket.isExplicit,
                splitDepth: (bucket.splitDepth || 0) + 1,
            },
            {
                baseLabel,
                parentKey: bucket.parentKey,
                label: `${baseLabel} (${firstB}–${lastB})`,
                description: bucket.description,
                entryIds: byTitle.slice(mid),
                isExplicit: bucket.isExplicit,
                splitDepth: (bucket.splitDepth || 0) + 1,
            },
        ];
    }

    const idsA = groupA.map(i => ids[i]);
    const idsB = groupB.map(i => ids[i]);
    const featsA = idsA.map(id => featuresById.get(id)).filter(Boolean);
    const featsB = idsB.map(id => featuresById.get(id)).filter(Boolean);
    const topA = computeTopKeys(featsA, globalDf, totalEntries, 3);
    const topB = computeTopKeys(featsB, globalDf, totalEntries, 3);
    const baseLabel = bucket.baseLabel || bucket.label;
    const tagA = topA.find(t => !topB.includes(t) && !baseLabel.toLowerCase().includes(t)) || '';
    const tagB = topB.find(t => !topA.includes(t) && t !== tagA && !baseLabel.toLowerCase().includes(t)) || '';

    return [
        {
            baseLabel,
            parentKey: bucket.parentKey,
            label: tagA ? `${baseLabel}: ${titleCase(tagA)}` : `${baseLabel} (Part 1)`,
            description: bucket.description,
            entryIds: idsA,
            isExplicit: bucket.isExplicit,
            splitDepth: (bucket.splitDepth || 0) + 1,
        },
        {
            baseLabel,
            parentKey: bucket.parentKey,
            label: tagB ? `${baseLabel}: ${titleCase(tagB)}` : `${baseLabel} (Part 2)`,
            description: bucket.description,
            entryIds: idsB,
            isExplicit: bucket.isExplicit,
            splitDepth: (bucket.splitDepth || 0) + 1,
        },
    ];
}

/**
 * Compute aggregate TF centroid vector for a bucket (used when merging tiny folders).
 * @param {object} bucket
 * @param {Map<string, object>} featuresById
 * @returns {{ vec: Map<string, number>, norm: number }}
 */
function buildBucketCentroid(bucket, featuresById) {
    const vec = new Map();
    for (const id of bucket.entryIds) {
        const f = featuresById.get(id);
        if (!f) continue;
        for (const [tok, w] of f.tf.entries()) {
            vec.set(tok, (vec.get(tok) || 0) + w);
        }
    }
    let sumSq = 0;
    for (const w of vec.values()) sumSq += w * w;
    return { vec, norm: Math.sqrt(sumSq) };
}

/**
 * Build a deterministic, balanced coarse-to-fine lorebook taxonomy + cached 1-line entry cards.
 *
 * @param {object[]} entries Array of NormalizedLoreEntry (or raw ST entries)
 * @param {{ maxFolders?: number, minFolderSize?: number, aiSummaryCache?: Record<string, string> }} [options]
 * @returns {{
 *   folders: Array<{ id: string, label: string, description: string, topKeys: string[], entryIds: string[], count: number }>,
 *   entryCards: Record<string, string>,
 *   entryToFolder: Record<string, string>,
 *   buildMs: number
 * }}
 */
export function buildLoreTaxonomy(entries = [], { maxFolders = 20, minFolderSize = 5, aiSummaryCache = {} } = {}) {
    const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    const list = Array.isArray(entries) ? entries : [];
    const safeMaxFolders = Math.max(1, Number(maxFolders) || 20);
    const safeMinFolder = Math.max(1, Number(minFolderSize) || 5);

    const entryCards = {};
    const entryToFolder = {};

    if (!list.length) {
        const t1 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
        return { folders: [], entryCards, entryToFolder, buildMs: +(t1 - t0).toFixed(2) };
    }

    // 1. Normalize, deduplicate, build entry cards and lightweight features
    const seenIds = new Set();
    const normalized = [];
    const featuresById = new Map();
    const globalDf = new Map();

    for (let i = 0; i < list.length; i++) {
        const norm = normalizeEntry(list[i], i);
        if (seenIds.has(norm.id)) continue;
        seenIds.add(norm.id);
        normalized.push(norm);

        entryCards[norm.id] = summarizeEntryCard(norm, { maxChars: 140, aiSummaryCache });

        const cleanLead = cleanMarkdownText(norm.content.slice(0, 520));
        const feat = buildEntryFeature(norm, cleanLead);
        feat.cleanLead = cleanLead;
        feat.explicitGroup = extractExplicitGroup(norm);
        featuresById.set(norm.id, feat);

        const docTerms = new Set([...feat.keyPhrases, ...feat.keyTokens, ...feat.titleTokens]);
        for (const term of docTerms) {
            globalDf.set(term, (globalDf.get(term) || 0) + 1);
        }
    }

    const total = normalized.length;
    const explicitCount = normalized.reduce((acc, n) => acc + (featuresById.get(n.id)?.explicitGroup ? 1 : 0), 0);
    const explicitShare = explicitCount / total;
    const useExplicit = explicitCount >= 2 && (explicitShare >= 0.3 || (total <= 6 && explicitCount >= 2));

    // 2. Initial bucketing (explicit group/prefix first when significant, else entity-type heuristics)
    const bucketMap = new Map();
    const addToBucket = (key, label, baseLabel, description, entryId, isExplicit) => {
        let b = bucketMap.get(key);
        if (!b) {
            b = {
                parentKey: key,
                baseLabel,
                label,
                description,
                entryIds: [],
                isExplicit,
                splitDepth: 0,
            };
            bucketMap.set(key, b);
        }
        b.entryIds.push(entryId);
    };

    for (const norm of normalized) {
        const feat = featuresById.get(norm.id);
        if (useExplicit && feat.explicitGroup) {
            const gLabel = feat.explicitGroup;
            const gKey = `grp_${slugify(gLabel)}`;
            addToBucket(gKey, gLabel, gLabel, `Entries grouped under "${gLabel}"`, norm.id, true);
        } else {
            const catKey = classifyEntityType(norm, feat.cleanLead);
            const catMeta = ENTITY_CATEGORIES[catKey] || ENTITY_CATEGORIES.world;
            addToBucket(catKey, catMeta.label, catMeta.label, catMeta.desc, norm.id, false);
        }
    }

    let buckets = [...bucketMap.values()];

    // 3. Merge tiny non-explicit buckets first so they don't consume folder budget
    const mergeSmallestIntoBest = (targetIdx, allowDifferentExplicit = false) => {
        const victim = buckets[targetIdx];
        const vCent = buildBucketCentroid(victim, featuresById);
        let bestIdx = -1;
        let bestScore = -1;
        for (let i = 0; i < buckets.length; i++) {
            if (i === targetIdx) continue;
            const cand = buckets[i];
            if (!allowDifferentExplicit && victim.isExplicit && cand.isExplicit && victim.parentKey !== cand.parentKey) {
                continue;
            }
            const cCent = buildBucketCentroid(cand, featuresById);
            let sim = cosineMap(vCent.vec, cCent.vec, vCent.norm, cCent.norm);
            if (cand.parentKey === victim.parentKey) sim += 0.35;
            if (!victim.isExplicit && !cand.isExplicit) sim += 0.05;
            // Slightly prefer merging into smaller compatible bucket to keep balance
            sim -= cand.entryIds.length * 0.002;
            if (sim > bestScore) {
                bestScore = sim;
                bestIdx = i;
            }
        }
        if (bestIdx < 0) return false;
        buckets[bestIdx].entryIds.push(...victim.entryIds);
        buckets.splice(targetIdx, 1);
        return true;
    };

    if (!useExplicit && total >= safeMinFolder * 2) {
        let changed = true;
        while (changed && buckets.length > 1) {
            changed = false;
            const tinyIdx = buckets.findIndex(b => b.entryIds.length < safeMinFolder);
            if (tinyIdx !== -1) {
                changed = mergeSmallestIntoBest(tinyIdx, true);
            }
        }
    }

    // 4. Split oversized buckets (>35 entries, or scaled if corpus > 35 * maxFolders)
    const splitThreshold = Math.max(35, Math.ceil((total / safeMaxFolders) * 1.45));
    // Guard against infinite loops on degenerate identical entries
    let splitGuard = safeMaxFolders * 3;
    while (buckets.length < safeMaxFolders && splitGuard-- > 0) {
        let largestIdx = -1;
        let largestSize = splitThreshold;
        for (let i = 0; i < buckets.length; i++) {
            if (buckets[i].entryIds.length > largestSize) {
                largestSize = buckets[i].entryIds.length;
                largestIdx = i;
            }
        }
        if (largestIdx === -1) break;

        const target = buckets[largestIdx];
        const minSplitSide = Math.max(safeMinFolder, Math.min(10, Math.floor(target.entryIds.length * 0.15)));
        const splitPair = tryFacetSplit(target, featuresById, minSplitSide)
            || bisectBySimilarity(target, featuresById, globalDf, total);

        if (!splitPair || !splitPair[0].entryIds.length || !splitPair[1].entryIds.length) {
            break;
        }
        buckets.splice(largestIdx, 1, splitPair[0], splitPair[1]);
    }

    // 5. Enforce `maxFolders` cap by merging smallest/most-similar buckets
    while (buckets.length > safeMaxFolders) {
        let smallestIdx = 0;
        for (let i = 1; i < buckets.length; i++) {
            if (buckets[i].entryIds.length < buckets[smallestIdx].entryIds.length) {
                smallestIdx = i;
            }
        }
        if (!mergeSmallestIntoBest(smallestIdx, true)) break;
    }

    // 6. Finalize stable IDs, topKeys, descriptions, and entryToFolder map
    const usedFolderIds = new Set();
    const folders = buckets
        .filter(b => b.entryIds.length > 0)
        .map((b) => {
            const sortedIds = [...b.entryIds].sort((a, z) => a.localeCompare(z));
            const feats = sortedIds.map(id => featuresById.get(id)).filter(Boolean);
            const topKeys = computeTopKeys(feats, globalDf, total, 12);
            let baseId = slugify(b.label || b.parentKey);
            let folderId = baseId;
            let suffix = 2;
            while (usedFolderIds.has(folderId)) {
                folderId = `${baseId}_${suffix++}`;
            }
            usedFolderIds.add(folderId);

            const keyPreview = topKeys.slice(0, 5).join(', ');
            const descBase = b.description || `${b.label} entries`;
            const description = keyPreview
                ? `${descBase} (${sortedIds.length} entries; topics: ${keyPreview})`
                : `${descBase} (${sortedIds.length} entries)`;

            // Build non-enumerable compact phrase/token index for zero-API local routing
            // without bloating JSON serialization or altering folder shape.
            const searchPhrases = new Set();
            const searchTokens = new Set();
            for (const f of feats) {
                if (f.titleLower && f.titleLower.length >= 3) searchPhrases.add(f.titleLower);
                for (const kp of f.keyPhrases) searchPhrases.add(kp);
                for (const t of f.titleTokens) searchTokens.add(t);
                for (const t of f.keyTokens) searchTokens.add(t);
            }

            for (const eid of sortedIds) {
                entryToFolder[eid] = folderId;
            }

            const folderObj = {
                id: folderId,
                label: b.label,
                description,
                topKeys,
                entryIds: sortedIds,
                count: sortedIds.length,
            };
            Object.defineProperty(folderObj, '_searchIndex', {
                value: { phrases: searchPhrases, tokens: searchTokens },
                enumerable: false,
                configurable: true,
            });
            return folderObj;
        })
        .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));

    const t1 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    return {
        folders,
        entryCards,
        entryToFolder,
        buildMs: +(t1 - t0).toFixed(2),
    };
}

/**
 * Build chat messages asking a worker LLM for concise cached 1-line summaries.
 * @param {object[]} entriesBatch
 * @returns {Array<{ role: string, content: string }>}
 */
export function buildTaxonomySummaryMessages(entriesBatch = []) {
    const batch = Array.isArray(entriesBatch) ? entriesBatch : [];
    const lines = batch.map((raw, idx) => {
        const e = normalizeEntry(raw, idx);
        const body = cleanMarkdownText(e.content).slice(0, 600);
        const keys = e.keys.slice(0, 8).join(', ') || 'none';
        return `- id: ${JSON.stringify(e.id)}\n  title: ${JSON.stringify(e.title)}\n  keys: ${JSON.stringify(keys)}\n  content: ${JSON.stringify(body)}`;
    });

    return [
        {
            role: 'system',
            content: 'You are a concise RPG lorebook indexer. Output ONLY valid JSON of the form {"summaries":{"<id>":"<1-line summary>"}}. Each summary must be a single factual line under 140 characters capturing who/what the entry is, its role/location/type, and key hooks. No markdown fences, no commentary.',
        },
        {
            role: 'user',
            content: `Summarize each lorebook entry into a dense 1-line index card using its exact "id":\n\n${lines.join('\n')}`,
        },
    ];
}

/**
 * Safely parse a worker LLM taxonomy summary response into `{ [entryId]: summary }`.
 * Handles reasoning blocks, code fences, trailing commas, and surrounding prose.
 *
 * @param {string|object} rawText
 * @returns {Record<string, string>}
 */
export function parseTaxonomySummaryResponse(rawText) {
    const { value } = extractJsonObject(rawText, {
        accept: (obj) => obj && typeof obj === 'object' && obj.summaries && typeof obj.summaries === 'object' && !Array.isArray(obj.summaries),
    });
    if (!value || typeof value !== 'object') return {};

    const source = (value.summaries && typeof value.summaries === 'object' && !Array.isArray(value.summaries))
        ? value.summaries
        : value;

    const out = {};
    for (const [id, val] of Object.entries(source)) {
        if (!id || typeof val !== 'string') continue;
        const cleaned = val.replace(MULTI_WS_RE, ' ').trim();
        if (!cleaned) continue;
        out[id] = cleaned.length > 200 ? truncateAtWord(cleaned, 200) : cleaned;
    }
    return out;
}

/**
 * Stage 1 Coarse Folder Router: build Decisions API `noul` questions for each folder.
 *
 * @param {Array<{ id: string, label: string, description?: string, topKeys?: string[], count?: number }>} folders
 * @param {{ instructions?: string }} [options]
 * @returns {{ questions: Record<string, { type: 'noul', instructions: string }>, folderMap: Record<string, string> }}
 */
export function buildFolderRoutingQuestions(folders = [], { instructions } = {}) {
    const list = Array.isArray(folders) ? folders : [];
    const baseInstructions = String(
        instructions || 'Is this lorebook folder likely to contain background entries relevant to the current scene, location, active cast, or player action?'
    ).trim();

    const questions = {};
    const folderMap = {};

    list.forEach((folder, i) => {
        if (!folder?.id) return;
        const qKey = `lore_folder__${i}`;
        folderMap[qKey] = folder.id;
        const keysHint = Array.isArray(folder.topKeys) && folder.topKeys.length
            ? ` (Keywords: ${folder.topKeys.slice(0, 8).join(', ')})`
            : '';
        const countHint = Number.isFinite(folder.count) ? ` [${folder.count} entries]` : '';
        const desc = folder.description ? `\n${String(folder.description).slice(0, 220)}` : '';
        questions[qKey] = {
            type: 'noul',
            instructions: `${baseInstructions}\nFolder: "${folder.label || folder.id}"${countHint}${keysHint}${desc}`,
        };
    });

    return { questions, folderMap };
}

/**
 * Normalize a Decisions API `noul` answer into a numeric probability in [0, 1] or null.
 * @param {*} ans
 * @returns {number|null}
 */
function readNoulScore(ans) {
    if (typeof ans === 'number' && Number.isFinite(ans)) return ans;
    if (typeof ans === 'boolean') return ans ? 1 : 0;
    if (ans && typeof ans === 'object') {
        for (const field of ['noul', 'score', 'probability', 'value']) {
            if (typeof ans[field] === 'number' && Number.isFinite(ans[field])) return ans[field];
        }
    }
    return null;
}

/**
 * Apply Stage 1 Decisions API folder routing answers and return top opened folder IDs.
 *
 * @param {Record<string, any>} answers
 * @param {Record<string, string>} folderMap
 * @param {{ threshold?: number, maxFoldersOpen?: number }} [options]
 * @returns {string[]}
 */
export function applyFolderRoutingAnswers(answers = {}, folderMap = {}, { threshold = 0.5, maxFoldersOpen = 3 } = {}) {
    if (!answers || !folderMap) return [];
    const safeThresh = Number.isFinite(threshold) ? threshold : 0.5;
    const cap = Math.max(1, Number(maxFoldersOpen) || 3);

    const hits = [];
    for (const [qKey, folderId] of Object.entries(folderMap)) {
        if (!folderId) continue;
        const score = readNoulScore(answers[qKey]);
        if (score !== null && score >= safeThresh) {
            hits.push({ id: folderId, score });
        }
    }

    hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return hits.slice(0, cap).map(h => h.id);
}

/**
 * Fast zero-API local Stage 1 folder router using token/key overlap + IDF across folders.
 *
 * @param {Array<{ id: string, label: string, description?: string, topKeys?: string[], count?: number }>} folders
 * @param {string[]|string} queryTerms
 * @param {{ maxFoldersOpen?: number }} [options]
 * @returns {string[]}
 */
export function scoreFoldersLocally(folders = [], queryTerms = [], { maxFoldersOpen = 3 } = {}) {
    const list = Array.isArray(folders) ? folders.filter(f => f?.id) : [];
    if (!list.length) return [];

    const rawTerms = Array.isArray(queryTerms)
        ? queryTerms
        : (typeof queryTerms === 'string' ? [queryTerms] : []);
    if (!rawTerms.length) return [];

    const cap = Math.max(1, Number(maxFoldersOpen) || 3);
    const queryLower = rawTerms.map(t => String(t ?? '').toLowerCase().trim()).filter(Boolean);
    const queryJoined = queryLower.join(' ');
    const qTokens = new Set();
    for (const term of queryLower) {
        for (const t of tokenize(term)) qTokens.add(t);
        // Also allow short 2-char alphanumeric acronyms if explicitly passed
        if (/^[a-z0-9]{2}$/.test(term)) qTokens.add(term);
    }

    // Build per-folder token bags & document frequency across folders for IDF
    const folderMeta = list.map((folder) => {
        const labelLower = String(folder.label || '').toLowerCase();
        const labelTokens = new Set(tokenize(labelLower));
        const keyPhrases = new Set();
        const keyTokens = new Set();
        for (const k of (Array.isArray(folder.topKeys) ? folder.topKeys : [])) {
            const kl = String(k || '').toLowerCase().trim();
            if (!kl) continue;
            keyPhrases.add(kl);
            for (const t of tokenize(kl)) keyTokens.add(t);
        }
        const descTokens = new Set(tokenize(folder.description || ''));
        const idx = folder._searchIndex || null;
        const memberPhrases = idx ? idx.phrases : null;
        const memberTokens = idx ? idx.tokens : null;
        const allTokens = new Set([...labelTokens, ...keyTokens, ...descTokens]);
        if (memberTokens) {
            for (const t of memberTokens) allTokens.add(t);
        }
        return { folder, labelLower, labelTokens, keyPhrases, keyTokens, descTokens, memberPhrases, memberTokens, allTokens };
    });

    const n = folderMeta.length;
    const df = new Map();
    const phraseDf = new Map();
    for (const fm of folderMeta) {
        for (const t of fm.allTokens) {
            df.set(t, (df.get(t) || 0) + 1);
        }
        if (fm.memberPhrases) {
            for (const p of fm.memberPhrases) {
                phraseDf.set(p, (phraseDf.get(p) || 0) + 1);
            }
        }
    }

    const idf = (tok) => Math.log((n + 1) / ((df.get(tok) || 0) + 1)) + 1;
    const pidf = (phrase) => Math.log((n + 1) / ((phraseDf.get(phrase) || 0) + 1)) + 1;

    const scored = [];
    for (const fm of folderMeta) {
        let score = 0;
        const matchedPhrases = new Set();

        // Exact multi-word or single-word top-key phrase hits
        for (const phrase of fm.keyPhrases) {
            if (phrase.includes(' ')) {
                if (queryJoined.includes(phrase)) {
                    score += 4.2;
                    matchedPhrases.add(phrase);
                }
            } else if (qTokens.has(phrase)) {
                score += 2.2 * idf(phrase);
                matchedPhrases.add(phrase);
            } else if (queryLower.some(q => q === phrase)) {
                score += 2.6 * idf(phrase);
                matchedPhrases.add(phrase);
            }
        }

        // Exact member-entry title/key phrase hits (when in-memory _searchIndex is available)
        if (fm.memberPhrases) {
            for (const qt of queryLower) {
                if (qt.length < 3 || matchedPhrases.has(qt)) continue;
                if (fm.memberPhrases.has(qt)) {
                    score += (qt.includes(' ') ? 2.6 : 1.9) * pidf(qt);
                    matchedPhrases.add(qt);
                } else {
                    // Check plural/singular simple match (e.g. "dryad" vs "dryads")
                    const plural = `${qt}s`;
                    if (fm.memberPhrases.has(plural)) {
                        score += 1.9 * pidf(plural);
                        matchedPhrases.add(qt);
                    }
                }
            }
        }

        // Direct label phrase match
        for (const qt of queryLower) {
            if (qt.length >= 3 && fm.labelLower.includes(qt)) {
                score += 2.5;
            }
        }

        // Token-level IDF-weighted overlap across label / topKeys / description / member tokens
        for (const tok of qTokens) {
            const w = idf(tok);
            if (fm.labelTokens.has(tok)) score += 1.8 * w;
            else if (fm.keyTokens.has(tok)) score += 1.3 * w;
            else if (fm.memberTokens && (fm.memberTokens.has(tok) || fm.memberTokens.has(`${tok}s`))) score += 1.05 * w;
            else if (fm.descTokens.has(tok)) score += 0.55 * w;
        }

        if (score > 0) {
            // Mild length normalization so folders with huge member vocabularies don't dwarf smaller ones
            const normBase = fm.labelTokens.size + fm.keyTokens.size + fm.descTokens.size;
            const normFactor = 1 + Math.log1p(normBase) * 0.08;
            scored.push({ id: fm.folder.id, score: score / normFactor });
        }
    }

    scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return scored.slice(0, cap).map(s => s.id);
}

/**
 * Helper to look up a key from either a Map or plain Object safely.
 * @param {Map|object|null|undefined} container
 * @param {string} key
 * @returns {*}
 */
function lookup(container, key) {
    if (!container || key === undefined || key === null) return undefined;
    if (container instanceof Map) return container.get(key);
    return Object.prototype.hasOwnProperty.call(container, key) ? container[key] : undefined;
}

/**
 * Stage 2 Fine Candidate Collector: gathers unique candidate entries from opened folders
 * (round-robin across folders for balanced coverage) with compact `entryCard` attached.
 *
 * @param {object} taxonomy Output of `buildLoreTaxonomy`
 * @param {Map<string, object>|Record<string, object>} entriesById
 * @param {string[]} [openFolderIds]
 * @param {{ pinnedIds?: string[], nativeActiveIds?: string[], maxCandidates?: number }} [options]
 * @returns {Array<object>}
 */
export function collectFolderCandidates(
    taxonomy,
    entriesById,
    openFolderIds = [],
    { pinnedIds = [], nativeActiveIds = [], maxCandidates = 48 } = {},
) {
    if (!taxonomy || !entriesById) return [];
    const cap = Math.max(0, Number(maxCandidates) || 0);
    if (cap === 0) return [];

    const foldersById = new Map();
    for (const f of (Array.isArray(taxonomy.folders) ? taxonomy.folders : [])) {
        if (f?.id) foldersById.set(f.id, f);
    }

    const nativeSet = new Set(Array.isArray(nativeActiveIds) ? nativeActiveIds : []);
    const selectedIds = new Set();
    const out = [];

    const pushCandidate = (id, folderId = null) => {
        if (!id || selectedIds.has(id) || out.length >= cap) return false;
        const entry = lookup(entriesById, id);
        if (!entry) return false;
        selectedIds.add(id);
        const card = lookup(taxonomy.entryCards, id) || summarizeEntryCard(entry);
        const resolvedFolder = folderId || lookup(taxonomy.entryToFolder, id) || null;
        out.push({
            ...entry,
            id: entry.id || id,
            entryCard: card,
            folderId: resolvedFolder,
        });
        return true;
    };

    // 1. Pinned entries always enter first (even if native-active)
    for (const pid of (Array.isArray(pinnedIds) ? pinnedIds : [])) {
        if (out.length >= cap) break;
        pushCandidate(pid);
    }

    // 2. Round-robin across opened folders so the first folder cannot starve later ones
    const queues = [];
    for (const fid of (Array.isArray(openFolderIds) ? openFolderIds : [])) {
        const folder = foldersById.get(fid);
        if (!folder || !Array.isArray(folder.entryIds) || !folder.entryIds.length) continue;
        queues.push({ folderId: fid, ids: folder.entryIds, cursor: 0 });
    }

    let madeProgress = true;
    while (madeProgress && out.length < cap) {
        madeProgress = false;
        for (const q of queues) {
            while (q.cursor < q.ids.length) {
                const eid = q.ids[q.cursor++];
                if (selectedIds.has(eid) || nativeSet.has(eid)) continue;
                if (pushCandidate(eid, q.folderId)) {
                    madeProgress = true;
                    break;
                }
            }
            if (out.length >= cap) break;
        }
    }

    return out;
}
