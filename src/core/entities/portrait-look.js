/**
 * Portrait as an appearance reference: prompt and reply handling (pure).
 * One vision call gets the character's picture plus what is already written about them, and returns
 * a single blended appearance. Written facts win; the picture fills what the text leaves open.
 */

import { parseClerkResponse } from '../../modules/clerk-protocol.js';

const clip = (s, n) => String(s || '').trim().slice(0, n);

/** Where the full-size picture of a Creator / card-generator source lives ('' when it has none). */
export function portraitSrcForSource(sourceType, data = {}) {
    if (sourceType === 'library') return String(data?.portrait || '');
    const file = sourceType === 'st_persona' ? data?.avatarId : data?.avatar;
    if (!file || file === 'none') return '';
    return `/${sourceType === 'st_persona' ? 'User%20Avatars' : 'characters'}/${encodeURIComponent(file)}`;
}

export function buildPortraitLookMessages({ name = '', imageUrl = '', appearance = '', imageTags = '', sourceText = '', maxChars = 700 } = {}) {
    const system = [
        'You write the "appearance" field of a fictional roleplay character from their PICTURE and their WRITTEN description.',
        'Written facts always win: where the text and the picture disagree, keep the text. Keep every distinctive written detail about their looks, and use the picture to add what the text leaves out (hair, eyes, skin, build, marks, non-human features, clothing, accessories).',
        'Describe only what the text states or the picture clearly shows. Do not guess at age, personality or backstory from the picture.',
        'Write about the character, not the image: no art style, pose, framing, lighting, background, text or watermarks.',
        'If the picture shows several people, describe the one the text fits.',
        `appearance = plain prose, at most ${maxChars} characters. imageTags = short comma-separated visual tags that match it.`,
        'picture = "ok" when you used the picture; "none" when you cannot see any picture; "unclear" when it does not show this character (placeholder, logo, scenery, or you cannot tell which person it is).',
        'Return ONLY valid JSON: { "picture": "ok", "appearance": "", "imageTags": "" }',
    ].join('\n');
    const text = [
        `Character: ${name || 'Unnamed'}`,
        `WRITTEN APPEARANCE:\n${clip(appearance, 3000) || '(none)'}`,
        imageTags ? `WRITTEN IMAGE TAGS: ${clip(imageTags, 600)}` : '',
        sourceText ? `OTHER WRITTEN TEXT (only for facts about their looks):\n${clip(sourceText, 6000)}` : '',
    ].filter(Boolean).join('\n\n');
    return [
        { role: 'system', content: system },
        { role: 'user', content: [{ type: 'text', text }, { type: 'image_url', image_url: { url: imageUrl } }] },
    ];
}

/** Returns { ok, appearance, imageTags, error }. */
export function parsePortraitLook(raw) {
    const fail = (error) => ({ ok: false, appearance: '', imageTags: '', error });
    const parsed = parseClerkResponse(raw);
    if (!parsed.ok) return fail('the AI gave no usable reply');
    const u = parsed.updates;
    const picture = String(u.picture ?? '').trim().toLowerCase();
    if (picture === 'none') return fail('the model did not receive the picture; choose a model that can read images for Portrait Reader in Settings');
    if (picture === 'unclear') return fail('the picture does not clearly show this character');
    const str = (v) => (Array.isArray(v) ? v.join(', ') : (typeof v === 'string' ? v : '')).trim();
    const appearance = str(u.appearance);
    // Without the explicit "ok" a model that never saw the picture could pass off an invention.
    if (picture !== 'ok' || !appearance) return fail('the AI gave no usable reply');
    return { ok: true, appearance, imageTags: str(u.imageTags), error: null };
}
