/**
 * Which attribute a skill uses.
 * A skill's own `statId` wins ('none' = deliberately no attribute), then the ruleset's `skillStats`
 * map, then a guess from the skill's name. Resolved when read, so existing sheets need no migration.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

export const NO_SKILL_STAT = 'none';

/** Skill name pattern → attribute ids or labels to look for, best first. */
const NAME_HINTS = [
    [/persua|decei|decept|intimid|perform|charm|seduc|negotiat|diplomac|leadership|streetwise|haggl|bluff|etiquette/i, ['CHA', 'CHARISMA', 'PRES', 'PRESENCE', 'COOL']],
    [/stealth|sneak|acrobat|sleight|lockpick|pickpocket|thiev|firearm|archer|marksman|dodge|pilot|driv/i, ['DEX', 'DEXTERITY', 'AGI', 'AGILITY', 'REF', 'REFLEX']],
    [/athletic|climb|swim|jump|lift|brawl|grappl/i, ['STR', 'STRENGTH', 'MIGHT', 'BODY']],
    [/percept|insight|surviv|animal|medicine|track|scout|empath|meditat/i, ['WIS', 'WISDOM', 'PER', 'PERCEPTION', 'MIND', 'INT', 'INTELLECT', 'INTELLIGENCE']],
    [/hack|engineer|electronic|mechanic|repair/i, ['TECH', 'INT', 'INTELLECT', 'INTELLIGENCE', 'MIND']],
    [/arcan|histor|investigat|religio|nature|lore|knowledge|tactic|craft|alchem|occult|science|research/i, ['INT', 'INTELLIGENCE', 'INTELLECT', 'MIND', 'COMP', 'COMPREHENSION', 'WIS', 'WISDOM']],
    [/enduranc|toughness|concentrat/i, ['CON', 'CONSTITUTION', 'VIT', 'VITALITY', 'BODY', 'MIGHT', 'STR']],
];

function attributeIds(schema) {
    return (schema?.attributes || []).map(a => (typeof a === 'string' ? { id: a, label: a } : { id: String(a.id), label: String(a.label || a.id) }));
}

/** The attribute id a skill gets when nobody picked one; '' when nothing fits. */
export function defaultSkillStat(name, schema) {
    const key = String(name || '').trim().toLowerCase();
    const attrs = attributeIds(schema);
    if (!key || !attrs.length) return '';
    const mapped = Object.entries(schema?.skillStats || {}).find(([k]) => k.toLowerCase() === key)?.[1];
    if (mapped && attrs.some(a => a.id === mapped)) return mapped;
    for (const [re, wanted] of NAME_HINTS) {
        if (!re.test(key)) continue;
        for (const w of wanted) {
            const hit = attrs.find(a => a.id.toUpperCase() === w || a.label.toUpperCase() === w);
            if (hit) return hit.id;
        }
    }
    return '';
}

/** The attribute id a sheet skill uses right now; '' when it uses none. */
export function skillStatId(skill, schema) {
    const own = typeof skill === 'object' && skill ? String(skill.statId || '') : '';
    if (own === NO_SKILL_STAT) return '';
    if (own && attributeIds(schema).some(a => a.id === own)) return own;
    return defaultSkillStat(typeof skill === 'string' ? skill : skill?.name, schema);
}

/** Copies the player's attribute picks onto an incoming skill list that doesn't state them. */
export function keepSkillStats(previous, incoming) {
    if (!Array.isArray(incoming)) return incoming;
    const nameOf = (s) => String(typeof s === 'string' ? s : s?.name || '').toLowerCase();
    const picked = new Map((previous || []).filter(s => s?.statId).map(s => [nameOf(s), s.statId]));
    return incoming.map(s => {
        const stat = picked.get(nameOf(s));
        if (!stat || s?.statId) return s;
        return typeof s === 'string' ? { name: s, bonus: 0, statId: stat } : { ...s, statId: stat };
    });
}
