/**
 * Ability / trait entries for AI-generated character sheets — pure core, zero DOM / host deps.
 *
 * The sheet's `abilities` list holds named, usable abilities ("Fox-Fire Ward", "Second Wind"),
 * each with a description and, when it matters, mechanics. Models often fill it with loose
 * character descriptions instead ("reads a room's mood", "knowledge of spirits and folklore").
 * These helpers give the prompt a clear shape and sort what comes back: real abilities stay,
 * description-like entries are routed to the narrative Abilities card section (or traits).
 */

export const ABILITY_CATEGORIES = ['Active', 'Passive', 'Utility', 'Noncombat'];

/** JSON shape for the abilities array in creator / adapter prompts. */
export const ABILITY_JSON_SHAPE = '"abilities": [{ "name": "Evocative Ability Name", "category": "Active|Passive|Utility", "description": "what it does in the fiction, one sentence", "effect": "mechanics if it needs them: action cost, dice, range, DC, duration", "maxUses": 1 }]';

/** JSON shape for the traits array in creator / adapter prompts. */
export const TRAIT_JSON_SHAPE = '"traits": [{ "name": "Short Trait Name", "description": "one sentence", "effect": "small mechanical bonus, if any" }]';

/** Prompt rule that keeps abilities and traits apart from narrative talents. */
export const ABILITY_RULES = [
    'abilities = 2-4 NAMED abilities the character can actually use, like a game ability card: a short Title Case name (2-5 words, e.g. "Fox-Fire Ward", "Silver Tongue Sermon"), a category, a one-sentence description, and an effect with concrete mechanics (action cost, dice, range, save DC, duration or uses) when it does something in play.',
    'Never put descriptions, knowledge, personality or general talents in abilities (wrong: "reads a room\'s mood", "knowledge of spirits and folklore"). Turn a talent into a named ability only if it does something; otherwise leave it for traits or the card sections.',
    'traits = 1-3 short named traits (e.g. "Light-Footed"), each with a description and a small effect if any.',
].join(' ');

function str(v) {
    return typeof v === 'string' ? v.trim() : (typeof v === 'number' ? String(v) : '');
}

function posInt(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

/**
 * True when an ability "name" reads like a description of the character rather than a name:
 * starts lowercase, runs long, or is a clause ("..., good at ...", ends in a period).
 */
export function looksLikeDescription(name) {
    const s = str(name);
    if (!s) return false;
    const words = s.split(/\s+/).filter(Boolean);
    if (/^[a-z]/.test(s)) return true;
    if (words.length > 6) return true;
    if (/[.!?]$/.test(s) && words.length > 2) return true;
    if (/,/.test(s) && words.length > 4) return true;
    return false;
}

/** Normalizes a string or object into a rich ability entry, or null when it has no name. */
export function normalizeAbilityEntry(raw, fallbackCategory = 'Active') {
    if (typeof raw === 'string') {
        const s = raw.trim();
        if (!s) return null;
        // "Name: what it does" / "Name — what it does"
        const m = s.match(/^([^:—–]{2,48}?)\s*(?::|—|–| - )\s*(.+)$/);
        if (m && !looksLikeDescription(m[1])) return { name: m[1].trim(), category: fallbackCategory, description: m[2].trim(), effect: '' };
        return { name: s, category: fallbackCategory, description: '', effect: '' };
    }
    if (!raw || typeof raw !== 'object') return null;
    const name = str(raw.name || raw.title);
    if (!name) return null;
    const catRaw = str(raw.category || raw.type);
    const category = ABILITY_CATEGORIES.find(c => c.toLowerCase() === catRaw.toLowerCase()) || fallbackCategory;
    const out = {
        name,
        category,
        description: str(raw.description || raw.brief),
        effect: str(raw.effect || raw.mechanics),
    };
    const maxUses = posInt(raw.maxUses);
    if (maxUses) {
        out.maxUses = maxUses;
        out.uses = Math.min(posInt(raw.uses) ?? maxUses, maxUses);
    }
    if (str(raw.id)) out.id = str(raw.id);
    return out;
}

/** Normalizes a string or object into a rich trait entry, or null when it has no name. */
export function normalizeTraitEntry(raw) {
    const a = normalizeAbilityEntry(raw, 'Trait');
    if (!a) return null;
    return { name: a.name, category: 'Trait', description: a.description, effect: a.effect };
}

/**
 * Sorts an AI abilities list into real named abilities and description-like strings.
 * An entry whose name reads like a description is "misfiled" unless it also carries a
 * description or effect (then the model meant it as an ability, so it is kept).
 * @returns {{ abilities: object[], misfiled: string[] }}
 */
export function sortAbilityList(list) {
    const abilities = [];
    const misfiled = [];
    const seen = new Set();
    for (const raw of Array.isArray(list) ? list : []) {
        const a = normalizeAbilityEntry(raw);
        if (!a) continue;
        if (looksLikeDescription(a.name) && !a.description && !a.effect) {
            misfiled.push(a.name);
            continue;
        }
        const k = a.name.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        abilities.push(a);
    }
    return { abilities, misfiled };
}

/**
 * Reads abilities and traits from an AI reply.
 * Description-like ability entries go to the `talents` card section when the spec has it
 * (it is the narrative "Abilities" section), otherwise to traits.
 * @returns {{ abilities: object[]|null, traits: object[]|null, talents: string[] }}
 *   abilities / traits are null when the reply had nothing usable (keep the previous value).
 */
export function readAbilitiesFromReply(u, { talentsSection = false } = {}) {
    const { abilities, misfiled } = sortAbilityList(u?.abilities);
    let traits = (Array.isArray(u?.traits) ? u.traits : []).map(normalizeTraitEntry).filter(Boolean);
    let talents = [];
    if (misfiled.length) {
        if (talentsSection) talents = misfiled;
        else traits = [...traits, ...misfiled.map(t => ({ name: t, category: 'Trait', description: '', effect: '' }))];
    }
    return {
        abilities: abilities.length ? abilities : null,
        traits: traits.length ? traits : null,
        talents,
    };
}
