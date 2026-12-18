/**
 * Card Profiles — which blocks of a character card are shown, sent to the narrator and updatable
 * by the Clerk. Pure core, zero DOM / SillyTavern dependencies.
 *
 * A profile is a set of blocks, each with three switches (modelled on card-section overrides):
 *   show      shown on the card / HUD
 *   inject    included in the prompt projection
 *   aiUpdate  the Clerk may update it (and it appears in the Clerk's JSON schema)
 * Hiding a block never deletes data: the fields stay on the unit and come back when shown again.
 *
 * Where profiles live:
 *   schema.cardProfile   (system level)  { preset, basedOn?, blocks, vitals, resources }
 *   unit.cardOverrides   (per character) { preset?, blocks?, vitals? }
 * A schema without `cardProfile` gets the "full" profile derived from its legacy `sections`
 * toggles (DEFAULT_SHEET_SECTIONS), so old systems render exactly as before.
 */

/** Legacy `schema.sections` toggle keys (mirrors DEFAULT_SHEET_SECTIONS; kept local to avoid an import cycle). */
export const LEGACY_SECTION_KEYS = ['combatLines', 'gear', 'proficiencies', 'saves', 'skills', 'traits', 'abilities', 'spells', 'hitDice', 'statuses'];
const LEGACY_SET = new Set(LEGACY_SECTION_KEYS);

/**
 * Block catalog. `fields` are the unit fields the block owns (used to guard AI writes and to trim
 * the Clerk snapshot); `clerkKeys` are rpgSheet Clerk-schema keys that belong to the block.
 */
export const CARD_BLOCKS = [
    { id: 'identity', label: 'Identity', hint: 'Species, gender, appearance, personality, bio (the name is always shown)', fields: ['species', 'age', 'sex', 'gender', 'orientation', 'appearance', 'personality', 'bio', 'voice', 'imageTags', 'portrait'] },
    { id: 'classInfo', label: 'Class', fields: ['classId', 'className'], clerkKeys: ['className'] },
    { id: 'levelXp', label: 'Level & XP', hint: 'Hidden automatically when the system has no advancement', fields: ['level', 'xp', 'xpToNext', 'pendingLevelUp'], clerkKeys: ['awardXp', 'proposeLevelUp', 'levelUp'] },
    { id: 'vitals', label: 'Vitals (HP / Willpower)', fields: ['hp', 'maxHp', 'willpower', 'maxWillpower'], clerkKeys: ['hp', 'willpower'] },
    { id: 'resources', label: 'Resources (custom pools)', hint: 'Tracked meters with current / max, e.g. Stress, Mana, Ammo', fields: ['customPools'], clerkKeys: ['poolDeltas'] },
    { id: 'attributes', label: 'Attributes', fields: ['attributes'] },
    { id: 'combatLines', label: 'Defense & combat lines', fields: ['ac', 'bab', 'atkBonus', 'damage', 'attacksPerRound', 'iterativeBonuses', 'combat', 'spellDc'] },
    { id: 'proficiencies', label: 'Proficiencies', fields: ['proficiencies'] },
    { id: 'saves', label: 'Saves', fields: ['saves'] },
    { id: 'skills', label: 'Skills', fields: ['skills'], clerkKeys: ['skillProgress'] },
    { id: 'traits', label: 'Traits', fields: ['traits'], clerkKeys: ['traits'] },
    { id: 'abilities', label: 'Abilities', fields: ['abilities'], clerkKeys: ['abilities'] },
    { id: 'spells', label: 'Spells & slots', fields: ['cantrips', 'spellSlots'] },
    { id: 'gear', label: 'Gear', fields: ['gear'] },
    { id: 'statuses', label: 'Statuses', fields: ['statuses'], clerkKeys: ['statuses'] },
    { id: 'hitDice', label: 'Hit dice', fields: ['hitDice'] },
    { id: 'sections', label: 'Narrative card sections', hint: 'Goals, likes, flaws, ... (Settings → Card Sections)', fields: ['sections', 'customSections'], clerkKeys: ['sections'] },
    { id: 'quests', label: 'Quests', fields: [], clerkKeys: ['questsAdd', 'questsUpdate'] },
];
export const CARD_BLOCK_IDS = CARD_BLOCKS.map(b => b.id);
const BLOCK_SET = new Set(CARD_BLOCK_IDS);
const SWITCHES = ['show', 'inject', 'aiUpdate'];

