/**
 * Pure SillyTavern character-card import pipeline (Roadmap step 1).
 * - Normalizes V1/V2/V3 cards (top-level + data.*), and extracts embedded PNG cards.
 * - Heuristic pass: maps "Key: value" / W++ / markdown-header sections from EVERY card part
 *   (description, personality, scenario, first_mes, alternate_greetings, mes_example, creator_notes)
 *   into NPC fields; keeps leftovers for "Notes / Other".
 * - Builds the LLM fill/condense (and "Fit into story") prompt and merges its answer.
 * Zero DOM / SillyTavern dependencies.
 */

import { parseClerkResponse } from '../../modules/clerk-protocol.js';
import { STORY_FIT_RULES, formatStoryContext } from '../prompt/story-context.js';
import { coerceSectionValue, isEmptySectionValue } from './card-sections.js';

/** Fields that depend on the setting; in fit mode an explicit empty value from the AI clears them. */
export const FIT_SETTING_FIELDS = ['role', 'whereToFind', 'background', 'agenda', 'notes', 'innerCircle', 'secrets'];

export const CARD_TEXT_PARTS = ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'creator_notes', 'system_prompt', 'post_history_instructions'];

/** Soft caps: fields over these are flagged for LLM condensation. */
export const CARD_FIELD_SOFT_CAPS = {
    appearance: 700,
    personality: 800,
    background: 1000,
    voice: 300,
    role: 160,
    whereToFind: 200,
    agenda: 300,
    notes: 900,
};

const TEXT_FIELDS = ['name', 'age', 'sex', 'gender', 'orientation', 'species', 'role', 'whereToFind', 'appearance', 'imageTags', 'voice', 'background', 'personality', 'agenda', 'notes'];
const LIST_FIELDS = ['aliases', 'innerCircle', 'secrets'];

/**
 * Key synonyms → target field. Keys are matched lower-cased, punctuation-stripped,
 * and with a leading "{{char}}'s" / "her" / "his" removed.
 */
const KEY_MAP = [
    [/^(full )?name$/, 'name'],
    [/^(aliases?|nicknames?|code ?names?|hero names?|villain names?|also known as|aka|titles?)$/, 'aliases'],
    [/^age$/, 'age'],
    [/^(gender|gender identity|pronouns)$/, 'gender'],
    [/^(sex|biological sex)$/, 'sex'],
    [/^(sexual )?(orientation|sexuality)$/, 'orientation'],
    [/^(species|race|ethnicity|heritage)$/, 'species'],
    [/^(occupation|job|role|profession|position|class|affiliations?|faction|rank)$/, 'role'],
    [/^(location|residence|home|lives|whereabouts|base|hideout|where to find( them)?)$/, 'whereToFind'],
    [/^(appearance|looks|physical( description| appearance)?|body|features|face|hair|eyes|height|build|outfits?|clothing|attire|clothes|style|wardrobe)$/, 'appearance'],
    [/^(voice|speech|speech patterns?|speaking style|dialogue style|mannerisms|accent)$/, 'voice'],
    [/^(background|backstory|history|bio|biography|past|lore|origin)$/, 'background'],
    [/^(personality|traits|personality traits|temperament|psychology|mind|mentality|attitude|likes|dislikes|loves|hates|quirks|fears|habits|kinks|fetishes)$/, 'personality'],
    [/^(relationships?|family|friends|allies|enemies|connections|inner circle)$/, 'innerCircle'],
    [/^(goals?|motivations?|agenda|desires?|ambitions?|wants)$/, 'agenda'],
    [/^(secrets?)$/, 'secrets'],
];

