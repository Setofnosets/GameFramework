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

export function buildCyoaDirective(cyoaConfig = {}) {
    const slots = Array.isArray(cyoaConfig.slots) && cyoaConfig.slots.length
        ? cyoaConfig.slots
        : [
            { type: 'NORMAL', label: 'Direct Action' },
            { type: 'NORMAL', label: 'Dialogue / Social' },
            { type: 'NARRATIVE', label: 'Cautious / Investigative' },
            { type: 'NARRATIVE', label: 'Bold / Unexpected' },
        ];

    const slotLines = slots.map((s, i) => {
        const tag = s.type === 'PREFIX' && s.prefix ? `Start with "${s.prefix}"` : s.label || s.type;
        return `${i + 1}. [${s.type}] ${tag}`;
    });

    return [
        '<CYOA_Instructions>',
        `At the very end of your narrative reply, append exactly ${slots.length} distinct, actionable next-turn choices inside <choices>...</choices>, each wrapped in <button>...</button> (concise, concrete, non-repetitive):`,
        ...slotLines,
        '</CYOA_Instructions>',
    ].join('\n');
}

/**
 * Extracts choice strings from `<choices>...</choices>` in an assistant message.
 */
export function parseCyoaChoices(text) {
    const s = String(text || '');
    const block = s.match(/<choices>([\s\S]*?)<\/choices>/i);
    if (!block) return [];
    const inner = block[1];
    const buttons = [...inner.matchAll(/<button>([\s\S]*?)<\/button>/gi)]
        .map(m => m[1].trim())
        .filter(Boolean);
    if (buttons.length) return buttons;

    // Fallback: numbered or bulleted lines inside <choices>
    return inner
        .split('\n')
        .map(line => line.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim())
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
        if (!field || !/<choices>/i.test(msg[field])) return msg;
        const cleaned = msg[field].replace(/\s*<choices>[\s\S]*?<\/choices>\s*/gi, '\n').trim();
        return { ...msg, [field]: cleaned };
    });
}
