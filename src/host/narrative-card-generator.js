/**
 * Fills the narrative Player Card (src/modules/player-card.js) from a description, from an existing
 * character (SillyTavern card, card file, Character Library entry, persona), or from both.
 *
 *  - source, no AI:  a free local parse of the character.
 *  - source + AI:    the AI condenses the character to card length, as written or fitted to the story.
 *  - AI only:        the AI writes the character from the user's notes and the current story.
 *
 * Nothing is saved here: the result goes back to the card editor for review.
 */

import { sendLlmRequest, hydrateCharacterCard } from './st.js';
import { applyPortraitLook } from './portrait-look.js';
import { portraitSrcForSource } from '../core/entities/portrait-look.js';
import { cardToSheetFields, sectionPromptBits, readSections } from './character-creator.js';
import { parseClerkResponse } from '../modules/clerk-protocol.js';
import { CARD_PROMPT_LIMITS } from '../modules/player-card.js';
import { buildCardSourceText, normalizeStCard, extractCardFromPng, looksLikeStCard } from '../core/entities/card-import.js';
import { resolveSectionLayout, aiSectionSpec, isEmptySectionValue, mergeSectionDefs } from '../core/entities/card-sections.js';
import { STORY_FIT_RULES } from '../core/prompt/story-context.js';

export const NARRATIVE_TEXT_FIELDS = ['species', 'gender', 'appearance', 'personality', 'bio'];

const isBlank = (v) => !String(v ?? '').trim();
const isPlaceholderName = (n) => isBlank(n) || n === 'Hero';

/** Reads a SillyTavern character card from a .png / .json File. Throws when it is not one. */
export async function readCardFile(file) {
    const isPng = /\.png$/i.test(file.name) || file.type === 'image/png';
    const card = isPng ? extractCardFromPng(await file.arrayBuffer()) : JSON.parse(await file.text());
    if (!looksLikeStCard(card)) throw new Error('Not a character card.');
    return card;
}

/** Text joined with a labelled extra, for facts the narrative card has no field of its own for. */
const withExtra = (text, label, extra) => [text, isBlank(extra) ? '' : `${label}: ${String(extra).trim()}`].filter(t => !isBlank(t)).join('\n');

/**
 * Local parse of a source into narrative card fields.
 * source: { type: 'st_card' | 'library' | 'st_persona', data }
 * Returns { name, species, gender, appearance, personality, bio, sections, customSections, customPools, sourceText }.
 */
export function sourceToNarrativeFields(source, { sectionIds = [], userName = '' } = {}) {
    const data = source?.data || {};
    // On a companion's card {{user}} is the player; on the player's own card it was someone else.
    const deMacro = (s) => String(s ?? '').replace(/\{\{user\}\}|<USER>/gi, userName || 'someone');
    let f;
    let sourceText;
    if (source?.type === 'library') {
        f = {
            ...data,
            species: data.species || data.buildSnapshot?.raceName || '',
            bio: [data.role && !String(data.background || '').toLowerCase().includes(data.role.toLowerCase()) ? `Role: ${data.role}` : '', data.background].filter(Boolean).join('\n'),
        };
        const facts = {};
        for (const k of ['name', 'species', 'age', 'sex', 'gender', 'orientation', 'role', 'appearance', 'personality', 'voice', 'background', 'secrets', 'notes', 'sections']) {
            const v = data[k];
            if (v && (typeof v !== 'object' || Object.keys(v).length)) facts[k] = v;
        }
        sourceText = JSON.stringify(facts, null, 1);
    } else {
        const card = source?.type === 'st_persona' ? { name: data.name, description: data.description } : normalizeStCard(data);
        f = cardToSheetFields(card, { sectionIds });
        sourceText = buildCardSourceText(card);
    }
    const sections = {};
    for (const [id, v] of Object.entries(f.sections || {})) {
        if (!isEmptySectionValue(v)) sections[id] = Array.isArray(v) ? v.map(deMacro) : deMacro(v);
    }
    return {
        name: deMacro(f.name).trim(),
        species: deMacro(f.species).trim(),
        gender: deMacro(f.gender || f.sex).trim(),
        appearance: deMacro(withExtra(f.appearance, 'Age', f.age)),
        personality: deMacro(withExtra(f.personality, 'Speech', f.voice)),
        bio: deMacro(f.bio).trim(),
        sections,
        customSections: Array.isArray(data.customSections) && source?.type === 'library' ? data.customSections : [],
        customPools: source?.type === 'library' && data.customPools ? data.customPools : {},
        sourceText: deMacro(sourceText).slice(0, 12000),
    };
}

/** Section ids, prompt template and types for this card (its one-off sections included). */
function sectionSpecFor(config, unit, onlyIds = null) {
    const layout = resolveSectionLayout(config, unit).filter(e => !onlyIds || onlyIds.includes(e.id));
    return { ...aiSectionSpec(layout), types: Object.fromEntries(layout.map(e => [e.id, e.type])) };
}

