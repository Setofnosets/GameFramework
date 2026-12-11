/**
 * "Current story" context for Fit-into-Story adapters (card import, Library NPC/Party, Creator).
 * Pure formatting — the host gathers the pieces. Zero DOM / SillyTavern dependencies.
 */

/** Rules shared by every Fit-into-Story prompt. */
export const STORY_FIT_RULES = [
    'FIT INTO STORY RULES:',
    '- The CURRENT STORY below is the only setting that exists. Read it first and work out its genre, era, places, organizations and tone.',
    '- Every place, nation, city, organization, employer, post, title, job, technology, magic or event from the source that does not exist in the current story MUST be replaced with a fitting equivalent from the current story, or removed. Never keep the source\'s posts or locations (e.g. "serving as a diplomat at X") unless X really exists in the current story.',
    '- Rewrite role, whereToFind, background, agenda, notes, innerCircle and secrets so they make sense in the current story, and return all of them.',
    '- Keep who they are: name, personality, temperament, appearance, voice, skills and the emotional core of their history, translated into the new setting.',
    '- Do not connect them to the player or known NPCs unless the story supports it; a plausible reason to cross paths soon is enough.',
].join('\n');

function clip(s, n) {
    const t = String(s ?? '').replace(/\s+\n/g, '\n').trim();
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/**
 * @param {object} p
 *   storyConfig: writingCraft.storyConfig (genre, era, culture, tone, ...)
 *   mainCard: { name, description, scenario } of the chat's own character card
 *   world: world tracker state (time, location, threads)
 *   recent: [{ name, text }] latest messages, oldest first
 *   factions: [{ name, description }], knownNpcs: [{ name, role, whereToFind }]
 *   exclude: name to leave out of knownNpcs (the character being fitted)
 */
export function formatStoryContext({
    storyConfig = null,
    mainCard = null,
    world = null,
    recent = [],
    factions = [],
    knownNpcs = [],
    exclude = '',
    maxChars = 5000,
} = {}) {
    const parts = [];
    const sc = storyConfig && typeof storyConfig === 'object' ? storyConfig : {};
    const setup = ['genre', 'era', 'culture', 'tone', 'focus'].map(k => (sc[k] ? `${k}: ${clip(sc[k], 120)}` : '')).filter(Boolean);
    if (setup.length) parts.push(`Story setup: ${setup.join(' | ')}`);
    if (mainCard && (mainCard.scenario || mainCard.description)) {
        parts.push([
            `Main card (${mainCard.name || 'story'}):`,
            mainCard.scenario ? `Scenario: ${clip(mainCard.scenario, 900)}` : '',
            mainCard.description ? `Description: ${clip(mainCard.description, 1400)}` : '',
        ].filter(Boolean).join('\n'));
    }
    const w = world && typeof world === 'object' ? world : {};
    const wl = [
        w.location ? `Location: ${clip(w.location, 160)}` : '',
        w.time ? `Time: ${clip(w.time, 60)}` : '',
        Array.isArray(w.threads) && w.threads.length ? `Threads: ${w.threads.slice(0, 6).map(t => clip(typeof t === 'string' ? t : (t?.text || t?.title || ''), 120)).filter(Boolean).join('; ')}` : '',
    ].filter(Boolean);
    if (wl.length) parts.push(wl.join('\n'));
    const f = (factions || []).filter(x => x?.name).slice(0, 8);
    if (f.length) parts.push(`Factions: ${f.map(x => `${x.name}${x.description ? ` (${clip(x.description, 100)})` : ''}`).join('; ')}`);
    const ex = String(exclude || '').toLowerCase();
    const n = (knownNpcs || []).filter(x => x?.name && x.name.toLowerCase() !== ex).slice(0, 15);
    if (n.length) parts.push(`Known NPCs: ${n.map(x => [x.name, x.role, x.whereToFind].filter(Boolean).join(' — ')).join('; ')}`);
    const r = (recent || []).filter(m => m?.text).slice(-6);
    if (r.length) parts.push(`Recent story:\n${r.map(m => `${m.name || 'Narrator'}: ${clip(m.text, 450)}`).join('\n')}`);
    const text = parts.join('\n\n');
    if (!text) return '(No story details yet. Keep the character generic enough to drop into the story the user is starting.)';
    return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}
