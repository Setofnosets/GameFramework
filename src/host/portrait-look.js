/**
 * Reads a character's portrait with a vision model and blends it into their written appearance.
 * A failure never blocks an import: the fields come back unchanged with the reason.
 */

import { sendLlmRequest } from './st.js';
import { fetchPortraitAsDataUrl, downscaleDataUrl } from './character-library.js';
import { buildPortraitLookMessages, parsePortraitLook } from '../core/entities/portrait-look.js';

/** Longest side sent to the model: enough for eye colour and markings without a huge request. */
const MAX_SIDE = 1024;

/** Settings for a portrait read, or null when the toggle is off. `fallbackProfileId` is the caller's own worker. */
export function portraitOptions(cfg, on, fallbackProfileId = '') {
    if (!on) return null;
    return {
        profileId: cfg?.workers?.overrides?.portraitReader || fallbackProfileId || cfg?.workers?.defaultClerkProfileId || '',
        maxTokens: Math.max(2000, Number(cfg?.workers?.maxTokens) || 0),
    };
}

/**
 * Returns { fields, portraitLook: { used, error } }; `fields` is a copy with appearance and imageTags
 * rewritten when the picture could be used. `log(label, messages)` gets the prompt without the picture data.
 */
export async function applyPortraitLook(fields, { src = '', sourceText = '', maxChars = 700, profileId = '', maxTokens = 2000, signal = null, log = null } = {}) {
    const fail = (error) => ({ fields: { ...fields }, portraitLook: { used: false, error } });
    if (!src) return fail('this character has no picture');
    try {
        const full = await fetchPortraitAsDataUrl(src);
        if (!full) return fail('the picture could not be loaded');
        const imageUrl = await downscaleDataUrl(full, MAX_SIDE, { background: '#fff' });
        const messages = buildPortraitLookMessages({ name: fields.name, appearance: fields.appearance, imageTags: fields.imageTags, imageUrl, sourceText, maxChars });
        log?.(`portrait_look (${fields.name || 'character'})`, messages.map(m => (Array.isArray(m.content)
            ? { ...m, content: m.content.map(p => (p.type === 'text' ? p.text : '[portrait image]')).join('\n\n') }
            : m)));
        const look = parsePortraitLook(await sendLlmRequest({ profileId, maxTokens, messages, signal }));
        if (!look.ok) return fail(look.error);
        return {
            fields: { ...fields, appearance: look.appearance, imageTags: look.imageTags || fields.imageTags || '' },
            portraitLook: { used: true, error: null },
        };
    } catch (err) {
        if (err?.name === 'AbortError') throw err;
        return fail(String(err?.cause?.message || err?.message || err));
    }
}

/** One sentence for a status line; '' when the portrait was not asked for. */
export function portraitLookNote(look) {
    if (!look) return '';
    return look.used ? ' Appearance uses the portrait.' : ` Portrait not used: ${look.error}.`;
}
