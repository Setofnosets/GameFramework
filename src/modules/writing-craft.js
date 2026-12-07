/**
 * Distilled Megumin V11 Opt-In Writing Craft, Story Config, Anti-Slop Ban List & Rule Add-ons.
 * Cleanly decoupled — zero V4-V10 legacy bloat, zero caret-word JB hacks.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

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
    return [
        '<Thinking_Cap>',
        'Before writing your response, briefly plan internally:',
        '1. Check physical continuity (location, time, outfits, who is present vs offscreen).',
        '2. Identify each present NPC\'s current mood, agenda, and distinct voice.',
        '3. Choose one concrete sensory beat and a natural stopping point that leaves {{user}} full agency.',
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
        .map(m => m.mes.toLowerCase().replace(/[^a-z'\s]/g, ' '));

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

    projectStatic(wcConfig = {}) {
        if (!wcConfig.enabled) return '';
        const sections = [];

        // 1. Story Config
        const sc = wcConfig.storyConfig || {};
        const scLines = Object.entries(sc)
            .filter(([, v]) => typeof v === 'string' && v.trim())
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
