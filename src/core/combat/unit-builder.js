/**
 * Combat Unit Builder: turns an RPG Sheet unit (PC or party member) into a combat unit
 * whose skills, spells, cantrips, ability uses, spell slots and consumables come from
 * that unit's own sheet instead of a fixed starter loadout.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import { normalizeSkillEntry, slugifySkill, normalizeFormDuration } from '../rulesets/skill-registry.js';

/** The placeholder loadout older sheets were created with; it is not a real class grant. */
export const LEGACY_PLACEHOLDER_SKILL_IDS = ['power_strike', 'frost_cone', 'mend_wounds'];

const PER_ENCOUNTER_RE = /per\s+(?:encounter|fight|combat|battle)|\/\s*(?:encounter|enc|fight|combat|battle)\b/i;
const DICE_RE = /(\d+)\s*d\s*(\d+)(\s*[+-]\s*(?:\d+|level|lvl))?/i;

function nameOf(entry) {
    return typeof entry === 'string' ? entry : String(entry?.name || '');
}

function textOf(entry) {
    if (!entry || typeof entry !== 'object') return '';
    return [entry.description, entry.effect, entry.effectSummary, entry.brief].filter(Boolean).join(' ');
}

function isLegacyPlaceholder(ids) {
    if (!Array.isArray(ids) || ids.length !== LEGACY_PLACEHOLDER_SKILL_IDS.length) return false;
    const set = new Set(ids);
    return LEGACY_PLACEHOLDER_SKILL_IDS.every(id => set.has(id));
}

/** First dice expression in free text, with "+ level" resolved to the unit's level. */
export function parseDiceFromText(text = '', level = 1) {
    const m = String(text || '').match(DICE_RE);
    if (!m) return '';
    let mod = '';
    if (m[3]) {
        const raw = m[3].replace(/\s+/g, '');
        const sign = raw[0];
        const val = /level|lvl/i.test(raw) ? Number(level) || 1 : Number(raw.slice(1)) || 0;
        mod = val ? `${sign}${val}` : '';
    }
    return `${m[1]}d${m[2]}${mod}`;
}

/** Range in grid cells from "range 30 ft", "60 ft", "6 cells", "touch" or "self". */
export function parseRangeFromText(text = '') {
    const t = String(text || '').toLowerCase();
    const cells = t.match(/(\d+)\s*(?:cells?|squares?|tiles?)/);
    if (cells) return Math.max(1, Math.min(24, Number(cells[1])));
    const ft = t.match(/(\d+)\s*(?:ft|feet|foot)\b/);
    if (ft) return Math.max(1, Math.min(24, Math.round(Number(ft[1]) / 5)));
    if (/\btouch\b|\bmelee\b|\bself\b/.test(t)) return 1;
    return null;
}

function parseAreaFromText(text = '', range = null) {
    const t = String(text || '').toLowerCase();
    const size = range && range > 1 ? range : 3;
    if (/\bcone\b/.test(t)) return { shape: 'cone', length: size };
    if (/\bline\b/.test(t)) return { shape: 'line', length: size, width: 1 };
    const radius = t.match(/(\d+)\s*(?:ft|feet)?\s*(?:radius|burst|sphere)/);
    if (radius) return { shape: 'burst', radius: Math.max(1, Math.min(6, Math.round(Number(radius[1]) / 5) || 1)) };
    if (/\bburst\b|\bexplosion\b|\bnova\b|\bsphere\b/.test(t)) return { shape: 'burst', radius: 1 };
    return null;
}

function parseSaveFromText(text = '') {
    const t = String(text || '').toLowerCase();
    const m = t.match(/\b(ref|reflex|fort|fortitude|will|dex|con|wis)\b[^.;)]*?\b(half|negates?|save)\b/)
        || t.match(/\b(half|save)\b[^.;)]*?\b(ref|reflex|fort|fortitude|will)\b/);
    if (!m) return null;
    const word = [m[1], m[2]].find(w => /ref|fort|will|dex|con|wis/.test(w)) || 'ref';
    const ability = /fort|con/.test(word) ? 'fort' : /will|wis/.test(word) ? 'will' : 'ref';
    const dcMatch = t.match(/dc\s*(\d+)/);
    return { ability, dc: dcMatch ? Number(dcMatch[1]) : null, halfOnSave: /half/.test(t) };
}

