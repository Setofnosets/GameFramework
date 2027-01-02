/**
 * Distilled Megumin V11 Opt-In Writing Craft, Story Config, Anti-Slop Ban List & Rule Add-ons.
 * Cleanly decoupled — zero V4-V10 legacy bloat, zero caret-word JB hacks.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { stripDialogueColors } from '../core/entities/dialogue-color.js';

export const STORY_CONFIG_FIELDS = [
    { id: 'pov', label: 'POV', placeholder: 'e.g. third-person limited, first-person' },
    { id: 'pace', label: 'Pace', placeholder: 'e.g. slow burn, steady, brisk' },
    { id: 'tone', label: 'Tone', placeholder: 'e.g. tense, grounded, warm, cynical' },
    { id: 'genre', label: 'Genre', placeholder: 'e.g. Dark Fantasy, Noir Mystery' },
    { id: 'culture', label: 'Culture / Setting', placeholder: 'e.g. late-medieval maritime, cyberpunk' },
    { id: 'era', label: 'Era', placeholder: 'e.g. 1920s, Victorian, Near Future' },
    { id: 'focus', label: 'Focus', placeholder: 'e.g. character drama, intrigue, survival' },
    { id: 'narratorPresence', label: 'Narrator Presence', placeholder: 'e.g. invisible, dry observer, intimate' },
    { id: 'npcSpeechStyle', label: 'NPC Speech Style', placeholder: 'e.g. grounded vernacular, period-appropriate' },
    { id: 'npcDisposition', label: 'NPC Disposition', placeholder: 'e.g. wary, ordinary, warm, cold' },
    { id: 'difficulty', label: 'Difficulty', placeholder: 'e.g. forgiving, realistic, harsh' },
    { id: 'friction', label: 'Friction', placeholder: 'e.g. low, normal, high' },
    { id: 'explicitness', label: 'Explicitness', placeholder: 'e.g. fade to black, moderate, unfiltered' },
    { id: 'length', label: 'Response Length', placeholder: 'e.g. concise 2-3 paragraphs, medium, detailed' },
];

export function buildThinkingCapNudge(cfg) {
    if (!cfg?.writingCraft?.enabled || !cfg?.writingCraft?.addons?.thinkingCap) return '';
    const pov = normalizePov(cfg.writingCraft.storyConfig?.pov);
    const povLine = pov.mode ? `4. Confirm every narration sentence keeps the configured POV (${povLabel(pov)}).` : '';
    return [
        '<Thinking_Cap>',
        'Before writing your response, briefly plan internally:',
        '1. Check physical continuity (location, time, outfits, who is present vs offscreen).',
        '2. Identify each present NPC\'s current mood, agenda, and distinct voice.',
        '3. Choose one concrete sensory beat and a natural stopping point that leaves {{user}} full agency.',
        ...(povLine ? [povLine] : []),
        '</Thinking_Cap>',
    ].join('\n');
}

export function addCustomBannedPhrase(list, phrase) {
    const clean = String(phrase || '').trim();
    const arr = Array.isArray(list) ? [...list] : [];
    if (!clean) return arr;
    if (!arr.some(p => String(p).toLowerCase() === clean.toLowerCase())) {
        arr.push(clean);
    }
    return arr;
}

export function removeCustomBannedPhrase(list, phrase) {
    const target = String(phrase || '').trim().toLowerCase();
    const arr = Array.isArray(list) ? list : [];
    if (!target) return [...arr];
    return arr.filter(p => String(p).trim().toLowerCase() !== target);
}

// ── Narration POV Lock ──────────────────────────────────────────────────────
// A bare "- pov: second person" line in <Story_Config> is weak: it sits at the top of a long
// context and loses to the card's first message and prior replies. The helpers below turn the
// POV setting into an explicit hard rule (static zone), a short per-turn reminder placed right
// before the latest user message (dynamic zone), and a deterministic drift check on the last reply.

/**
 * Normalizes a free-form POV string into a canonical mode.
 * @returns {{ mode: 'first'|'second'|'third'|'custom'|'', variant: string, raw: string }}
 */