/** Blocks a narrative (non-RPG) card may ever turn on: no dice, classes, combat or point allocation. */
export const NARRATIVE_SAFE_BLOCKS = new Set(['identity', 'vitals', 'resources', 'sections', 'statuses']);

const on = () => ({ show: true, inject: true, aiUpdate: true });
const off = () => ({ show: false, inject: false, aiUpdate: false });
function presetBlocks(enabledIds) {
    const set = new Set(enabledIds);
    return Object.fromEntries(CARD_BLOCK_IDS.map(id => [id, set.has(id) ? on() : off()]));
}

export const CARD_PROFILE_PRESETS = {
    full: {
        id: 'full',
        label: 'Full sheet',
        description: 'Everything (the classic sheet).',
        blocks: presetBlocks(CARD_BLOCK_IDS),
    },
    lite_rpg: {
        id: 'lite_rpg',
        label: 'Lite RPG',
        description: 'Identity, class & level, vitals, attributes, skills, abilities and statuses.',
        blocks: presetBlocks(['identity', 'classInfo', 'levelXp', 'vitals', 'resources', 'attributes', 'skills', 'abilities', 'statuses', 'quests']),
    },
    narrative: {
        id: 'narrative',
        label: 'Narrative',
        description: 'Identity, narrative sections, statuses and optional meters. No numbers, dice or classes.',
        blocks: presetBlocks(['identity', 'sections', 'statuses', 'resources', 'quests']),
    },
    custom: {
        id: 'custom',
        label: 'Custom',
        description: 'Start from any profile and toggle blocks yourself.',
        blocks: presetBlocks(CARD_BLOCK_IDS),
    },
};
export const CARD_PROFILE_IDS = Object.keys(CARD_PROFILE_PRESETS);

export const DEFAULT_VITALS = {
    hp: { on: true, label: 'HP' },
    willpower: { on: true, label: 'Willpower' },
};
const VITAL_SHORT = { hp: { HP: 'HP' }, willpower: { Willpower: 'WP' } };

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

function cleanLabel(v, fallback, max = 40) {
    const s = String(v ?? '').trim().slice(0, max);
    return s || fallback;
}

export function slugifyPoolId(label) {
    const s = String(label || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
    return s && !UNSAFE.has(s) ? s : '';
}

function normSwitches(raw, { partial = false } = {}) {
    const out = {};
    if (!raw || typeof raw !== 'object') return partial ? out : off();
    for (const k of SWITCHES) {
        if (typeof raw[k] === 'boolean') out[k] = raw[k];
        else if (!partial) out[k] = false;
    }
    return out;
}

function normBlocksMap(raw, { partial = true } = {}) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const [id, v] of Object.entries(raw)) {
        if (!BLOCK_SET.has(id)) continue;
        const sw = normSwitches(v, { partial });
        if (Object.keys(sw).length) out[id] = sw;
    }
    return out;
}

function normVitals(raw, { partial = false } = {}) {
    const out = {};
    for (const key of ['hp', 'willpower']) {
        const r = raw && typeof raw === 'object' ? raw[key] : null;
        if (partial) {
            if (!r || typeof r !== 'object') continue;
            const v = {};
            if (typeof r.on === 'boolean') v.on = r.on;
            if (typeof r.label === 'string' && r.label.trim()) v.label = cleanLabel(r.label, DEFAULT_VITALS[key].label);
            if (Object.keys(v).length) out[key] = v;
        } else {
            out[key] = {
                on: r && typeof r.on === 'boolean' ? r.on : DEFAULT_VITALS[key].on,
                label: cleanLabel(r?.label, DEFAULT_VITALS[key].label),
            };
        }
    }
    return out;
}