/** What is still empty on the card: { name, fields: [...], sections: [...] }. */
export function emptyNarrativeParts(unit = {}, config = {}) {
    return {
        name: isPlaceholderName(unit.name),
        fields: NARRATIVE_TEXT_FIELDS.filter(k => isBlank(unit[k])),
        sections: sectionSpecFor(config, unit).ids.filter(id => isEmptySectionValue(unit.sections?.[id])),
    };
}

function buildMessages({ unit, isPc, userName, concept, parsed, fitStory, keepFilled, parts, spec, storyContext }) {
    const sec = sectionPromptBits(spec);
    const knownName = !isPlaceholderName(unit.name) ? unit.name : (parsed?.name || (isPc ? userName : ''));
    const keys = [
        ...(parts.name ? ['name'] : []),
        ...parts.fields,
    ].map(k => `"${k}": ""`);
    const template = [...keys, ...(spec.ids.length ? [spec.template] : [])].join(', ');
    const current = {
        ...(isPlaceholderName(unit.name) ? {} : { name: unit.name }),
        ...Object.fromEntries(NARRATIVE_TEXT_FIELDS.filter(k => !isBlank(unit[k])).map(k => [k, unit[k]])),
        ...Object.fromEntries(Object.entries(unit.sections || {}).filter(([, v]) => !isEmptySectionValue(v))),
    };
    const hasCurrent = Object.keys(current).length > 0;
    // A new character replaces the old card, so the old text would only leak into the new one.
    const showCurrent = hasCurrent && (keepFilled || !parsed);
    const lim = CARD_PROMPT_LIMITS;

    const system = [
        `You write the short narrative card of ${isPc ? 'the player\'s own character' : 'a companion travelling with the player'} for an ongoing roleplay. No stats, classes, levels or dice.`,
        parsed && !fitStory ? 'The character comes from the SOURCE and stays as written: use only facts the SOURCE states or clearly implies, and leave a field empty ("" or []) when it says nothing about it. Do not adapt it to the story.' : '',
        parsed && fitStory ? `The character comes from the SOURCE and is joining the CURRENT STORY.\n${STORY_FIT_RULES}\nOnly return the keys listed below.` : '',
        !parsed ? 'Read the CURRENT STORY first: the main card, its first message and the recent chat often say who this character is, where they are and what they do. Match that, and make up only what the story leaves open.' : '',
        concept ? 'USER NOTES have the highest priority: follow them wherever they differ from anything else.' : '',
        showCurrent && keepFilled ? 'FILLED fields are fixed: do not change, contradict or repeat them. Write only the keys listed below, so they fit the filled ones.' : '',
        showCurrent && !keepFilled ? 'CURRENT CARD is the version to rewrite. Keep what still fits, improve the rest, and return every key.' : '',
        `Be concise and concrete. Maximum length: appearance ${lim.appearance} characters, personality ${lim.personality}, bio ${lim.bio}, each section ${lim.section} in total. Longer text gets cut off.`,
        'bio = history, occupation and current situation; appearance = age, looks and clothing; personality = temperament and way of speaking; gender = gender identity.',
        sec.line,
        `Return ONLY valid JSON: { ${template} }`,
    ].filter(Boolean).join('\n');

    const user = [
        knownName ? `Character name: ${knownName}${parts.name ? ' (keep it unless the user notes give another name)' : ''}` : 'Character name: (invent a fitting one)',
        concept ? `USER NOTES:\n${concept.slice(0, 3000)}` : '',
        showCurrent ? `${keepFilled ? 'FILLED' : 'CURRENT CARD'}:\n${JSON.stringify(current, null, 1).slice(0, 5000)}` : '',
        parsed ? `SOURCE:\n${parsed.sourceText}` : '',
        !parsed || fitStory ? `CURRENT STORY:\n${storyContext || '(no details yet)'}` : '',
    ].filter(Boolean).join('\n\n');
    return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

/**
 * Generates narrative card fields for `unit`.
 * Returns { ok, fields, aiUsed, error }. `fields` holds only what was generated, for `applyNarrativeFields`.
 * When the AI fails but there is a source, the local parse is returned together with the error.
 * `portrait` (from portraitOptions) also bases the appearance on the source's picture; a source can bring
 * its own `portraitSrc` (card files). `portraitLook` in the result says whether that worked.
 */
export async function generateNarrativeCard({
    unit = {},
    config = {},
    isPc = true,
    userName = '',
    concept = '',
    source = null,
    useAi = true,
    fitStory = false,
    keepFilled = true,
    storyContext = '',
    portrait = null,
    signal = null,
} = {}) {
    const notes = String(concept || '').trim();
    let src = source;
    if (src?.type === 'st_card' && src.data?.shallow && src.data.avatar) {
        const full = await hydrateCharacterCard(src.data.avatar);
        if (!full) return { ok: false, fields: null, aiUsed: false, error: `Could not load the card "${src.data.name}".` };
        src = { ...src, data: full };
    }

    // A Library character brings its own one-off sections along.
    const shape = { ...unit, customSections: mergeSectionDefs(unit.customSections, src?.type === 'library' ? src.data?.customSections : []) };
    const allSpec = sectionSpecFor(config, shape);
    let parsed = src ? sourceToNarrativeFields(src, { sectionIds: allSpec.ids, userName: isPc ? '' : userName }) : null;
    const parts = keepFilled
        ? emptyNarrativeParts(shape, config)
        : { name: true, fields: NARRATIVE_TEXT_FIELDS, sections: allSpec.ids };
    if (!parts.fields.length && !parts.sections.length && !(parts.name && src)) {
        return { ok: false, fields: null, aiUsed: false, error: 'Every field is already filled. Untick "Keep what is already filled in" to rewrite the card.' };
    }

    let portraitLook;
    if (portrait && parsed && !parts.fields.includes('appearance')) {
        portraitLook = { used: false, error: 'the card keeps the appearance it already has' };
    } else if (portrait && parsed) {
        const r = await applyPortraitLook(parsed, {
            src: src.portraitSrc ?? portraitSrcForSource(src.type, src.data),
            sourceText: parsed.sourceText,
            maxChars: CARD_PROMPT_LIMITS.appearance,
            signal,
            ...portrait,
        });
        portraitLook = r.portraitLook;
        parsed = r.fields;
        if (portraitLook.used) parsed.sourceText = `## Appearance (final, written from their picture and the text; use this one)\n${parsed.appearance}\n\n${parsed.sourceText}`;
    }

    if (!useAi) {
        if (!parsed) return { ok: false, fields: null, aiUsed: false, error: 'Pick a character, or turn AI on.' };
        return { ok: true, fields: parsed, aiUsed: false, error: null, portraitLook };
    }

    const fail = (error) => ({ ok: Boolean(parsed), fields: parsed, aiUsed: false, error, portraitLook });
    const spec = sectionSpecFor(config, shape, parts.sections);
    // A rewrite of the whole card uses the source's own name, not the previous character's.
    const promptUnit = !keepFilled && parsed ? { ...shape, name: parsed.name } : shape;
    try {
        const raw = await sendLlmRequest({
            profileId: config.workers?.overrides?.wizards || config.workers?.defaultClerkProfileId || '',
            maxTokens: Math.max(1800, Number(config.workers?.maxTokens) || 0),
            messages: buildMessages({ unit: promptUnit, isPc, userName, concept: notes, parsed, fitStory, keepFilled, parts, spec, storyContext }),
            signal,
        });
        const reply = parseClerkResponse(raw);
        const u = reply.updates;
        if (!reply.ok || !u || typeof u !== 'object') return fail(reply.parseError || 'Unreadable AI reply.');
        const str = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
        const fields = {
            name: str(u.name) || parsed?.name || '',
            ...Object.fromEntries(NARRATIVE_TEXT_FIELDS.map(k => [k, parts.fields.includes(k) ? str(u[k]) : ''])),
            sections: readSections(u, spec, {}),
            customSections: parsed?.customSections || [],
            customPools: parsed?.customPools || {},
        };
        if (!NARRATIVE_TEXT_FIELDS.some(k => fields[k]) && !Object.keys(fields.sections).length) {
            return fail('The AI reply had no card fields in it.');
        }
        // The persona already names the player: leave the placeholder so the card keeps following it.
        if (isPc && userName && fields.name === userName && isPlaceholderName(unit.name)) fields.name = '';
        return { ok: true, fields, aiUsed: true, error: null, portraitLook };
    } catch (err) {
        if (err?.name === 'AbortError') throw err;
        return fail(String(err?.message || err));
    }
}

/**
 * Puts generated fields on a copy of `unit`.
 *  - keepFilled: only blanks are written.
 *  - otherwise generated values win; with `newCharacter` (a source was used) the card's old text is
 *    cleared first, so two characters never mix.
 * Statuses and existing meters are always left alone.
 */
export function applyNarrativeFields(unit, fields, { keepFilled = true, newCharacter = false, config = {} } = {}) {
    const next = { ...unit };
    if (!fields) return next;
    next.customSections = mergeSectionDefs(unit.customSections, fields.customSections);
    const wipe = !keepFilled && newCharacter;

    if (!isBlank(fields.name) && (!keepFilled || isPlaceholderName(unit.name))) next.name = fields.name;
    for (const k of NARRATIVE_TEXT_FIELDS) {
        if (keepFilled && !isBlank(unit[k])) continue;
        if (!isBlank(fields[k])) next[k] = fields[k];
        else if (wipe) next[k] = '';
    }
    const sections = { ...(unit.sections || {}) };
    if (wipe) for (const e of resolveSectionLayout(config, next, { includeHidden: true })) delete sections[e.id];
    for (const [id, v] of Object.entries(fields.sections || {})) {
        if (isEmptySectionValue(v) || (keepFilled && !isEmptySectionValue(sections[id]))) continue;
        sections[id] = v;
    }
    next.sections = sections;
    next.customPools = { ...(fields.customPools || {}), ...(unit.customPools || {}) };
    // The card is somebody else now: "Save to Library" must not overwrite the previous character.
    if (wipe && next.libraryId) next.libraryId = '';
    return next;
}