export function normalizePov(raw) {
    const text = String(raw || '').trim();
    const s = text.toLowerCase();
    if (!s) return { mode: '', variant: '', raw: '' };
    const variant = /omniscient/.test(s) ? 'omniscient' : /limited|close|tight/.test(s) ? 'limited' : '';
    if (/\b(2nd|second)\b|\byou\b/.test(s)) return { mode: 'second', variant, raw: text };
    if (/\b(1st|first)\b|\bi\s*\/\s*me\b/.test(s)) return { mode: 'first', variant, raw: text };
    if (/\b(3rd|third)\b|omniscient/.test(s)) return { mode: 'third', variant, raw: text };
    return { mode: 'custom', variant: '', raw: text };
}

function povLabel(pov) {
    if (pov.mode === 'second') return 'second person';
    if (pov.mode === 'first') return 'first person';
    if (pov.mode === 'third') return `third person${pov.variant ? ` ${pov.variant}` : ''}`;
    return pov.raw;
}

/** Static-zone hard rule for the configured POV. Returns '' when no POV is set. */
export function buildPovDirective(raw, { userName = '{{user}}' } = {}) {
    const pov = normalizePov(raw);
    if (!pov.mode) return '';
    const u = userName || '{{user}}';
    const lines = [`<Narration_POV mode="${povLabel(pov)}">`];
    lines.push('HARD RULE: this point of view applies to every reply. It overrides the POV of the character card, its example dialogue, the first message, and any earlier replies in this chat.');
    if (pov.mode === 'second') {
        lines.push(`Narrate in second person: ${u}'s character is "you" ("you step inside", "your hands"). In narration, never refer to ${u} by name or as he/she/they.`);
        lines.push('NPCs, places and everything else stay in third person. Quoted NPC dialogue may still use the name naturally.');
    } else if (pov.mode === 'first') {
        lines.push('Narrate in first person (I / me / my) from the viewpoint character\'s perspective. Do not switch to third-person narration of that character.');
    } else if (pov.mode === 'third') {
        lines.push(`Narrate in third person: refer to ${u}'s character by name or pronouns, never as "you" in narration.`);
        if (pov.variant === 'limited') lines.push('Stay limited to one viewpoint character\'s perceptions and thoughts per scene.');
        if (pov.variant === 'omniscient') lines.push('An omniscient narrator may move between characters\' perspectives.');
    } else {
        lines.push(`Follow this point of view exactly: ${pov.raw}`);
    }
    lines.push('If earlier messages used a different point of view, do not imitate them; write this reply in the configured POV.');
    lines.push('</Narration_POV>');
    return lines.join('\n');
}

function stripDialogue(text) {
    return String(text || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/"[^"]*"/g, ' ')
        .replace(/“[^”]*”/g, ' ')
        .replace(/«[^»]*»/g, ' ')
        .replace(/「[^」]*」/g, ' ');
}

function countMatches(text, re) {
    return (String(text).match(re) || []).length;
}

/**
 * Deterministic heuristic: did the narration (dialogue stripped) drift away from the configured POV?
 * Only flags confident cases to avoid nagging the model needlessly.
 * @returns {{ drifted: boolean, detected: string, reason: string }}
 */