/** A custom resource pool definition: { id, label, max, start }. */
export function normalizeResourceDef(raw) {
    if (!raw) return null;
    const src = typeof raw === 'string' ? { label: raw } : raw;
    if (typeof src !== 'object') return null;
    const label = cleanLabel(src.label || src.id, '');
    const id = slugifyPoolId(src.id || label);
    if (!id || !label) return null;
    const max = Math.max(1, Math.round(Number(src.max) || 10));
    const start = Math.max(0, Math.min(max, Math.round(Number(src.start ?? src.cur ?? 0) || 0)));
    return { id, label, max, start };
}

export function normalizeResourceDefs(list) {
    const out = [];
    const seen = new Set();
    for (const r of Array.isArray(list) ? list : []) {
        const d = normalizeResourceDef(r);
        if (!d || seen.has(d.id) || d.id === 'hp' || d.id === 'willpower') continue;
        seen.add(d.id);
        out.push(d);
        if (out.length >= 12) break;
    }
    return out;
}

/** Cleans a system `cardProfile`. Blocks are stored complete (every id, every switch). */
export function normalizeCardProfile(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const preset = CARD_PROFILE_IDS.includes(src.preset) ? src.preset : 'full';
    const basedOn = preset === 'custom'
        ? (['full', 'lite_rpg', 'narrative'].includes(src.basedOn) ? src.basedOn : 'full')
        : undefined;
    const base = CARD_PROFILE_PRESETS[basedOn || preset].blocks;
    const given = normBlocksMap(src.blocks, { partial: true });
    const blocks = {};
    for (const id of CARD_BLOCK_IDS) blocks[id] = { ...base[id], ...(given[id] || {}) };
    return {
        preset,
        ...(basedOn ? { basedOn } : {}),
        blocks,
        vitals: normVitals(src.vitals),
        resources: normalizeResourceDefs(src.resources),
    };
}

/** Cleans a per-character `cardOverrides` (everything optional; returns null when empty). */
export function normalizeCardOverrides(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const out = {};
    if (CARD_PROFILE_IDS.includes(raw.preset) && raw.preset !== 'custom') out.preset = raw.preset;
    const blocks = normBlocksMap(raw.blocks, { partial: true });
    if (Object.keys(blocks).length) out.blocks = blocks;
    const vitals = normVitals(raw.vitals, { partial: true });
    if (Object.keys(vitals).length) out.vitals = vitals;
    return Object.keys(out).length ? out : null;
}

/** Legacy `schema.sections` toggles → full-profile blocks (a section set to false turns its block off). */
export function profileFromLegacySections(sections = {}) {
    const sec = sections && typeof sections === 'object' ? sections : {};
    const blocks = {};
    for (const id of CARD_BLOCK_IDS) {
        // `combatLines` never hid anything on legacy sheets, so it stays on to render identically.
        blocks[id] = (LEGACY_SET.has(id) && id !== 'combatLines' && sec[id] === false) ? off() : on();
    }
    return { preset: 'full', blocks, vitals: normVitals(null), resources: [] };
}

/** Writes block `show` flags back as legacy `sections` toggles (kept in sync for old readers). */
export function legacySectionsFromProfile(profile) {
    const out = {};
    for (const k of LEGACY_SECTION_KEYS) out[k] = profile?.blocks?.[k]?.show !== false;
    return out;
}

/** Whether the system still uses the classic level ladder (Part A's `schema.advancement`). */
export function advancementHasLevels(schema) {
    return schema?.advancement?.mode !== 'none';
}

/**
 * Resolves the effective profile for a unit.
 * @param {object|null} schema  active RPG system schema
 * @param {object|null} unit    sheet unit (for `cardOverrides`)
 * @param {{ narrative?: boolean }} opts  narrative: the automatic non-RPG card (rpgSheet off)
 * @returns {{ preset, legacy, blocks, vitals: { hp: {on,label,short}, willpower: {on,label,short} }, resources }}
 */