/** True when a registry entry carries nothing the engine can execute. */
export function isMechanicallyEmpty(skill) {
    if (!skill) return true;
    const m = skill.mechanics || {};
    if (m.passive) return false;
    return !(skill.damage || skill.heal || skill.willpowerDamage
        || m.damage || m.heal || m.willpowerDamage
        || (Array.isArray(m.effectTemplate) && m.effectTemplate.length)
        || m.acBonus || m.attackBonus || m.damageBonus || m.damageReduction);
}

/**
 * Builds an executable skill from a sheet entry's own text when the registry has no recipe.
 * Conservative: only copies dice and numbers stated in the text; with none, it stays a utility.
 */
export function inferSkillFromSheetEntry(entry, { kind = 'ability', slotLevel = null, level = 1, id = null } = {}) {
    const name = nameOf(entry).trim();
    const text = textOf(entry);
    const dice = parseDiceFromText(text, level);
    const range = parseRangeFromText(text);
    const category = typeof entry === 'object' ? entry.category : '';
    const draft = {
        id: id || slugifySkill(name),
        name,
        type: kind === 'spell' || kind === 'cantrip' ? 'spell' : 'ability',
        brief: typeof entry === 'object' ? String(entry.description || '') : '',
        effectSummary: typeof entry === 'object' ? String(entry.effect || '') : '',
        category,
        source: 'inferred',
    };
    const probe = normalizeSkillEntry(draft, 0);
    let intent = probe.intent;
    if (dice && intent !== 'passive' && intent !== 'noncombat') {
        if (/\b(heal|mend|cure|restor|recover|regain|regenerat)\w*/i.test(text)) intent = 'heal';
        else if (/\b(damage|dmg|strike|hits?|wound)\b/i.test(text)) intent = 'attack';
    }
    const mechanics = {};
    if (intent === 'passive') mechanics.passive = true;
    else if (intent === 'noncombat') mechanics.noncombat = true;
    else if (intent === 'heal' && dice) {
        mechanics.kind = 'heal';
        mechanics.heal = dice;
        mechanics.target = 'ally';
    } else if (intent === 'attack' && dice) {
        mechanics.kind = 'attack';
        mechanics.damage = dice;
        mechanics.area = parseAreaFromText(text, range);
    } else if (intent === 'buff') {
        const ac = text.match(/\+(\d+)\s*(?:ac|defen[cs]e|armou?r)/i);
        const atk = text.match(/\+(\d+)\s*(?:to\s+)?(?:attack|hit)/i);
        if (ac) mechanics.acBonus = Number(ac[1]);
        if (atk) mechanics.attackBonus = Number(atk[1]);
        mechanics.kind = 'buff';
        mechanics.target = 'self';
        if (!ac && !atk) mechanics.utility = true;
    } else {
        mechanics.utility = true;
    }
    if (range != null) mechanics.range = range;
    const save = mechanics.damage ? parseSaveFromText(text) : null;
    return normalizeSkillEntry({
        ...draft,
        intent: mechanics.utility ? 'utility' : intent,
        mechanics,
        save: save || undefined,
        cost: slotLevel ? { slotLevel: Number(slotLevel) } : undefined,
    }, 0);
}

function findInRegistry(registry, name) {
    if (!registry || !name) return null;
    const id = slugifySkill(name);
    if (registry[id]) return registry[id];
    const lower = name.trim().toLowerCase();
    return Object.values(registry).find(s =>
        s && (String(s.name || '').toLowerCase() === lower
            || (s.aliases || []).some(a => String(a).toLowerCase() === lower)),
    ) || null;
}

