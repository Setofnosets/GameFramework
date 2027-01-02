/**
 * Pure Global Character Library Core — role-agnostic Identity Cards + optional Build Snapshots,
 * Combat-Multihog .mnpc.json & GameFramework .gfchar.json import/export, and converters.
 * Zero DOM / SillyTavern dependencies.
 */

import { normalizeDialogueColor } from './dialogue-color.js';
import { deepClone } from '../store/json-patch.js';
import { getRuleset } from '../rulesets/rulesets.js';
import { normalizeCardSectionsData } from './card-sections.js';
import { normalizeCardOverrides } from './card-profiles.js';
import { normalizeCharacterTrackers } from '../../modules/character-trackers.js';

/** The character's own trackers and start values travel with a library character (only when set). */
function trackerData(src = {}) {
    const trackers = normalizeCharacterTrackers(src?.trackers);
    return trackers.length ? { trackers } : {};
}

/** Card profile overrides + custom resource pools travel with a library character (only when set). */
function cardProfileData(src = {}) {
    const ov = normalizeCardOverrides(src?.cardOverrides);
    const pools = src?.customPools && typeof src.customPools === 'object' && !Array.isArray(src.customPools) && Object.keys(src.customPools).length
        ? deepClone(src.customPools)
        : null;
    return { ...(ov ? { cardOverrides: ov } : {}), ...(pools ? { customPools: pools } : {}) };
}

/** Copies a card's section values + one-off section definitions (deep, normalized). */
function sectionData(src = {}) {
    return deepClone(normalizeCardSectionsData(src || {}));
}

export const GF_CHAR_FORMAT = 'gameframework-char-v1';
export const GF_CHAR_PACK_FORMAT = 'gameframework-char-pack-v1';
export const MULTIHOG_NPC_FORMAT = 'multihog-npc';
export const MULTIHOG_NPC_PACK_FORMAT = 'multihog-npc-pack';

export function slugifyCharacterName(name) {
    return String(name || 'character')
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 60) || 'character';
}