export function resolveCardProfile(schema, unit = null, { narrative = false } = {}) {
    const hasProfile = Boolean(schema?.cardProfile && typeof schema.cardProfile === 'object');
    const overrides = normalizeCardOverrides(unit?.cardOverrides);
    let base;
    if (narrative) {
        base = normalizeCardProfile({ preset: 'narrative', resources: schema?.cardProfile?.resources, vitals: schema?.cardProfile?.vitals });
    } else if (hasProfile) {
        base = normalizeCardProfile(schema.cardProfile);
    } else {
        base = profileFromLegacySections(schema?.sections);
    }
    const blocks = {};
    const presetBase = overrides?.preset && !narrative ? CARD_PROFILE_PRESETS[overrides.preset].blocks : base.blocks;
    for (const id of CARD_BLOCK_IDS) blocks[id] = { ...presetBase[id], ...(overrides?.blocks?.[id] || {}) };

    if (narrative) {
        for (const id of CARD_BLOCK_IDS) if (!NARRATIVE_SAFE_BLOCKS.has(id)) blocks[id] = off();
    }
    if (!advancementHasLevels(schema)) blocks.levelXp = off();

    const vitals = {};
    for (const key of ['hp', 'willpower']) {
        const v = { ...base.vitals[key], ...(overrides?.vitals?.[key] || {}) };
        vitals[key] = { on: v.on !== false, label: v.label, short: VITAL_SHORT[key][v.label] || v.label };
    }

    return {
        preset: overrides?.preset || base.preset,
        legacy: !hasProfile && !overrides && !narrative,
        blocks,
        vitals,
        resources: base.resources,
    };
}

/** True when block `id` has switch `key` on. `hp` / `willpower` check the vitals block + that vital. */
export function isBlockOn(profile, id, key = 'show') {
    if (!profile) return true;
    if (id === 'hp' || id === 'willpower') return Boolean(profile.blocks.vitals?.[key] && profile.vitals[id]?.on);
    return Boolean(profile.blocks[id]?.[key]);
}

/**
 * Flat id → boolean map for one switch, a drop-in for the old `sec` object
 * (`sec.saves`, `sec.skills` ...), plus `hp` / `willpower` for the individual vitals.
 */
export function blockFlags(profile, key = 'show') {
    const out = {};
    for (const id of CARD_BLOCK_IDS) out[id] = isBlockOn(profile, id, key);
    out.hp = isBlockOn(profile, 'hp', key);
    out.willpower = isBlockOn(profile, 'willpower', key);
    return out;
}

/** Unit fields the Clerk may not write under this profile (empty for legacy profiles). */
export function aiBlockedFields(profile) {
    const out = new Set();
    if (!profile || profile.legacy) return out;
    for (const b of CARD_BLOCKS) {
        if (b.id === 'vitals') continue;
        if (!isBlockOn(profile, b.id, 'aiUpdate')) b.fields.forEach(f => out.add(f));
    }
    if (!isBlockOn(profile, 'hp', 'aiUpdate')) { out.add('hp'); out.add('maxHp'); }
    if (!isBlockOn(profile, 'willpower', 'aiUpdate')) { out.add('willpower'); out.add('maxWillpower'); }
    return out;
}

// ── Custom resource pools ───────────────────────────────────────────────

/**
 * Pools to display for a unit: the profile's definitions (values from `unit.customPools`, or the
 * definition's start value) followed by any one-off pools stored only on this unit.
 */
export function unitPools(unit, profile) {
    const stored = unit?.customPools && typeof unit.customPools === 'object' ? unit.customPools : {};
    const out = [];
    const seen = new Set();
    for (const d of profile?.resources || []) {
        const s = stored[d.id] || {};
        const max = Math.max(1, Number(s.max ?? d.max) || d.max);
        out.push({ id: d.id, label: String(s.label || d.label), cur: clamp(Number(s.cur ?? d.start) || 0, 0, max), max, defined: true });
        seen.add(d.id);
    }
    for (const [id, s] of Object.entries(stored)) {
        if (seen.has(id) || UNSAFE.has(id) || !s || typeof s !== 'object') continue;
        const max = Math.max(1, Number(s.max) || 10);
        out.push({ id, label: String(s.label || id), cur: clamp(Number(s.cur) || 0, 0, max), max, defined: false });
    }
    return out;
}

function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}