export function detectPovDrift(text, raw, { userName = '' } = {}) {
    const none = { drifted: false, detected: '', reason: '' };
    const pov = normalizePov(raw);
    if (!pov.mode || pov.mode === 'custom') return none;
    const narration = stripDialogue(text);
    if (narration.replace(/\s+/g, ' ').trim().length < 120) return none;

    const second = countMatches(narration, /\b(you|your|yours|yourself)\b/gi);
    const first = countMatches(narration, /\b(I|me|my|mine|myself)\b/g);
    const name = String(userName || '').trim();
    const nameHits = name && name !== '{{user}}'
        ? countMatches(narration, new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'))
        : 0;

    if (pov.mode === 'second') {
        if (nameHits >= 2 && nameHits > second) {
            return { drifted: true, detected: 'third', reason: `narration named ${name} ${nameHits}x vs ${second} second-person pronouns` };
        }
        if (second === 0 && first >= 3) {
            return { drifted: true, detected: 'first', reason: 'narration used first person with no "you"' };
        }
        if (second === 0) {
            return { drifted: true, detected: 'third', reason: 'narration contained no second-person pronouns' };
        }
        return none;
    }
    if (pov.mode === 'third') {
        if (second >= 3) return { drifted: true, detected: 'second', reason: `narration used "you" ${second}x` };
        if (first >= 4) return { drifted: true, detected: 'first', reason: `narration used first person ${first}x` };
        return none;
    }
    if (pov.mode === 'first') {
        if (first === 0) return { drifted: true, detected: second >= 3 ? 'second' : 'third', reason: 'narration contained no first-person pronouns' };
        return none;
    }
    return none;
}

/** Short dynamic-zone reminder placed right before the latest user message. */
export function buildPovReminder(raw, { userName = '{{user}}', drift = null } = {}) {
    const pov = normalizePov(raw);
    if (!pov.mode) return '';
    const u = userName || '{{user}}';
    let core;
    if (pov.mode === 'second') core = `Write this reply in second person: "you" is ${u}'s character. Do not narrate ${u} by name or as he/she/they.`;
    else if (pov.mode === 'first') core = 'Write this reply in first person (I / me / my).';
    else if (pov.mode === 'third') core = `Write this reply in third person${pov.variant ? ` ${pov.variant}` : ''}. Do not address ${u} as "you" in narration.`;
    else core = `Write this reply in this point of view: ${pov.raw}.`;
    const fix = drift?.drifted
        ? ` Your previous reply slipped into ${drift.detected} person; return to ${povLabel(pov)} now.`
        : '';
    return `<POV_Lock>${core}${fix}</POV_Lock>`;
}

export const STORY_CONFIG_PRESETS = {
    grimdark: {
        label: 'Grimdark Survival',
        values: {
            genre: 'Dark Fantasy / Survival',
            tone: 'bleak, tense, grounded',
            difficulty: 'harsh',
            friction: 'high',
            npcDisposition: 'wary',
            pace: 'slow burn',
        },
    },
    cozy: {
        label: 'Cozy Slice of Life',
        values: {
            genre: 'Slice of Life',
            tone: 'warm, relaxed, character-driven',
            difficulty: 'forgiving',
            friction: 'low',
            npcDisposition: 'warm',
            pace: 'slow burn',
        },
    },
    noir: {
        label: 'Noir Mystery',
        values: {
            genre: 'Noir Detective Mystery',
            tone: 'cynical, atmospheric, sharp',
            difficulty: 'realistic',
            friction: 'normal',
            npcDisposition: 'wary',
            pace: 'steady',
        },
    },
    horror: {
        label: 'Slow Dread Horror',
        values: {
            genre: 'Psychological Horror',
            tone: 'unsettling, creeping dread',
            difficulty: 'harsh',
            friction: 'high',
            npcDisposition: 'cold',
            pace: 'slow burn',
        },
    },
    romance: {
        label: 'Slow Burn Romance',
        values: {
            genre: 'Romance / Drama',
            tone: 'intimate, emotionally nuanced',
            difficulty: 'realistic',
            friction: 'normal',
            npcDisposition: 'ordinary',
            pace: 'slow burn',
        },
    },
};

export const WRITING_STYLES = {
    none: { label: 'None (Use Preset Default)', prompt: '' },
    cinematic: {
        label: 'Cinematic & Grounded',
        prompt: 'Write with crisp visual blocking, concrete sensory detail, and natural pacing. Show emotion through posture, timing, and subtext rather than summary.',
    },
    literary: {
        label: 'Literary & Atmospheric',
        prompt: 'Favor evocative imagery, interior texture, and rhythmic sentence variation while keeping character actions clear and legible.',
    },
    punchy: {
        label: 'Punchy & Dialogue-Forward',
        prompt: 'Keep narration lean and kinetic. Let sharp, character-distinct dialogue carry the scene with minimal filler.',
    },
    clinical: {
        label: 'Dry & Observational',
        prompt: 'Use restrained, understated prose. Avoid melodrama; let stark facts and quiet moments carry the weight.',
    },
};

export const SHORT_BAN_LIST = [
    'shivers down my spine',
    'a testament to',
    'couldn\'t help but',
    'let out a breath I didn\'t know I was holding',
    'eyes widened',
    'smirked',
    'ministration',
    'ozone',
    'pang of',
    'dance of',
];

export const FULL_BAN_LIST = [
    ...SHORT_BAN_LIST,
    'a wave of',
    'a symphony of',
    'sent a jolt',
    'knuckles turned white',
    'barked out a laugh',
    'the air crackled',
    'unspoken promise',
    'predatory grace',
    'like a moth to a flame',
    'chuckle reverberated',
    'darkened with desire',
    'time seemed to stop',
];

/**
 * Deterministic chat repetition scanner: finds overused 3-word and 4-word phrases across assistant messages.
 */
export function scanChatSlop(messages, topN = 10) {
    const counts = new Map();
    const texts = (messages || [])
        .filter(m => m && !m.is_user && typeof m.mes === 'string')
        .map(m => stripDialogueColors(m.mes).toLowerCase().replace(/[^a-z'\s]/g, ' '));

    for (const t of texts) {
        const words = t.split(/\s+/).filter(Boolean);
        const seenInMsg = new Set();
        for (let n = 3; n <= 4; n++) {
            for (let i = 0; i <= words.length - n; i++) {
                const gram = words.slice(i, i + n).join(' ');
                if (gram.length < 12 || seenInMsg.has(gram)) continue;
                seenInMsg.add(gram);
                counts.set(gram, (counts.get(gram) || 0) + 1);
            }
        }
    }

    return [...counts.entries()]
        .filter(([, count]) => count >= 2)
        .sort((a, b) => b[1] - a[1])
        .slice(0, topN)
        .map(([phrase, count]) => ({ phrase, count }));
}

export const writingCraftModule = {
    id: 'writingCraft',
    label: 'Writing Craft & Rules',

    projectStatic(wcConfig = {}, { userName = '{{user}}' } = {}) {
        if (!wcConfig.enabled) return '';
        const sections = [];

        // 0. Narration POV as a dedicated hard rule (not a bare key/value line)
        const sc = wcConfig.storyConfig || {};
        const povDirective = buildPovDirective(sc.pov, { userName });
        if (povDirective) sections.push(povDirective);

        // 1. Story Config
        const scLines = Object.entries(sc)
            .filter(([k, v]) => k !== 'pov' && typeof v === 'string' && v.trim())
            .map(([k, v]) => `- ${k}: ${v.trim()}`);
        if (scLines.length) {
            sections.push(`<Story_Config>\n${scLines.join('\n')}\n</Story_Config>`);
        }

        // 2. Writing Style & D/N Ratio
        const styleParts = [];
        const styleDef = WRITING_STYLES[wcConfig.styleId];
        if (styleDef?.prompt) styleParts.push(styleDef.prompt);
        if (wcConfig.customStyle?.trim()) styleParts.push(wcConfig.customStyle.trim());
        if (wcConfig.dnRatio && wcConfig.dnRatio !== 'balanced') {
            styleParts.push(`Dialogue/Narration balance: ${wcConfig.dnRatio}.`);
        }
        if (styleParts.length) {
            sections.push(`<Writing_Style>\n${styleParts.join('\n')}\n</Writing_Style>`);
        }

        // 3. Rule Add-ons
        const addons = wcConfig.addons || {};
        const rules = [];
        if (addons.strictUserAgency) {
            rules.push('Never write dialogue, decisions, or internal thoughts for {{user}}; stop when {{user}} would act or respond.');
        }
        if (addons.noPlotArmor) {
            rules.push('No plot armor: dangerous choices carry genuine, lasting consequences including severe injury or death.');
        }
        if (addons.immersiveHtml) {
            rules.push('When showing in-world documents, texts, or screens, you may render compact semantic HTML with inline styles (<25 lines).');
        }
        if (rules.length) {
            sections.push(`<Narrative_Rules>\n${rules.map(r => `- ${r}`).join('\n')}\n</Narrative_Rules>`);
        }

        // 4. Anti-Slop Ban List
        const banned = [];
        if (wcConfig.banListMode === 'short') banned.push(...SHORT_BAN_LIST);
        if (wcConfig.banListMode === 'full') banned.push(...FULL_BAN_LIST);
        for (const p of wcConfig.customBannedPhrases || []) {
            if (String(p || '').trim()) banned.push(String(p).trim());
        }
        if (banned.length) {
            const unique = [...new Set(banned)];
            sections.push(`<Banned_Phrases>Avoid these overused clichés/phrases: ${unique.join('; ')}.</Banned_Phrases>`);
        }

        return sections.join('\n\n');
    },
};