function cleanKey(k) {
    return String(k || '')
        .toLowerCase()
        .replace(/\{\{char\}\}'?s?/g, '')
        .replace(/^(her|his|their)\s+/, '')
        .replace(/[*_#[\]()"]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function matchKey(k) {
    for (const [re, field] of KEY_MAP) {
        if (re.test(k)) return field;
    }
    return null;
}

export function mapCardKey(rawKey) {
    const k = cleanKey(rawKey);
    if (!k) return null;
    const direct = matchKey(k);
    if (direct) return direct;
    // "Goals/Motive", "Speech & Mannerisms" → try each part.
    for (const part of k.split(/\s*[/&]\s*|\s+and\s+/)) {
        const hit = matchKey(part.trim());
        if (hit) return hit;
    }
    // "Other attire", "Common aliases", "Casual outfit" → try the last word.
    const words = k.split(' ');
    if (words.length > 1) {
        const last = matchKey(words[words.length - 1]);
        if (last && !/^transformation|^form|^identity/.test(k)) return last;
    }
    return null;
}

/** Normalizes V1/V2/V3 card shapes into one flat object. */
export function normalizeStCard(card = {}) {
    const c = card && typeof card === 'object' ? card : {};
    const data = c.data && typeof c.data === 'object' ? c.data : {};
    const pick = (k) => {
        const top = c[k];
        const inner = data[k];
        if (typeof top === 'string' && top.trim()) return top;
        if (typeof inner === 'string' && inner.trim()) return inner;
        return '';
    };
    const greetings = Array.isArray(data.alternate_greetings) ? data.alternate_greetings
        : (Array.isArray(c.alternate_greetings) ? c.alternate_greetings : []);
    const book = data.character_book || c.character_book || null;
    const tags = Array.isArray(data.tags) ? data.tags : (Array.isArray(c.tags) ? c.tags : []);
    const out = {
        name: String(pick('name') || 'Unnamed').trim(),
        // ST uses "none" for cards without an image file (e.g. exported JSON).
        avatar: typeof c.avatar === 'string' && c.avatar !== 'none' ? c.avatar : '',
        alternate_greetings: greetings.map(String).filter(s => s.trim()),
        character_book: book && Array.isArray(book.entries) ? book : null,
        tags: tags.map(String).filter(Boolean),
    };
    for (const k of CARD_TEXT_PARTS) out[k] = pick(k);
    out.fingerprint = cardFingerprint(out);
    return out;
}

/**
 * Stable id for cards without an ST avatar (file imports). Several cards can share a name
 * (e.g. two forms both called "Claire"), so the description is part of the identity.
 */
export function cardFingerprint(card) {
    const src = `${String(card?.name || '').trim().toLowerCase()}|${String(card?.description || '').replace(/\s+/g, ' ').trim().slice(0, 4000)}`;
    let h = 5381;
    for (let i = 0; i < src.length; i++) h = ((h << 5) + h + src.charCodeAt(i)) >>> 0;
    return `fp_${h.toString(36)}_${src.length.toString(36)}`;
}

/** Resolves {{char}}/{{user}} and legacy <BOT>/<USER> macros. */
export function resolveCardMacros(text, charName, userName = '{{user}}') {
    return String(text || '')
        .replace(/\{\{char\}\}|<BOT>/gi, charName)
        .replace(/\{\{user\}\}|<USER>/gi, userName)
        .replace(/\r\n?/g, '\n');
}

function stripHtml(s) {
    return String(s || '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/p>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/**
 * Splits free text into keyed sections. Recognizes:
 *  - "Key: value" lines (value may continue on following non-key lines)
 *  - "## Key" / "**Key**" headers
 *  - W++ / plist: Key("a" + "b") or Key: [a, b]
 * Returns { preamble, sections: [{ key, field, text }] }.
 */
export function splitKeyedSections(text) {
    const src = String(text || '')
        .replace(/^\s*\[/, '')
        .replace(/\]\s*$/, '');
    const lines = src.split('\n');
    const sections = [];
    const preamble = [];
    let cur = null;

    const keyLine = /^\s*(?:[-*•]\s*)?\**([A-Za-z{}' /&-]{2,40}?)\**\s*[:=]\s*(.*)$/;
    const header = /^\s*(?:#{1,4}\s+|\*\*)([A-Za-z{}' /&-]{2,40}?)(?:\*\*)?\s*:?\s*$/;
    const wpp = /([A-Za-z{}' ]{2,30})\(\s*([^)]*)\)/g;

    for (const raw of lines) {
        let line = raw.trimEnd();
        // Unbalanced card-wrapping brackets: "[Character 1;" / "Human (Both)]"
        if (/^\s*\[/.test(line) && !line.includes(']')) line = line.replace(/^\s*\[/, '');
        if (/\]\s*$/.test(line) && !line.includes('[')) line = line.replace(/\]\s*$/, '');
        const h = line.match(header);
        if (h && cleanKey(h[1]) && cleanKey(h[1]).split(' ').length <= 4) {
            cur = { key: h[1].trim(), field: mapCardKey(h[1]), text: '' };
            sections.push(cur);
            continue;
        }
        const m = line.match(keyLine);
        // Guard: avoid treating dialogue/prose with a colon as a key line.
        if (m && cleanKey(m[1]).split(' ').length <= 4 && !/["*]/.test(m[1])) {
            cur = { key: m[1].trim(), field: mapCardKey(m[1]), text: m[2].trim() };
            sections.push(cur);
            continue;
        }
        if (/\w+\(\s*"/.test(line)) {
            let mm;
            let any = false;
            wpp.lastIndex = 0;
            while ((mm = wpp.exec(line))) {
                any = true;
                const val = mm[2].split('+').map(s => s.replace(/["']/g, '').trim()).filter(Boolean).join(', ');
                sections.push({ key: mm[1].trim(), field: mapCardKey(mm[1]), text: val });
            }
            if (any) { cur = null; continue; }
        }
        if (cur) {
            cur.text = cur.text ? `${cur.text}\n${line}` : line;
        } else {
            preamble.push(line);
        }
    }
    for (const s of sections) s.text = s.text.trim();
    return { preamble: preamble.join('\n').trim(), sections: sections.filter(s => s.text) };
}

/** Picks up to `max` {{char}} example lines from mes_example (macros already resolved). */
export function selectExampleLines(mesExample, charName, max = 3, maxChars = 360) {
    const blocks = String(mesExample || '')
        .split(/<START>/i)
        .map(b => b.trim())
        .filter(Boolean);
    const prefix = `${charName}:`;
    const lines = [];
    for (const block of blocks) {
        const charTurns = block.split('\n')
            .map(l => l.trim())
            .filter(l => l.toLowerCase().startsWith(prefix.toLowerCase()))
            .map(l => l.slice(prefix.length).trim());
        const joined = charTurns.join(' ').trim();
        if (!joined) continue;
        lines.push(joined.length > maxChars ? `${joined.slice(0, maxChars).replace(/\s+\S*$/, '')}…` : joined);
    }
    // Prefer variety: spread across blocks rather than the first N only.
    if (lines.length <= max) return lines;
    const step = lines.length / max;
    return Array.from({ length: max }, (_, i) => lines[Math.floor(i * step)]);
}

/** Converts an embedded character_book into plain lore entries. */
export function cardBookToLoreEntries(book) {
    if (!book || !Array.isArray(book.entries)) return [];
    return book.entries
        .filter(e => e && String(e.content || '').trim())
        .map((e, i) => ({
            title: String(e.comment || e.name || (Array.isArray(e.keys) ? e.keys[0] : '') || `Entry ${i + 1}`),
            keys: (Array.isArray(e.keys) ? e.keys : (Array.isArray(e.key) ? e.key : [])).map(String).filter(Boolean),
            secondaryKeys: (Array.isArray(e.secondary_keys) ? e.secondary_keys : []).map(String).filter(Boolean),
            content: String(e.content),
            constant: Boolean(e.constant),
            enabled: e.enabled !== false && e.disable !== true,
        }));
}

function appendText(target, field, text) {
    const t = String(text || '').trim();
    if (!t) return;
    target[field] = target[field] ? `${target[field]}\n${t}` : t;
}

function splitList(text) {
    return String(text || '')
        .split(/\n|;|,(?![^(]*\))/)
        .map(s => s.replace(/^[-*•]\s*/, '').trim())
        .filter(Boolean);
}

/**
 * Local, free heuristic pass. Returns a draft with fields, leftovers for Notes/Other,
 * candidate example lines, and a list of fields that exceed soft caps.
 */
export function buildHeuristicDraft(rawCard, { userName = '{{user}}' } = {}) {
    const card = normalizeStCard(rawCard);
    const name = card.name;
    const R = (s) => resolveCardMacros(s, name, userName);

    const fields = { name, aliases: [], innerCircle: [], secrets: [] };
    const leftovers = [];

    const ingest = (text, partLabel) => {
        if (!text) return;
        const { preamble, sections } = splitKeyedSections(R(text));
        if (preamble) {
            if (partLabel === 'description' || partLabel === 'personality') {
                appendText(fields, partLabel === 'personality' ? 'personality' : 'background', preamble);
            } else {
                leftovers.push({ label: partLabel, text: preamble });
            }
        }
        for (const s of sections) {
            if (!s.field) {
                leftovers.push({ label: s.key, text: s.text });
            } else if (LIST_FIELDS.includes(s.field)) {
                fields[s.field].push(...splitList(s.text));
            } else if (s.field === 'name') {
                // Card name wins; extra names become aliases.
                const n = s.text.split('\n')[0].trim();
                if (n && n.toLowerCase() !== name.toLowerCase()) fields.aliases.push(n);
            } else if (['age', 'sex', 'gender', 'orientation', 'species'].includes(s.field) && fields[s.field]) {
                // Keep first value for vitals.
            } else {
                const label = cleanKey(s.key);
                const prefix = (s.field === 'appearance' || s.field === 'personality') && !['appearance', 'personality'].includes(label)
                    ? `${s.key}: ` : '';
                appendText(fields, s.field, `${prefix}${s.text}`);
            }
        }
    };

    ingest(card.description, 'description');
    ingest(card.personality, 'personality');
    if (card.scenario) leftovers.push({ label: 'Scenario', text: R(card.scenario) });

    // First "{{char}} is X, a Y" sentence → role hint (+ real-name alias when the card is a codename).
    const intro = (fields.background || '').match(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is ([^.\\n]{3,160})`, 'i'));
    if (intro && !fields.role) {
        let rest = intro[1].trim();
        const named = rest.match(/^([A-Z][\p{L}'’.-]+(?: [A-Z][\p{L}'’.-]+){0,3}),\s+(.+)$/u);
        if (named) {
            if (named[1].toLowerCase() !== name.toLowerCase()) fields.aliases.push(named[1]);
            rest = named[2];
        }
        fields.role = rest.replace(/^(a|an|the)\s+/i, '').replace(/['"‘’“”]/g, '').trim();
    }
    // "Claire" whose card says "Claire is Claire Lachesis" → use the fuller name, keep the short one as alias.
    const fuller = fields.aliases.find(a => a.toLowerCase().startsWith(`${name.toLowerCase()} `));
    if (fuller) {
        fields.aliases = [name, ...fields.aliases.filter(a => a !== fuller)];
        fields.fullName = fuller;
    }

    const exampleLines = selectExampleLines(R(card.mes_example), name, 3);
    const greetings = [card.first_mes, ...card.alternate_greetings].map(R).filter(Boolean);
    const creatorNotes = stripHtml(R(card.creator_notes));

    for (const f of TEXT_FIELDS) fields[f] = String(fields[f] || '').trim();
    for (const f of LIST_FIELDS) fields[f] = [...new Set(fields[f].map(s => s.trim()).filter(Boolean))];
    // Many cards write "Gender: Female" meaning sex; fill Sex too when it's otherwise empty.
    if (!fields.sex && /^(fe)?male$/i.test(fields.gender)) fields.sex = fields.gender;
    fields.name = fields.fullName || name;
    delete fields.fullName;
    fields.exampleLines = exampleLines;
    fields.notes = leftovers.map(l => `${l.label}: ${l.text}`).join('\n').trim();

    const overCap = Object.entries(CARD_FIELD_SOFT_CAPS)
        .filter(([k, cap]) => String(fields[k] || '').length > cap)
        .map(([k]) => k);
    const missing = ['appearance', 'personality', 'background', 'voice', 'role']
        .filter(k => !String(fields[k] || '').trim());

    return {
        fields,
        leftovers,
        greetings,
        creatorNotes,
        rawExamples: R(card.mes_example),
        overCap,
        missing,
        loreEntries: cardBookToLoreEntries(card.character_book),
        source: {
            name,
            avatar: card.avatar,
            tags: card.tags,
        },
    };
}

/** Builds a compact, size-bounded source dump for the LLM. */
function buildSourceDump(card, heuristic, userName) {
    const R = (s) => resolveCardMacros(s, card.name, userName);
    const clip = (s, n) => {
        const t = String(s || '').trim();
        return t.length > n ? `${t.slice(0, n)}…[truncated]` : t;
    };
    const parts = [
        `## Description\n${clip(R(card.description), 9000)}`,
        card.personality ? `## Personality field\n${clip(R(card.personality), 3000)}` : '',
        card.scenario ? `## Scenario\n${clip(R(card.scenario), 2000)}` : '',
        heuristic.greetings.length ? `## Greetings (may contain situational info)\n${heuristic.greetings.slice(0, 3).map(g => clip(g, 1500)).join('\n---\n')}` : '',
        heuristic.rawExamples ? `## Example dialogue\n${clip(heuristic.rawExamples, 2500)}` : '',
        heuristic.creatorNotes ? `## Creator notes (often meta-commentary; extract only in-world facts)\n${clip(heuristic.creatorNotes, 1500)}` : '',
    ];
    return parts.filter(Boolean).join('\n\n');
}

/**
 * Builds the LLM fill/condense prompt.
 * mode: 'as_is' keeps canon; 'fit' adapts setting references and generates a story hook.
 */
export function buildCardParseMessages({
    card: rawCard,
    heuristic,
    mode = 'as_is',
    steeringNote = '',
    userName = '{{user}}',
    world = null,
    knownNpcs = [],
    factions = [],
    draftFields = null,
    sourceText = '',
    storyContext = '',
    sectionSpec = null,
} = {}) {
    const card = normalizeStCard(rawCard || { name: draftFields?.name || 'Unnamed' });
    const secIds = sectionSpec?.ids || [];
    const secTemplate = secIds.length ? `, ${sectionSpec.template}` : '';
    const h = heuristic || buildHeuristicDraft(card, { userName });
    const caps = Object.entries(CARD_FIELD_SOFT_CAPS).map(([k, v]) => `${k} ≤ ${v} chars`).join(', ');
    const sys = [
        'You are the GameFramework Card Importer. Convert a SillyTavern character card into a concise NPC dossier.',
        'Read EVERY section: description, personality field, scenario, greetings and example dialogue can all hold facts.',
        'A local parser already produced a DRAFT. Keep correct draft values, fill empty fields, and CONDENSE overly long ones while preserving every distinctive fact.',
        `Length targets: ${caps}.`,
        'Field guide: sex = biological sex; gender = gender identity (woman, man, non-binary, ...), use what the card states or clearly implies (pronouns count); role = occupation/title in one line; whereToFind = usual location; voice = how they talk (tone, verbal tics, pet names) distilled from the example dialogue; notes = in-world extras that fit nowhere else (abilities, possessions, setting facts, scenario hooks). Drop creator meta-commentary, kink lists, and out-of-character remarks from notes.',
        'exampleLines: pick 2-3 short, characteristic lines of THEIR dialogue (verbatim or lightly trimmed) from the example dialogue or greetings. Omit if none exist.',
        secIds.length
            ? `Card sections (short list entries, 1-4 each, drawn from everything the card shows or clearly implies; leave [] only when the card gives nothing): ${sectionSpec.guide || secIds.join(', ')}.`
            : '',
        mode === 'fit'
            ? [
                'MODE = FIT INTO STORY: the character is being introduced into an EXISTING story (CURRENT STORY below).',
                STORY_FIT_RULES,
                '- Generate "storyHook": 1-2 sentences on where they are now in the current story and why they might cross paths with the player.',
                secIds.length ? '- Adapt the card sections too (goals, likes, ...) wherever they mention the old setting.' : '',
                steeringNote ? `- USER DIRECTION (highest priority): ${steeringNote}` : '',
            ].filter(Boolean).join('\n')
            : 'MODE = IMPORT AS IS: keep the card\'s own setting and facts; do not invent story connections. agenda/innerCircle only from the card.',
        mode === 'fit'
            ? `Output ONLY valid JSON with the adapted dossier. ALWAYS include storyHook, role, whereToFind, background, agenda, notes, innerCircle[] and secrets[] (use "" or [] to drop something that no longer fits). Other keys only if they changed: name, aliases[], age, sex, gender, orientation, species, appearance, imageTags, voice, personality, exampleLines[]${secIds.length ? `, ${secIds.join(', ')}` : ''}.`
            : `Output ONLY valid JSON with these keys:\n{ "name": "", "aliases": [], "age": "", "sex": "", "gender": "", "orientation": "", "species": "", "role": "", "whereToFind": "", "appearance": "", "imageTags": "comma-separated visual tags", "voice": "", "background": "", "personality": "", "innerCircle": [], "agenda": "", "secrets": [], "notes": "", "exampleLines": []${secTemplate} }`,
    ].filter(Boolean).join('\n');

    const draft = { ...(draftFields || h.fields) };
    delete draft.sourceText;
    const userParts = [
        `# DRAFT (local parse)\n${JSON.stringify(draft, null, 1)}`,
        !draftFields && h.overCap.length ? `# Fields to condense: ${h.overCap.join(', ')}` : '',
        !draftFields && h.missing.length ? `# Fields to fill: ${h.missing.join(', ')}` : '',
        `# CARD SOURCE: ${card.name}\n${rawCard ? buildSourceDump(card, h, userName) : String(sourceText || '(card source unavailable — rely on the draft)').slice(0, 14000)}`,
    ];
    if (mode === 'fit') {
        userParts.push(`# CURRENT STORY (the only setting that exists)\n${storyContext || formatStoryContext({ world, factions, knownNpcs })}`);
    }
    return [
        { role: 'system', content: sys },
        { role: 'user', content: userParts.filter(Boolean).join('\n\n') },
    ];
}

/** Parses and sanitizes the LLM response. */
export function parseCardParseResponse(raw, { sectionIds = [], sectionTypes = {} } = {}) {
    const parsed = parseClerkResponse(raw);
    if (!parsed.ok) return { ok: false, error: parsed.parseError || 'Unparseable card importer response', fields: null };
    const u = parsed.updates || {};
    const fields = {};
    for (const f of TEXT_FIELDS) {
        if (u[f] != null && typeof u[f] !== 'object') fields[f] = String(u[f]).trim();
    }
    for (const f of [...LIST_FIELDS, 'exampleLines']) {
        if (Array.isArray(u[f])) fields[f] = u[f].map(x => String(x).trim()).filter(Boolean);
        else if (typeof u[f] === 'string' && u[f].trim()) fields[f] = splitList(u[f]);
    }
    // Keys the AI explicitly sent (even empty) — fit mode may clear setting fields with them.
    const present = [...TEXT_FIELDS, ...LIST_FIELDS].filter(f => Object.prototype.hasOwnProperty.call(u, f));
    const sections = {};
    const nested = u.sections && typeof u.sections === 'object' ? u.sections : {};
    for (const id of sectionIds) {
        const v = u[id] !== undefined ? u[id] : nested[id];
        if (v === undefined || v === null || typeof v === 'object' && !Array.isArray(v)) continue;
        const val = coerceSectionValue(sectionTypes[id] || 'list', v);
        if (!isEmptySectionValue(val)) sections[id] = val;
    }
    if (Object.keys(sections).length) fields.sections = sections;
    const storyHook = typeof u.storyHook === 'string' ? u.storyHook.trim() : '';
    return { ok: true, error: null, fields, storyHook, present };
}

/**
 * Merges LLM output over the heuristic draft. Empty LLM values never erase draft values;
 * the card name is authoritative unless the LLM merely re-cased it.
 */
export function mergeCardDraft(heuristic, llm = null, { mode = 'as_is' } = {}) {
    const base = { ...(heuristic?.fields || {}) };
    if (!llm?.fields) return { ...base, storyHook: '' };
    const out = { ...base };
    for (const [k, v] of Object.entries(llm.fields)) {
        if (k === 'name') continue;
        if (k === 'sections') {
            out.sections = { ...(base.sections || {}), ...v };
            continue;
        }
        if (Array.isArray(v) ? v.length : String(v || '').trim()) out[k] = v;
    }
    if (mode === 'fit') {
        // The adapter may drop setting-bound details (old posts, places) by sending them empty.
        for (const f of FIT_SETTING_FIELDS) {
            if (!(llm.present || []).includes(f)) continue;
            const v = llm.fields[f];
            if (v === undefined || (Array.isArray(v) ? !v.length : !String(v || '').trim())) {
                out[f] = LIST_FIELDS.includes(f) ? [] : '';
            }
        }
    }
    if (llm.storyHook) {
        out.storyHook = llm.storyHook;
        // Hook also lands in Notes so it survives into prompts.
        out.notes = [`Story hook: ${llm.storyHook}`, out.notes].filter(Boolean).join('\n');
    } else {
        out.storyHook = '';
    }
    out.exampleLines = (out.exampleLines || []).slice(0, 3);
    return out;
}

/** Combined raw text kept as a source reference in the Library. */
export function buildCardSourceText(rawCard, { userName = '{{user}}' } = {}) {
    const card = normalizeStCard(rawCard);
    const R = (s) => resolveCardMacros(s, card.name, userName);
    return CARD_TEXT_PARTS
        .filter(k => k !== 'system_prompt' && k !== 'post_history_instructions')
        .map(k => (card[k] ? `## ${k}\n${R(k === 'creator_notes' ? stripHtml(card[k]) : card[k])}` : ''))
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 30000);
}

// ── File helpers ──────────────────────────────────────────────────────────

function b64ToUtf8(b64) {
    const clean = String(b64 || '').replace(/\s+/g, '');
    if (typeof atob === 'function') {
        const bin = atob(clean);
        const bytes = Uint8Array.from(bin, ch => ch.charCodeAt(0));
        return new TextDecoder('utf-8').decode(bytes);
    }
    // eslint-disable-next-line no-undef
    return Buffer.from(clean, 'base64').toString('utf-8');
}

/**
 * Extracts card JSON from a PNG's tEXt chunks ("ccv3" preferred over "chara").
 * Returns the parsed object or null.
 */
export function extractCardFromPng(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    if (bytes.length < 8 || sig.some((b, i) => bytes[i] !== b)) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const latin1 = new TextDecoder('latin1');
    const found = {};
    let off = 8;
    while (off + 12 <= bytes.length) {
        const len = view.getUint32(off);
        const type = latin1.decode(bytes.subarray(off + 4, off + 8));
        if (type === 'tEXt') {
            const chunk = bytes.subarray(off + 8, off + 8 + len);
            const nul = chunk.indexOf(0);
            if (nul > 0) {
                const keyword = latin1.decode(chunk.subarray(0, nul)).toLowerCase();
                if (keyword === 'chara' || keyword === 'ccv3') {
                    found[keyword] = latin1.decode(chunk.subarray(nul + 1));
                }
            }
        }
        if (type === 'IEND') break;
        off += 12 + len;
    }
    for (const k of ['ccv3', 'chara']) {
        if (!found[k]) continue;
        try {
            return JSON.parse(b64ToUtf8(found[k]));
        } catch { /* try next */ }
    }
    return null;
}

/** True when an object looks like a SillyTavern character card. */
export function looksLikeStCard(obj) {
    if (!obj || typeof obj !== 'object') return false;
    if (/^chara_card_v[23]$/.test(String(obj.spec || ''))) return true;
    const d = obj.data && typeof obj.data === 'object' ? obj.data : obj;
    return typeof d.name === 'string' && (typeof d.description === 'string' || typeof d.first_mes === 'string');
}