/** Finds a pool by id or (case-insensitive) label. */
export function findPool(unit, profile, ref) {
    const s = String(ref ?? '').trim().toLowerCase();
    if (!s) return null;
    const pools = unitPools(unit, profile);
    return pools.find(p => p.id === s) || pools.find(p => p.label.toLowerCase() === s) || pools.find(p => p.id === slugifyPoolId(s)) || null;
}

/**
 * Applies `{ pool, delta }` or `{ pool, set }` to a unit's custom pool (clamped to 0..max).
 * Mutates `unit`; returns { ok, pool, from, to } or { ok: false, error }.
 */
export function applyPoolChange(unit, profile, change = {}) {
    if (!unit || !change || typeof change !== 'object') return { ok: false, error: 'Invalid pool change.' };
    const pool = findPool(unit, profile, change.pool ?? change.id);
    if (!pool) return { ok: false, error: `Unknown resource "${String(change.pool ?? change.id ?? '').slice(0, 40)}".` };
    const hasSet = change.set !== undefined && change.set !== null && change.set !== '' && Number.isFinite(Number(change.set));
    const d = Number(change.delta ?? change.amount);
    if (!hasSet && !Number.isFinite(d)) return { ok: false, error: `No amount for ${pool.label}.` };
    const to = clamp(Math.round(hasSet ? Number(change.set) : pool.cur + d), 0, pool.max);
    unit.customPools = unit.customPools && typeof unit.customPools === 'object' ? unit.customPools : {};
    unit.customPools[pool.id] = { label: pool.label, cur: to, max: pool.max };
    return { ok: true, pool: pool.label, from: pool.cur, to, max: pool.max };
}

export function formatPoolsLine(unit, profile) {
    const pools = unitPools(unit, profile);
    return pools.length ? pools.map(p => `${p.label} ${p.cur}/${p.max}`).join(', ') : '';
}

// ── Prompt helpers ──────────────────────────────────────────────────────

/**
 * Header pieces for a sheet line: `paren` ("Lv.3 Elf Fighter") and `stats` ("HP 20/25 | WP ...").
 * With the full profile these reproduce the classic header exactly.
 */
export function sheetHeaderParts(unit, profile, flags, { defense = '', levelText } = {}) {
    const u = unit || {};
    const rest = `${flags.identity && u.species ? `${u.species} ` : ''}${flags.classInfo ? (u.className ?? '') : ''}`;
    // levelText: the advancement profile's level tag ('' = no character level, e.g. skill-based).
    const lvl = levelText === undefined ? `Lv.${u.level}` : levelText;
    const paren = flags.levelXp && lvl ? [lvl, rest].join(' ') : rest.trim();
    const stats = [
        flags.hp ? `${profile.vitals.hp.short} ${u.hp}/${u.maxHp}` : '',
        flags.willpower ? `${profile.vitals.willpower.short} ${u.willpower}/${u.maxWillpower}` : '',
        flags.combatLines && defense ? defense : '',
    ].filter(Boolean).join(' | ');
    return { paren, stats };
}

// ── Clerk helpers ───────────────────────────────────────────────────────

const CLERK_KEY_BLOCK = (() => {
    const m = {};
    for (const b of CARD_BLOCKS) for (const k of b.clerkKeys || []) m[k] = b.id;
    m.hp = 'hp';
    m.willpower = 'willpower';
    return m;
})();

/**
 * Removes Clerk-schema lines for blocks the Clerk may not update, appends `extraLines` (before the
 * closing brace) and `pcExtraLines` (inside "pc"). A legacy profile returns the text untouched.
 * Works line-by-line on the rpgSheet template (one key per line).
 */