function normalizeItem(item) {
    if (!item || !item.name) return null;
    const effect = item.effect && typeof item.effect === 'object' ? item.effect : {};
    const text = [item.description, typeof item.effect === 'string' ? item.effect : ''].filter(Boolean).join(' ');
    const heal = effect.heal ?? item.heal ?? (/\bheal|restore|recover|potion\b/i.test(`${item.name} ${text}`) ? parseDiceFromText(text) || '' : '');
    const willpowerHeal = effect.willpower ?? item.willpowerHeal ?? '';
    const cureStatus = effect.cure ?? item.cureStatus ?? '';
    const usesCharges = typeof item.charges === 'number';
    const qty = usesCharges ? Number(item.charges) : Number(item.qty ?? 1);
    if (!(qty > 0)) return null;
    const usable = Boolean(heal || willpowerHeal || cureStatus);
    const consumable = item.category === 'consumable' || item.consumable || item.category === 'Consumable';
    if (!consumable && !usable) return null;
    return {
        id: String(item.id || slugifySkill(item.name)),
        name: String(item.name),
        qty,
        startQty: qty,
        usesCharges,
        heal: heal ? String(heal) : '',
        willpowerHeal: willpowerHeal ? String(willpowerHeal) : '',
        cureStatus: cureStatus ? String(cureStatus) : '',
        description: String(item.description || ''),
    };
}

/**
 * Collects a sheet unit's combat loadout.
 * @returns {{ skillIds: string[], passives: string[], skills: Object<string,object>,
 *             skillMeta: Object<string,{source:string,name:string,slotLevel?:number,unlimited?:boolean}>,
 *             abilityUses: Object<string,{cur:number,max:number,name:string}>, unresolved: string[] }}
 */
export function buildLoadout(sheetUnit = {}, registry = {}) {
    const level = Number(sheetUnit.level || 1);
    const skills = {};
    const skillIds = [];
    const passives = [];
    const skillMeta = {};
    const abilityUses = {};
    const unresolved = [];

    const add = (entry, { kind, slotLevel = null, unlimited = false, uses = null } = {}) => {
        const name = nameOf(entry).trim();
        if (!name) return;
        const hit = findInRegistry(registry, name);
        let skill;
        if (hit && !isMechanicallyEmpty(hit)) {
            skill = hit;
        } else {
            skill = inferSkillFromSheetEntry(entry, { kind, slotLevel, level, id: hit?.id || null });
            if (!hit) unresolved.push(name);
        }
        const id = skill.id;
        if (skillMeta[id]) return;
        if (skill.noncombat || skill.mechanics?.noncombat) return;
        skills[id] = skill;
        skillMeta[id] = {
            source: kind,
            name,
            ...(slotLevel ? { slotLevel: Number(slotLevel) } : {}),
            ...(unlimited ? { unlimited: true } : {}),
        };
        if (skill.mechanics?.passive) {
            passives.push(id);
            return;
        }
        skillIds.push(id);
        if (uses) abilityUses[id] = { ...uses, name };
    };

    for (const ab of sheetUnit.abilities || []) {
        const max = ab?.maxUses != null ? Number(ab.maxUses) : null;
        const perEncounter = PER_ENCOUNTER_RE.test(textOf(ab));
        // Per-encounter abilities start every fight full and are not written back; rest-based ones carry over.
        const cur = perEncounter ? max : (ab?.uses != null ? Number(ab.uses) : max);
        add(ab, {
            kind: 'ability',
            uses: max != null && max > 0
                ? { cur: Math.max(0, Math.min(max, cur ?? max)), max, ...(perEncounter ? { encounterOnly: true } : {}) }
                : null,
        });
    }
    for (const c of sheetUnit.cantrips || []) add(c, { kind: 'cantrip', unlimited: true });
    for (const [lvl, pool] of Object.entries(sheetUnit.spellSlots || {})) {
        for (const sp of pool?.spells || []) add(sp, { kind: 'spell', slotLevel: Number(lvl) || 1 });
    }
    for (const f of sheetUnit.features || []) {
        if (typeof f === 'object' && f?.name) add(f, { kind: 'ability' });
    }

    const granted = isLegacyPlaceholder(sheetUnit.skillIds) ? [] : (sheetUnit.skillIds || []);
    for (const sid of granted) {
        const sk = registry?.[sid];
        if (!sk || skillMeta[sk.id]) continue;
        skills[sk.id] = sk;
        skillMeta[sk.id] = { source: 'class', name: sk.name };
        if (sk.mechanics?.passive) passives.push(sk.id);
        else skillIds.push(sk.id);
    }
    for (const pid of sheetUnit.passives || []) {
        if (!passives.includes(pid)) passives.push(pid);
    }

    // Registry per-encounter limits (e.g. "2/enc") for skills the sheet did not give a count for.
    for (const id of skillIds) {
        if (abilityUses[id] || skillMeta[id]?.unlimited || skillMeta[id]?.slotLevel) continue;
        const sk = skills[id];
        const max = Number(sk?.cost?.uses ?? sk?.mechanics?.maxUses ?? 0);
        if (max > 0 && !sk?.cost?.slotLevel) abilityUses[id] = { cur: max, max, name: skillMeta[id].name, encounterOnly: true };
    }

    return { skillIds, passives, skills, skillMeta, abilityUses, unresolved };
}