function newCharId() {
    return `gfc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function sanitizePortraitRef(url) {
    const s = String(url || '').trim();
    if (!s) return '';
    if (/^(https?:\/\/|\/|data:image\/)/i.test(s)) return s;
    return '';
}

export function normalizeBuildSnapshot(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const level = Math.max(1, Math.min(20, Number(raw.level) || 1));
    return {
        rulesetId: String(raw.rulesetId || 'dnd_lite'),
        className: String(raw.className || 'Adventurer').trim(),
        classId: String(raw.classId || slugifyCharacterName(raw.className || 'adventurer')),
        raceName: String(raw.raceName || raw.species || '').trim(),
        level,
        hp: Number(raw.hp ?? raw.maxHp ?? (20 + level * 8)),
        maxHp: Number(raw.maxHp ?? raw.hp ?? (20 + level * 8)),
        willpower: Number(raw.willpower ?? raw.maxWillpower ?? (14 + level * 4)),
        maxWillpower: Number(raw.maxWillpower ?? raw.willpower ?? (14 + level * 4)),
        ac: Number(raw.ac ?? 13),
        atkBonus: Number(raw.atkBonus ?? 4),
        damage: String(raw.damage || '1d8+3'),
        attributes: raw.attributes && typeof raw.attributes === 'object' ? deepClone(raw.attributes) : {},
        saves: raw.saves && typeof raw.saves === 'object' ? deepClone(raw.saves) : {},
        skills: Array.isArray(raw.skills) ? deepClone(raw.skills) : [],
        traits: Array.isArray(raw.traits) ? deepClone(raw.traits) : [],
        abilities: Array.isArray(raw.abilities) ? deepClone(raw.abilities) : [],
        cantrips: Array.isArray(raw.cantrips) ? deepClone(raw.cantrips) : [],
        spellSlots: raw.spellSlots && typeof raw.spellSlots === 'object' ? deepClone(raw.spellSlots) : {},
        gear: Array.isArray(raw.gear) ? deepClone(raw.gear) : [],
        ...(raw.progression && typeof raw.progression === 'object' ? { progression: deepClone(raw.progression) } : {}),
    };
}

/**
 * Creates a clean, role-agnostic Global Character Library record.
 * Strips campaign-specific fields (readOnPc, agenda, innerCircle, bonds, statuses, xp).
 */
export function createLibraryCharacterRecord(input = {}) {
    const now = Date.now();
    const name = String(input.name || 'Unnamed Character').trim() || 'Unnamed Character';
    return {
        id: String(input.id || newCharId()),
        name,
        aliases: Array.isArray(input.aliases) ? [...new Set(input.aliases.map(a => String(a).trim()).filter(Boolean))] : [],
        species: String(input.species || input.raceName || '').trim(),
        age: String(input.age || '').trim(),
        sex: String(input.sex || '').trim(),
        gender: String(input.gender || '').trim(),
        orientation: String(input.orientation || '').trim(),
        role: String(input.role || '').trim(),
        whereToFind: String(input.whereToFind || '').trim(),
        appearance: String(input.appearance || '').trim(),
        imageTags: String(input.imageTags || '').trim(),
        voice: String(input.voice || '').trim(),
        background: String(input.background || input.bio || '').trim(),
        personality: String(input.personality || '').trim(),
        alignment: String(input.alignment || '').trim(),
        secrets: Array.isArray(input.secrets) ? input.secrets.map(String).filter(Boolean) : [],
        canonLock: Array.isArray(input.canonLock) ? input.canonLock.map(String).filter(Boolean) : [],
        portrait: sanitizePortraitRef(input.portrait || input.portraitPath || ''),
        dialogueColor: normalizeDialogueColor(input.dialogueColor),
        tags: Array.isArray(input.tags) ? [...new Set(input.tags.map(t => String(t).trim()).filter(Boolean))] : [],
        notes: String(input.notes || '').trim(),
        exampleLines: Array.isArray(input.exampleLines) ? input.exampleLines.map(String).filter(Boolean).slice(0, 5) : [],
        sourceCard: input.sourceCard && typeof input.sourceCard === 'object' && (input.sourceCard.avatar || input.sourceCard.name)
            ? {
                avatar: input.sourceCard.avatar && input.sourceCard.avatar !== 'none' ? String(input.sourceCard.avatar) : '',
                name: String(input.sourceCard.name || ''),
                fingerprint: String(input.sourceCard.fingerprint || ''),
            }
            : null,
        sourceText: String(input.sourceText || ''),
        buildSnapshot: input.buildSnapshot ? normalizeBuildSnapshot(input.buildSnapshot) : null,
        ...sectionData(input),
        ...cardProfileData(input),
        ...trackerData(input),
        createdAt: Number(input.createdAt || now),
        updatedAt: now,
    };
}

/** Strips campaign-specific NPC state (readOnPc, agenda, innerCircle, history, lastSeenSeq). */
export function extractIdentityFromNpc(npcRecord = {}) {
    return createLibraryCharacterRecord({
        name: npcRecord.name,
        aliases: npcRecord.aliases,
        species: npcRecord.species || '',
        age: npcRecord.age,
        sex: npcRecord.sex,
        gender: npcRecord.gender,
        orientation: npcRecord.orientation,
        role: npcRecord.role,
        whereToFind: npcRecord.whereToFind,
        appearance: npcRecord.appearance,
        imageTags: npcRecord.imageTags,
        voice: npcRecord.voice,
        background: npcRecord.background,
        personality: npcRecord.personality,
        alignment: npcRecord.alignment || '',
        secrets: npcRecord.secrets,
        canonLock: npcRecord.canonLock,
        notes: npcRecord.notes || '',
        exampleLines: npcRecord.exampleLines || [],
        portrait: npcRecord.portrait,
        dialogueColor: npcRecord.dialogueColor,
        sections: npcRecord.sections,
        customSections: npcRecord.customSections,
        buildSnapshot: null,
    });
}

/** Extracts a library record from rpgSheet.pc or rpgSheet.party[key] with optional buildSnapshot. */
export function extractCharacterFromSheetUnit(unit = {}, {
    includeBuildSnapshot = true,
    rulesetId = 'dnd_lite',
    classState = null,
} = {}) {
    const species = String(unit.species || classState?.raceName || '').trim();
    const className = String(unit.className || classState?.activeClassName || 'Adventurer').trim();
    const buildSnapshot = includeBuildSnapshot
        ? normalizeBuildSnapshot({
            rulesetId,
            className,
            classId: unit.classId || slugifyCharacterName(className),
            raceName: species,
            level: unit.level || 1,
            hp: unit.maxHp ?? unit.hp,
            maxHp: unit.maxHp ?? unit.hp,
            willpower: unit.maxWillpower ?? unit.willpower,
            maxWillpower: unit.maxWillpower ?? unit.willpower,
            ac: unit.ac,
            atkBonus: unit.atkBonus,
            damage: unit.damage,
            attributes: unit.attributes,
            saves: unit.saves,
            skills: unit.skills,
            traits: unit.traits,
            abilities: unit.abilities,
            cantrips: unit.cantrips,
            spellSlots: unit.spellSlots,
            gear: unit.gear,
            progression: unit.progression,
        })
        : null;

    return createLibraryCharacterRecord({
        id: unit.libraryId || undefined,
        name: unit.name || 'Hero',
        species,
        age: unit.age || '',
        sex: unit.sex || '',
        gender: unit.gender || '',
        orientation: unit.orientation || '',
        role: className,
        appearance: unit.appearance || '',
        imageTags: unit.imageTags || '',
        voice: unit.voice || '',
        background: unit.bio || unit.background || '',
        personality: unit.personality || '',
        portrait: unit.portrait || '',
        sections: unit.sections,
        customSections: unit.customSections,
        cardOverrides: unit.cardOverrides,
        customPools: unit.customPools,
        trackers: unit.trackers,
        buildSnapshot,
    });
}

export function libraryRecordToNpcRecord(libRec = {}) {
    return {
        name: libRec.name || 'Unnamed NPC',
        aliases: Array.isArray(libRec.aliases) ? [...libRec.aliases] : [],
        age: libRec.age || '',
        sex: libRec.sex || '',
        gender: libRec.gender || '',
        orientation: libRec.orientation || '',
        role: libRec.role || libRec.buildSnapshot?.className || '',
        whereToFind: libRec.whereToFind || '',
        appearance: libRec.appearance || '',
        imageTags: libRec.imageTags || '',
        voice: libRec.voice || '',
        background: libRec.background || '',
        innerCircle: [],
        personality: libRec.personality || '',
        readOnPc: '',
        agenda: '',
        secrets: Array.isArray(libRec.secrets) ? [...libRec.secrets] : [],
        canonLock: Array.isArray(libRec.canonLock) ? [...libRec.canonLock] : [],
        species: libRec.species || '',
        alignment: libRec.alignment || '',
        notes: libRec.notes || '',
        exampleLines: Array.isArray(libRec.exampleLines) ? [...libRec.exampleLines] : [],
        sourceCard: libRec.sourceCard ? { ...libRec.sourceCard, libraryId: libRec.id || '' } : null,
        portrait: sanitizePortraitRef(libRec.portrait),
        dialogueColor: normalizeDialogueColor(libRec.dialogueColor),
        ...sectionData(libRec),
    };
}

export function libraryRecordToSheetUnit(libRec = {}, { schema = null, levelOverride = null, useSnapshot = true } = {}) {
    const sc = schema || getRuleset('dnd_lite');
    const snap = useSnapshot && libRec.buildSnapshot ? libRec.buildSnapshot : null;
    const level = Math.max(1, Math.min(20, Number(levelOverride ?? snap?.level ?? 1) || 1));
    const bonus = Math.floor((level - 1) / 2);

    const attributes = {};
    for (const a of sc.attributes || []) {
        const id = typeof a === 'string' ? a : a.id;
        const snapVal = snap?.attributes?.[id] ?? snap?.attributes?.[id.toUpperCase()];
        attributes[id] = snapVal != null ? Number(snapVal) : (typeof a === 'object' ? Number(a.default ?? 10) + bonus : 10 + bonus);
    }
    const saves = {};
    for (const s of sc.saves || []) {
        const id = typeof s === 'string' ? s : s.id;
        saves[id] = snap?.saves?.[id] != null ? Number(snap.saves[id]) : (2 + Math.floor(bonus / 2));
    }

    const maxHp = snap?.maxHp ?? (20 + level * 8);
    const maxWillpower = snap?.maxWillpower ?? (14 + level * 4);
    const className = snap?.className || libRec.role || 'Adventurer';

    return {
        name: libRec.name || 'Hero',
        species: libRec.species || snap?.raceName || '',
        classId: snap?.classId || slugifyCharacterName(className),
        className,
        level,
        hp: maxHp,
        maxHp,
        willpower: maxWillpower,
        maxWillpower,
        ac: snap?.ac ?? (12 + Math.floor(bonus / 2)),
        atkBonus: snap?.atkBonus ?? (3 + bonus),
        damage: snap?.damage || '1d8+2',
        attributes,
        saves,
        skills: Array.isArray(snap?.skills) && snap.skills.length ? deepClone(snap.skills) : (sc.skills || ['Athletics', 'Perception', 'Persuasion']).slice(0, 4).map(sk => ({ name: sk, statId: '', bonus: 2 })),
        traits: Array.isArray(snap?.traits) && snap.traits.length ? deepClone(snap.traits) : [],
        abilities: Array.isArray(snap?.abilities) && snap.abilities.length ? deepClone(snap.abilities) : [],
        cantrips: Array.isArray(snap?.cantrips) ? deepClone(snap.cantrips) : [],
        spellSlots: snap?.spellSlots ? deepClone(snap.spellSlots) : {},
        gear: Array.isArray(snap?.gear) ? deepClone(snap.gear) : [],
        ...(snap?.progression ? { progression: deepClone(snap.progression) } : {}),
        age: libRec.age || '',
        sex: libRec.sex || '',
        gender: libRec.gender || '',
        orientation: libRec.orientation || '',
        appearance: libRec.appearance || '',
        personality: libRec.personality || '',
        bio: libRec.background || '',
        voice: libRec.voice || '',
        imageTags: libRec.imageTags || '',
        portrait: sanitizePortraitRef(libRec.portrait),
        libraryId: libRec.id || '',
        ...sectionData(libRec),
        ...cardProfileData(libRec),
        ...trackerData(libRec),
    };
}

export function stCardToDraftInput(card = {}) {
    const name = String(card.name || card.data?.name || 'Unnamed').trim();
    const replaceChar = (s) => String(s || '').replace(/\{\{char\}\}/gi, name).trim();
    const desc = replaceChar(card.description || card.data?.description || '');
    const pers = replaceChar(card.personality || card.data?.personality || '');
    const portrait = card.avatar && card.avatar !== 'none'
        ? `/characters/${encodeURIComponent(card.avatar)}`
        : '';
    return {
        name,
        background: desc,
        personality: pers,
        appearance: '',
        portrait,
        sourceLabel: `SillyTavern Card (${name})`,
    };
}

export function stPersonaToDraftInput(persona = {}) {
    const name = String(persona.name || 'My Character').trim();
    const desc = String(persona.description || '').trim();
    return {
        name,
        background: desc,
        personality: '',
        appearance: '',
        portrait: '',
        sourceLabel: `SillyTavern Persona (${name})`,
        fromStPersona: true,
    };
}

// ── Combat-Multihog .mnpc.json [CORE] Parser ────────────────────────────────

export function parseMultihogCoreText(content = '') {
    let text = String(content || '');
    const coreMatch = text.match(/\[CORE\]([\s\S]*?)\[\/CORE\]/i);
    if (coreMatch) text = coreMatch[1];
    text = text
        .replace(/^\s*Friendship\/Rapport:.*$/gim, '')
        .replace(/^\s*Affection\/Interest:.*$/gim, '')
        .trim();

    const fields = {
        species: '',
        age: '',
        sex: '',
        gender: '',
        orientation: '',
        role: '',
        appearance: '',
        personality: '',
        background: '',
        voice: '',
        imageTags: '',
        secrets: [],
        sections: {},
    };
    // Headers that map onto built-in card sections (stored in fields.sections as lists).
    const cardSectionMap = {
        likes: 'likes', loves: 'likes',
        dislikes: 'dislikes', hates: 'dislikes',
        strengths: 'strengths',
        flaws: 'flaws', weaknesses: 'flaws', weakness: 'flaws',
        fears: 'fears',
        goals: 'goals', motivations: 'goals', motivation: 'goals',
        abilities: 'talents', talents: 'talents', skills: 'talents',
        preferences: 'preferences', habits: 'preferences', kinks: 'preferences',
    };
    const sectionMap = {
        species: 'species', race: 'species',
        age: 'age',
        gender: 'gender', 'gender identity': 'gender', sex: 'sex',
        orientation: 'orientation', 'sexual orientation': 'orientation',
        role: 'role', occupation: 'role', class: 'role',
        appearance: 'appearance', body: 'appearance', look: 'appearance',
        personality: 'personality', demeanor: 'personality',
        background: 'background', history: 'background', bio: 'background',
        voice: 'voice', speech: 'voice',
        'image tags': 'imageTags', tags: 'imageTags',
        secrets: 'secrets', secret: 'secrets',
    };

    const lines = text.split('\n');
    let currentKey = '';
    const leftover = [];
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const hdr = line.match(/^([A-Za-z][A-Za-z\s/]{1,28})\s*:\s*(.*)$/);
        if (hdr) {
            const cardSec = cardSectionMap[hdr[1].trim().toLowerCase()];
            if (cardSec) {
                currentKey = `section:${cardSec}`;
                const val = hdr[2].trim();
                if (val) (fields.sections[cardSec] ||= []).push(...val.split(/\s*[;,]\s*/).filter(Boolean));
                continue;
            }
            const mapped = sectionMap[hdr[1].trim().toLowerCase()];
            if (mapped) {
                currentKey = mapped;
                const val = hdr[2].trim();
                if (val) {
                    if (mapped === 'secrets') fields.secrets.push(val);
                    else fields[mapped] = fields[mapped] ? `${fields[mapped]}\n${val}` : val;
                }
                continue;
            }
        }
        if (currentKey.startsWith('section:')) {
            (fields.sections[currentKey.slice(8)] ||= []).push(line.replace(/^[-*•]\s*/, ''));
        } else if (currentKey) {
            if (currentKey === 'secrets') fields.secrets.push(line.replace(/^[-*•]\s*/, ''));
            else fields[currentKey] = fields[currentKey] ? `${fields[currentKey]}\n${line}` : line;
        } else {
            leftover.push(line);
        }
    }
    if (leftover.length && !fields.background) {
        fields.background = leftover.join('\n');
    }
    if (!fields.sex && /^(fe)?male$/i.test(fields.gender)) fields.sex = fields.gender;
    return fields;
}

// ── Serialization & Auto-Detecting Import ───────────────────────────────────

export function portraitPayloadFromDataUrl(dataUrl) {
    const match = String(dataUrl || '').match(/^data:(image\/[\w+.-]+);base64,(.+)$/s);
    if (!match) return null;
    return { mime: match[1].toLowerCase(), data: match[2] };
}

export function dataUrlFromPortraitPayload(payload) {
    if (!payload || typeof payload !== 'object') return '';
    const data = String(payload.data || '').replace(/\s+/g, '');
    if (!data) return '';
    const mime = String(payload.mime || 'image/png').toLowerCase();
    return `data:${mime};base64,${data}`;
}

export function serializeLibraryCharacter(record, portraitDataUrl = '') {
    return {
        format: GF_CHAR_FORMAT,
        version: 1,
        character: createLibraryCharacterRecord({ ...record, portrait: '' }),
        portrait: portraitPayloadFromDataUrl(portraitDataUrl),
        exportedAt: Date.now(),
    };
}

export function serializeLibraryPack(items = []) {
    return {
        format: GF_CHAR_PACK_FORMAT,
        version: 1,
        characters: items.map(({ record, portraitDataUrl }) => serializeLibraryCharacter(record, portraitDataUrl)),
        exportedAt: Date.now(),
    };
}

function normalizeImportedSingle(raw) {
    if (!raw || typeof raw !== 'object') return null;
    // 1. GameFramework single character package
    if (raw.format === GF_CHAR_FORMAT && raw.character) {
        const portraitSrc = dataUrlFromPortraitPayload(raw.portrait) || raw.character.portrait || '';
        return {
            record: createLibraryCharacterRecord({ ...raw.character, portrait: '' }),
            portraitSrc,
            sourceFormat: GF_CHAR_FORMAT,
        };
    }
    // 2. Combat-Multihog .mnpc.json package
    if (raw.format === MULTIHOG_NPC_FORMAT || (typeof raw.content === 'string' && raw.name && !raw.background)) {
        const parsedFields = parseMultihogCoreText(raw.content || '');
        const portraitSrc = dataUrlFromPortraitPayload(raw.portrait) || '';
        return {
            record: createLibraryCharacterRecord({
                name: raw.name,
                aliases: Array.isArray(raw.keys) ? raw.keys.filter(k => String(k).toLowerCase() !== String(raw.name).toLowerCase()) : [],
                ...parsedFields,
                notes: raw.notes || '',
            }),
            portraitSrc,
            sourceFormat: MULTIHOG_NPC_FORMAT,
        };
    }
    // 3. Plain GameFramework character or NPC object
    if (raw.name) {
        const portraitSrc = dataUrlFromPortraitPayload(raw.portrait) || sanitizePortraitRef(raw.portrait);
        return {
            record: createLibraryCharacterRecord({ ...raw, portrait: '' }),
            portraitSrc,
            sourceFormat: 'gameframework-plain',
        };
    }
    return null;
}

export function parseImportedCharacterPackages(jsonText) {
    let parsed;
    try {
        parsed = typeof jsonText === 'string' ? JSON.parse(jsonText.trim()) : jsonText;
    } catch (err) {
        return { ok: false, items: [], error: `Invalid JSON: ${err.message}` };
    }
    if (!parsed || typeof parsed !== 'object') {
        return { ok: false, items: [], error: 'Empty character package.' };
    }

    let rawList = [];
    if (Array.isArray(parsed)) rawList = parsed;
    else if (parsed.format === GF_CHAR_PACK_FORMAT && Array.isArray(parsed.characters)) rawList = parsed.characters;
    else if (parsed.format === MULTIHOG_NPC_PACK_FORMAT && Array.isArray(parsed.npcs)) rawList = parsed.npcs;
    else if (Array.isArray(parsed.npcs)) rawList = parsed.npcs;
    else if (Array.isArray(parsed.characters)) rawList = parsed.characters;
    else rawList = [parsed];

    const items = rawList.map(normalizeImportedSingle).filter(Boolean);
    if (!items.length) return { ok: false, items: [], error: 'No valid character records found.' };
    return { ok: true, items, error: null };
}

// ── Pure Collection Helpers ─────────────────────────────────────────────────

export function findLibraryCharacterById(list, id) {
    if (!id || !Array.isArray(list)) return null;
    return list.find(c => c && c.id === id) || null;
}

export function findLibraryCharacterByName(list, name) {
    const needle = String(name || '').toLowerCase().trim();
    if (!needle || !Array.isArray(list)) return null;
    return list.find(c => c && String(c.name || '').toLowerCase().trim() === needle) || null;
}

export function uniqueLibraryCharacterName(base, list, excludeId = null) {
    const trimmed = String(base || 'Imported Character').trim() || 'Imported Character';
    const taken = new Set((list || []).filter(c => c && c.id !== excludeId).map(c => String(c.name || '').toLowerCase()));
    if (!taken.has(trimmed.toLowerCase())) return trimmed;
    let n = 2;
    while (taken.has(`${trimmed} (${n})`.toLowerCase())) n++;
    return `${trimmed} (${n})`;
}

export function upsertLibraryCharacter(list, record, { overwriteId = '' } = {}) {
    const next = Array.isArray(list) ? list.map(deepClone) : [];
    const targetId = overwriteId || record.id;
    const idx = next.findIndex(c => c && c.id === targetId);
    const stored = createLibraryCharacterRecord({
        ...record,
        id: targetId || record.id || newCharId(),
        createdAt: idx >= 0 ? next[idx].createdAt : record.createdAt,
    });
    if (idx >= 0) next[idx] = stored;
    else next.push(stored);
    return { list: next, record: stored };
}

export function removeLibraryCharacter(list, id) {
    if (!Array.isArray(list) || !id) return { list: list || [], removed: null };
    const idx = list.findIndex(c => c && c.id === id);
    if (idx < 0) return { list: [...list], removed: null };
    const next = [...list];
    const [removed] = next.splice(idx, 1);
    return { list: next, removed };
}
