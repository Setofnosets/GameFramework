/**
 * Inline CYOA slot builder, <choices> parser, and T-4 outgoing prompt history stripper.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

export const CYOA_SLOT_TYPES = [
    { id: 'NORMAL', label: 'Normal Action' },
    { id: 'NARRATIVE', label: 'Narrative-Decided' },
    { id: 'TRAIT', label: 'Trait / Ability' },
    { id: 'PREFIX', label: 'Custom Prefix' },
];

export const STARTER_CYOA_CONTEXT_SLOTS = [
    { type: 'NORMAL', label: 'Tactical / Combat Maneuver', mode: 'decision', trigger: 'Combat, ambush, physical danger, or tense standoff where positioning or force matters' },
    { type: 'NARRATIVE', label: 'Stealth / Subterfuge', mode: 'decision', trigger: 'Infiltration, lying, sneaking, pickpocketing, or concealing intentions' },
    { type: 'TRAIT', label: 'Use Class or Racial Ability', mode: 'decision', trigger: 'A challenge where a class feature, spell, skill, or racial trait gives a decisive edge' },
    { type: 'NARRATIVE', label: 'Intimate / Romantic Escalation', mode: 'decision', trigger: 'Romantic tension, flirting, emotional vulnerability, or intimate closeness' },
    { type: 'NORMAL', label: 'Probe Secret / Investigate Clue', mode: 'decision', trigger: 'Hidden motives, mystery, locked doors, suspicious behavior, or lore clues' },
    { type: 'NORMAL', label: 'De-escalate / Parley', mode: 'decision', trigger: 'Heated argument, negotiation, surrender, or persuading hostile or reluctant NPCs' },
];

export function buildCyoaDirective(cyoaConfig = {}, activeSlotsOverride = null, note = '', skills = []) {
    let slots;
    if (Array.isArray(activeSlotsOverride) && activeSlotsOverride.length) {
        slots = activeSlotsOverride;
    } else if (Array.isArray(cyoaConfig.slots) && cyoaConfig.slots.length) {
        const pinned = cyoaConfig.slots.filter(s => s && s.mode !== 'decision' && s.pinned !== false);
        slots = pinned.length ? pinned : cyoaConfig.slots;
    } else {
        slots = [
            { type: 'NORMAL', label: 'Direct Action' },
            { type: 'NORMAL', label: 'Dialogue / Social' },
            { type: 'NARRATIVE', label: 'Cautious / Investigative' },
            { type: 'NARRATIVE', label: 'Bold / Unexpected' },
        ];
    }

    const slotLines = slots.map((s, i) => {
        const tag = s.type === 'PREFIX' && s.prefix ? `Start with "${s.prefix}"` : s.label || s.type;
        return `${i + 1}. [${s.type}] ${tag}`;
    });

    return [
        '<CYOA_Instructions>',
        `At the very end of your narrative reply, append exactly ${slots.length} distinct, actionable next-turn choices inside <choices>...</choices>, each wrapped in <button>...</button> (concise, concrete, non-repetitive):`,
        ...slotLines,
        ...(note ? [note] : []),
        ...(skills.length ? [
            `When a choice is risky enough to need a skill check, end its text with the one skill it uses in square brackets, like: Slip past the patrol [${skills[0].name}]. Only these skills exist: ${skills.map(s => s.name).join(', ')}. Never write a bonus or a difficulty. Leave safe choices untagged.`,
        ] : []),
        '</CYOA_Instructions>',
    ].join('\n');
}

const HTML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

function decodeEntities(str) {
    return String(str || '').replace(/&(#\d+|#x[0-9a-f]+|[a-z]+\d*);/gi, (m, code) => {
        const key = code.toLowerCase();
        if (key in HTML_ENTITIES) return HTML_ENTITIES[key];
        if (key.startsWith('#x')) return String.fromCodePoint(parseInt(key.slice(2), 16));
        if (key.startsWith('#')) return String.fromCodePoint(parseInt(key.slice(1), 10));
        return m;
    });
}

function cleanChoice(raw) {
    return decodeEntities(String(raw || '').replace(/<[^>]+>/g, ''))
        .replace(/^\s*(?:\d+[.)]|[-*•])\s+/, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Loose comparison key for a choice: tolerant of markdown emphasis, smart quotes,
 * HTML entities, numbering and whitespace that SillyTavern's renderer may change
 * between the raw message text and the rendered DOM.
 */
export function normalizeChoiceText(text) {
    return decodeEntities(String(text || ''))
        .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
        .replace(/[\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/g, '"')
        .replace(/[\u2013\u2014]/g, '-')
        .replace(/[*_~`]/g, '')
        .replace(/^\s*(?:\d+[.)]|[-•])\s+/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

/**
 * Extracts choice strings from an assistant message. Accepts the canonical
 * `<choices><button>..</button></choices>` plus common model deviations:
 * an unclosed `<choices>` block (truncated reply), `<choice>`/`<option>` items,
 * button attributes, and bare `<button>` runs with no `<choices>` wrapper.
 */
export function parseCyoaChoices(text) {
    const s = String(text || '');
    const closed = s.match(/<choices\b[^>]*>([\s\S]*?)<\/choices\s*>/i);
    const open = closed ? null : s.match(/<choices\b[^>]*>([\s\S]*)$/i);
    const inner = closed ? closed[1] : (open ? open[1] : null);

    const itemsFrom = (src) => {
        for (const tag of ['button', 'choice', 'option']) {
            const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}\\s*>`, 'gi');
            const items = [...src.matchAll(re)].map(m => cleanChoice(m[1])).filter(Boolean);
            if (items.length) return items;
        }
        return [];
    };

    if (inner === null) {
        // No <choices> wrapper: accept a run of 2+ <button> items the model emitted bare.
        const bare = [...s.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button\s*>/gi)].map(m => cleanChoice(m[1])).filter(Boolean);
        return bare.length >= 2 ? bare : [];
    }

    const items = itemsFrom(inner);
    if (items.length) return items;

    // Fallback: numbered or bulleted lines inside <choices>
    return inner
        .replace(/```[a-z]*/gi, '')
        .split('\n')
        .map(cleanChoice)
        .filter(Boolean);
}

/**
 * Strips `<choices>...</choices>` from assistant messages older than `keepLastTurns`
 * assistant messages. Returns a new array of shallow-cloned message objects without
 * mutating the input chat array or its message objects.
 */
export function stripOldCyoaFromChat(chatMessages, keepLastTurns = 4) {
    if (!Array.isArray(chatMessages)) return [];
    const keep = Math.max(0, Number(keepLastTurns) || 0);

    const assistantIndices = [];
    chatMessages.forEach((msg, idx) => {
        if (msg && !msg.is_user && msg.role !== 'user') {
            assistantIndices.push(idx);
        }
    });

    const keepSet = new Set(assistantIndices.slice(-keep));
    return chatMessages.map((msg, idx) => {
        if (!msg || keepSet.has(idx)) return msg;
        const field = typeof msg.mes === 'string' ? 'mes' : (typeof msg.content === 'string' ? 'content' : null);
        if (!field || !/<choices\b/i.test(msg[field])) return msg;
        const cleaned = msg[field]
            .replace(/\s*<choices\b[^>]*>[\s\S]*?<\/choices\s*>\s*/gi, '\n')
            .replace(/\s*<choices\b[^>]*>[\s\S]*$/i, '')
            .trim();
        return { ...msg, [field]: cleaned };
    });
}