/**
 * Combat-ready forms for a class-system subject (PC or tracked companion): every transformation
 * on its roster that is not lost, with skills from the Skill Registry's form card.
 * Full-shift forms carry their stat block only when it was compiled (fallback forms keep the base stats).
 */
export function collectSubjectForms(subject = {}, registryForms = {}) {
    const out = [];
    const seen = new Set();
    const push = (formId, name, replaceSkills) => {
        const card = registryForms?.[formId]
            || Object.values(registryForms || {}).find(f => String(f?.name || '').toLowerCase() === String(name || '').toLowerCase());
        const id = card?.id || formId;
        if (!id || seen.has(id)) return;
        seen.add(id);
        const full = Boolean(card?.replaceSkills ?? replaceSkills);
        const compiled = card && card.compiled && card.source !== 'fallback';
        out.push({
            id,
            name: card?.name || name || id,
            replaceSkills: full,
            duration: normalizeFormDuration(card?.duration),
            skills: card?.skills || [],
            ...(full && compiled ? { stats: { ac: card.ac, attackBonus: card.attackBonus, damage: card.damage, speed: card.speed } } : {}),
        });
    };
    for (const t of subject?.raceRoster?.transformations || []) {
        if (!t || t.status === 'lost') continue;
        push(t.formId || slugifySkill(t.name), t.name, t.replaceSkills);
    }
    if (subject?.activeFormId) push(subject.activeFormId, subject.activeFormName, false);
    return out;
}

/**
 * Builds a combat unit (createEncounter input) from a sheet unit.
 */
/** Optional board fields an enemy stat block (or a sheet) may carry: reach, speed, damage traits, boss data. */
const COMBAT_EXTRA_KEYS = ['range', 'move', 'init', 'damageType', 'weaponName', 'resistances', 'immunities', 'vulnerabilities',
    'fearless', 'isBoss', 'legendaryResistances', 'tier', 'leader', 'row', 'morale', 'bossPhase', 'telegraph'];

function pickCombatExtras(sheetUnit = {}) {
    const out = {};
    for (const k of COMBAT_EXTRA_KEYS) {
        const v = sheetUnit[k];
        if (v === undefined || v === null || v === '') continue;
        out[k] = typeof v === 'object' ? deepClone(v) : v;
    }
    return out;
}