export function pruneRpgSheetClerkSchema(text, profile, extraLines = [], pcExtraLines = []) {
    if (!profile || profile.legacy) return text;
    const lines = String(text).split('\n');
    const kept = [];
    for (const line of lines) {
        const m = line.match(/^\s*"([A-Za-z_]+)"\s*:/);
        const blockId = m ? CLERK_KEY_BLOCK[m[1]] : null;
        if (blockId && !isBlockOn(profile, blockId, 'aiUpdate')) continue;
        kept.push(line);
        if (m?.[1] === 'pc' && /\{\s*$/.test(line)) {
            const indent = `${line.match(/^\s*/)[0]}  `;
            for (const l of pcExtraLines) kept.push(`${indent}${l},`);
        }
    }
    let out = kept.join('\n');
    if (extraLines.length) {
        const idx = out.lastIndexOf('}');
        if (idx >= 0) out = `${out.slice(0, idx).replace(/,?\s*$/, '')},\n${extraLines.map(l => `  ${l}`).join(',\n')}\n${out.slice(idx)}`;
    }
    // Drop an empty "pc": {} block and dangling commas left by removed lines.
    out = out.replace(/\n\s*"pc":\s*\{\s*\},?/, '');
    out = out.replace(/,(\s*\n\s*[}\]])/g, '$1');
    out = out.replace(/\{\s*,/g, '{');
    return out;
}

/** Copy of a unit for the Clerk snapshot without fields of blocks it can neither see nor update. */
export function clerkUnitSnapshot(unit, profile) {
    if (!unit || !profile || profile.legacy) return unit;
    const out = { ...unit };
    for (const b of CARD_BLOCKS) {
        if (b.id === 'identity') continue;
        if (isBlockOn(profile, b.id, 'aiUpdate') || isBlockOn(profile, b.id, 'inject')) continue;
        for (const f of b.fields) delete out[f];
    }
    delete out.cardOverrides;
    return out;
}

/** Clerk rule lines describing renamed vitals and custom pools. */
export function clerkProfileRules(unit, profile, { prefix = 'rpgSheet' } = {}) {
    if (!profile || profile.legacy) return [];
    const rules = [];
    const renamed = [];
    if (isBlockOn(profile, 'hp', 'aiUpdate') && profile.vitals.hp.label !== 'HP') renamed.push(`${prefix}.pc.hp tracks "${profile.vitals.hp.label}"`);
    if (isBlockOn(profile, 'willpower', 'aiUpdate') && profile.vitals.willpower.label !== 'Willpower') renamed.push(`${prefix}.pc.willpower tracks "${profile.vitals.willpower.label}"`);
    if (renamed.length) rules.push(`- On this card ${renamed.join('; ')}.`);
    const pools = unitPools(unit, profile);
    if (isBlockOn(profile, 'resources', 'aiUpdate') && pools.length) {
        rules.push(`- ${prefix}.poolDeltas: change tracked resources only when the story clearly moves them (small steps, e.g. +1/-1). Resources: ${pools.map(p => `${p.id} = ${p.label} (${p.cur}/${p.max})`).join(', ')}.`);
    }
    return rules;
}

/** Example JSON line for pool deltas (or '' when the Clerk may not touch pools). */
export function poolDeltasTemplate(unit, profile) {
    const pools = unitPools(unit, profile);
    if (!isBlockOn(profile, 'resources', 'aiUpdate') || !pools.length) return '';
    return `"poolDeltas": [{ "unit": "pc", "pool": "${pools.map(p => p.id).join('|')}", "delta": 1, "reason": "short cause" }]`;
}

// ── Safety ──────────────────────────────────────────────────────────────

/**
 * Warning text when combat is on but the card hides the vitals: combat still tracks HP and
 * Willpower internally (the data is never removed), the player just cannot see it.
 */
export function combatVitalsWarning(config, schema) {
    if (!config?.modules?.combat || !config?.modules?.rpgSheet) return '';
    const p = resolveCardProfile(schema);
    const hidden = [];
    if (!isBlockOn(p, 'hp', 'show')) hidden.push(p.vitals.hp.label);
    if (!isBlockOn(p, 'willpower', 'show')) hidden.push(p.vitals.willpower.label);
    if (!hidden.length) return '';
    return `Combat is on but ${hidden.join(' and ')} ${hidden.length > 1 ? 'are' : 'is'} hidden on the card. Combat still tracks ${hidden.length > 1 ? 'them' : 'it'} internally; turn the vitals back on to see damage.`;
}

/** Short human summary, e.g. "Lite RPG (custom: 2 changes)". */
export function describeCardProfile(schema) {
    const p = resolveCardProfile(schema);
    const base = CARD_PROFILE_PRESETS[p.preset]?.label || p.preset;
    return p.legacy ? `${base} (from sheet sections)` : base;
}
