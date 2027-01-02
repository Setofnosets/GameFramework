/**
 * Dialogue colors: every saved NPC speaks in their own color, so crowded scenes stay readable.
 *
 * A record's `dialogueColor` is '#rrggbb', 'none' (never color this one) or '' (not picked yet).
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

export const NO_DIALOGUE_COLOR = 'none';

/** Readable on dark chat themes and far enough apart to tell at a glance. */
export const DIALOGUE_PALETTE = [
    '#ff8a80', '#4fc3f7', '#ffd54f', '#81c784', '#ce93d8', '#ffab66', '#4dd0c4', '#f48fb1',
    '#9fa8ff', '#c5e17a', '#d7a98c', '#90caf9', '#b388ff', '#5fe39a', '#ff79c6', '#c9b458',
];

export function dialogueColorsOn(config) {
    return config?.npcs?.dialogueColors !== false;
}

/** '#rrggbb' for any usual way to write a hex color, 'none', or '' when it is neither. */
export function normalizeDialogueColor(value) {
    const s = String(value ?? '').trim().toLowerCase();
    if (s === NO_DIALOGUE_COLOR) return s;
    const hex = s.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/)?.[1];
    if (!hex) return '';
    return `#${hex.length === 3 ? [...hex].map(c => c + c).join('') : hex}`;
}

function hashName(name) {
    let h = 0;
    for (const c of String(name || '').toLowerCase()) h = (h * 31 + c.codePointAt(0)) >>> 0;
    return h;
}

function hslToHex(h, s, l) {
    const f = (n) => {
        const k = (n + h / 30) % 12;
        const v = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
        return Math.round(v * 255).toString(16).padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
}

/** A free color for this name. The same name starts from the same color in every chat. */
export function pickDialogueColor(name, used = new Set()) {
    const start = hashName(name);
    for (let i = 0; i < DIALOGUE_PALETTE.length; i++) {
        const c = DIALOGUE_PALETTE[(start + i) % DIALOGUE_PALETTE.length];
        if (!used.has(c)) return c;
    }
    // Palette used up: walk the color wheel in golden-angle steps.
    for (let i = 0; i < 360; i++) {
        const c = hslToHex((start + i * 137.508) % 360, 0.7, [0.72, 0.62, 0.8][i % 3]);
        if (!used.has(c)) return c;
    }
    return DIALOGUE_PALETTE[start % DIALOGUE_PALETTE.length];
}

/** Color (or 'none') of every record, including a pick for records that have none stored yet. */
export function resolveDialogueColors(records = {}) {
    const out = {};
    const entries = Object.entries(records || {}).filter(([, r]) => r);
    for (const [key, rec] of entries) out[key] = normalizeDialogueColor(rec.dialogueColor);
    const used = new Set(Object.values(out));
    for (const [key, rec] of entries) {
        if (out[key]) continue;
        out[key] = pickDialogueColor(rec.name, used);
        used.add(out[key]);
    }
    return out;
}

/** Stores a color on every record that has none (mutates `records`). */
export function fillDialogueColors(records = {}) {
    for (const [key, color] of Object.entries(resolveDialogueColors(records))) records[key].dialogueColor = color;
}

/** Drops a newcomer's color when somebody in the bank already speaks in it, so a free one gets picked. */
export function dropTakenColor(rec, records = {}) {
    if (rec.dialogueColor === NO_DIALOGUE_COLOR) return rec;
    if (Object.values(records).some(r => r !== rec && normalizeDialogueColor(r?.dialogueColor) === rec.dialogueColor)) rec.dialogueColor = '';
    return rec;
}

/** Narrator instructions for the given [{ name, color }] list; '' when nobody has a color. */
export function buildDialogueColorDirective(people = []) {
    const list = people.filter(p => p?.name && p.color && p.color !== NO_DIALOGUE_COLOR);
    if (!list.length) return '';
    return [
        '<Dialogue_Colors>',
        `Write every spoken line of these characters in their own color, with the quotation marks inside the tag, like: <font color="${list[0].color}">"Spoken words."</font>`,
        ...list.map(p => `- ${p.name}: ${p.color}`),
        'Color only the quoted speech. Never color narration, actions, the player, anyone not listed, or text inside <choices>. This tag is allowed in the prose and is needed even when earlier replies lack it.',
        '</Dialogue_Colors>',
    ].join('\n');
}

/** Story text without the color tags, for everything that reads the chat instead of showing it. */
export function stripDialogueColors(text) {
    return String(text ?? '').replace(/<\/?font\b[^>]*>/gi, '');
}