export function buildCombatUnitFromSheet(sheetUnit = {}, {
    id,
    side = 'ally',
    control = 'player',
    fallbackName = 'Hero',
    registry = {},
    equipment = null,
    inventoryItems = null,
    forms = [],
    activeFormId = null,
} = {}) {
    // Form skills synced onto the sheet belong to their form's loadout, not the base one.
    const baseSheet = { ...sheetUnit, abilities: (sheetUnit.abilities || []).filter(a => !a?.sourceFormId) };
    const loadout = buildLoadout(baseSheet, registry);
    const formLoadouts = {};
    const formList = [...(forms || [])];
    const activeFromSheet = (sheetUnit.abilities || []).filter(a => a?.sourceFormId);
    if (activeFormId && !formList.some(f => f.id === activeFormId) && activeFromSheet.length) {
        formList.push({ id: activeFormId, name: activeFormId, skills: activeFromSheet });
    }
    for (const form of formList) {
        if (!form?.id) continue;
        const skillsSrc = (form.skills || []).map(sk => (typeof sk === 'string' ? { name: sk, category: 'Active' } : sk));
        const lo = buildLoadout({ abilities: skillsSrc, level: sheetUnit.level }, registry);
        Object.assign(loadout.skills, lo.skills);
        lo.unresolved.forEach(n => loadout.unresolved.push(n));
        Object.assign(loadout.skillMeta, Object.fromEntries(Object.entries(lo.skillMeta).map(([k, v]) => [k, { ...v, formId: form.id }])));
        formLoadouts[form.id] = {
            name: String(form.name || form.id),
            replaceSkills: Boolean(form.replaceSkills),
            duration: normalizeFormDuration(form.duration),
            skillIds: lo.skillIds,
            passives: lo.passives,
            abilityUses: lo.abilityUses,
            skillNames: lo.skillIds.map(id => lo.skillMeta[id]?.name || id),
            ...(form.stats ? { stats: deepClone(form.stats) } : {}),
        };
    }
    const equip = equipment || { ac: 0, atk: 0, dmg: 0, maxHp: 0, maxWillpower: 0 };
    const atk = Number(sheetUnit.atkBonus ?? 4) + Number(equip.atk || 0);
    const iterative = Array.isArray(sheetUnit.iterativeBonuses) && sheetUnit.iterativeBonuses.length
        ? sheetUnit.iterativeBonuses.map(b => Number(b) + Number(equip.atk || 0))
        : [atk];
    const maxHp = Number(sheetUnit.maxHp ?? sheetUnit.hp ?? 25) + Number(equip.maxHp || 0);
    const maxWp = Number(sheetUnit.maxWillpower ?? sheetUnit.willpower ?? 20) + Number(equip.maxWillpower || 0);
    const items = (inventoryItems || []).map(normalizeItem).filter(Boolean);
    return {
        unit: {
            id: String(id || sheetUnit.id || 'pc'),
            name: String(sheetUnit.name || fallbackName),
            side,
            control,
            hp: Math.min(maxHp, Number(sheetUnit.hp ?? maxHp)),
            maxHp,
            willpower: Math.min(maxWp, Number(sheetUnit.willpower ?? maxWp)),
            maxWillpower: maxWp,
            ac: Number(sheetUnit.ac ?? sheetUnit.combat?.totalAc ?? 13) + Number(equip.ac || 0),
            atkBonus: atk,
            damage: String(sheetUnit.damage || '1d8+3'),
            attacksPerRound: Number(sheetUnit.attacksPerRound || iterative.length || 1),
            iterativeBonuses: iterative,
            spellDc: Number(sheetUnit.spellDc ?? 13),
            saves: deepClone(sheetUnit.saves || {}),
            level: Number(sheetUnit.level || 1),
            className: String(sheetUnit.className || ''),
            skillIds: loadout.skillIds,
            passives: loadout.passives,
            baseSkillIds: loadout.skillIds,
            basePassives: loadout.passives,
            formLoadouts,
            activeFormId: activeFormId && formLoadouts[activeFormId] ? activeFormId : null,
            skillMeta: loadout.skillMeta,
            abilityUses: loadout.abilityUses,
            spellSlots: deepClone(sheetUnit.spellSlots || {}),
            statuses: deepClone(sheetUnit.statuses || []),
            items,
            ...pickCombatExtras(sheetUnit),
        },
        skills: loadout.skills,
        unresolved: loadout.unresolved,
    };
}
