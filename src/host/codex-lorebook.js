/**
 * Bidirectional SillyTavern Lorebook Mirror & Hydration for Campaign Skill Registry & Class Codex.
 * Mirrors compiled Skills, Forms, and Class Cards into a dedicated `<prefix>_GF_Codex` World Info book
 * with human-readable `[CORE]...[/CORE]` blocks AND lossless JSON payloads in `entry.extensions`.
 */

import {
    world_names,
    loadWorldInfo,
    saveWorldInfo,
    createNewWorldInfo,
    createWorldInfoEntry,
} from './st.js';

export function buildDefaultCodexBookName(charKey = 'default') {
    const clean = String(charKey || 'default')
        .replace(/^(char|group)::/, '')
        .replace(/\.[^.]+$/, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .slice(0, 36) || 'Campaign';
    return `${clean}_GF_Codex`;
}

function formatSkillCoreText(sk) {
    return [
        '[CORE]',
        `Skill: ${sk.name} (${sk.type} · ${sk.intent})`,
        sk.brief ? `Description: ${sk.brief}` : '',
        sk.effectSummary ? `Effect: ${sk.effectSummary}` : '',
        sk.tags?.length ? `Tags: ${sk.tags.join(', ')}` : '',
        '[/CORE]',
    ].filter(Boolean).join('\n');
}

function formatClassCoreText(card) {
    const p = card.progression || {};
    const tiers = Object.entries(card.unlocks || {})
        .map(([k, v]) => `- ${k}: ${v?.skill?.name || '—'}${v?.skill?.effect ? ` (${v.skill.effect})` : ''}`)
        .join('\n');
    return [
        '[CORE]',
        `Class: ${card.name} (${card.kind || 'base'} · Hit Die ${p.hitDie || 'd8'} · ${p.combatTier || 'medium'})`,
        card.brief ? `Brief: ${card.brief}` : '',
        tiers ? `Mastery Unlocks:\n${tiers}` : '',
        '[/CORE]',
    ].filter(Boolean).join('\n');
}

function formatRaceCoreText(race) {
    const tr = race.traits || {};
    const innate = (race.innateSkills || []).map(s => `- ${s.name}${s.effect ? `: ${s.effect}` : ''}`).join('\n');
    const evos = (race.evolutionSeeds || []).map(e => e.name).join(', ');
    const owners = (race.owners || []).map(o => o.name).filter(Boolean).join(', ');
    return [
        '[CORE]',
        `Race: ${race.name} (${race.kind || 'base'})`,
        race.brief ? `Brief: ${race.brief}` : '',
        tr.summary ? `Traits: ${tr.summary}` : '',
        tr.affinities?.length ? `Affinities: ${tr.affinities.join(', ')}` : '',
        tr.weaknesses?.length ? `Weaknesses: ${tr.weaknesses.join(', ')}` : '',
        innate ? `Innate Skills:\n${innate}` : '',
        race.bonus?.target ? `Bonus: +${race.bonus.value || 1} ${race.bonus.type === 'save' ? `Save (${race.bonus.target})` : race.bonus.target}` : '',
        race.awakened?.skill?.name ? `Bloodline Awakening (Lv.${race.awakened.minLevel || 5}): ${race.awakened.skill.name}${race.awakened.skill.effect ? ` — ${race.awakened.skill.effect}` : ''}` : '',
        evos ? `Evolution Paths: ${evos}` : '',
        owners ? `Owners: ${owners}` : '',
        '[/CORE]',
    ].filter(Boolean).join('\n');
}

function formatFormCoreText(form) {
    const mode = form.replaceSkills ? 'Full-Shift' : 'Additive Aspect';
    const skills = (form.skills || []).map(s => (typeof s === 'string' ? s : s.name)).filter(Boolean).join(', ');
    return [
        '[CORE]',
        `Form: ${form.name} (${mode})`,
        form.brief ? `Brief: ${form.brief}` : '',
        form.condition ? `Condition: ${form.condition}` : '',
        skills ? `Form Skills: ${skills}` : '',
        '[/CORE]',
    ].filter(Boolean).join('\n');
}

export async function mirrorCodexToLorebook({
    bookName,
    skillRegistry = {},
    classCodex = {},
    enableKeywords = false,
}) {
    if (!bookName) return { ok: false, error: 'Missing lorebook name' };
    try {
        let data = null;
        if (Array.isArray(world_names) && world_names.includes(bookName)) {
            data = await loadWorldInfo(bookName);
        }
        if (!data) {
            await createNewWorldInfo(bookName, { interactive: false });
            data = await loadWorldInfo(bookName);
        }
        if (!data) return { ok: false, error: `Could not open lorebook ${bookName}` };
        data.entries = data.entries || {};

        const existingByKey = new Map();
        for (const [uid, entry] of Object.entries(data.entries)) {
            const key = entry?.extensions?.gfCodexKey;
            if (key) existingByKey.set(key, { uid, entry });
        }

        const activeKeys = new Set();
        let written = 0;

        const upsertEntry = (codexKey, title, keys, content, payload) => {
            activeKeys.add(codexKey);
            let entry = existingByKey.get(codexKey)?.entry;
            if (!entry) {
                entry = createWorldInfoEntry(bookName, data);
            }
            entry.comment = title;
            entry.key = keys;
            entry.content = content;
            entry.disable = !enableKeywords;
            entry.extensions = {
                ...(entry.extensions || {}),
                gfManaged: true,
                gfCodexKey: codexKey,
                ...payload,
            };
            written++;
        };

        for (const sk of Object.values(skillRegistry?.skills || {})) {
            if (!sk?.name || sk.source === 'global') continue;
            upsertEntry(
                `skill:${sk.id}`,
                `[Skill] ${sk.name}`,
                [sk.name, ...(sk.aliases || [])].filter(Boolean),
                formatSkillCoreText(sk),
                { gfSkill: sk },
            );
        }

        for (const card of Object.values(classCodex || {})) {
            if (!card?.name) continue;
            upsertEntry(
                `class:${card.id}`,
                `[Class] ${card.name}`,
                [card.name],
                formatClassCoreText(card),
                { gfClass: card },
            );
        }

        for (const race of Object.values(skillRegistry?.races || {})) {
            if (!race?.name) continue;
            upsertEntry(
                `race:${race.id}`,
                `[Race] ${race.name}`,
                [race.name],
                formatRaceCoreText(race),
                { gfRace: race },
            );
        }

        for (const form of Object.values(skillRegistry?.forms || {})) {
            if (!form?.name) continue;
            upsertEntry(
                `form:${form.id}`,
                `[Form] ${form.name}`,
                [form.name, ...(form.aliases || [])].filter(Boolean),
                formatFormCoreText(form),
                { gfForm: form },
            );
        }

        // Prune deleted gfManaged entries
        let pruned = 0;
        for (const [uid, entry] of Object.entries(data.entries)) {
            if (entry?.extensions?.gfManaged && !activeKeys.has(entry.extensions.gfCodexKey)) {
                delete data.entries[uid];
                pruned++;
            }
        }

        await saveWorldInfo(bookName, data, true);
        return { ok: true, bookName, written, pruned };
    } catch (err) {
        return { ok: false, error: String(err?.message || err) };
    }
}

export async function hydrateCodexFromLorebook({ bookName }) {
    if (!bookName) return { ok: false, error: 'Missing lorebook name', skills: {}, forms: {}, races: {}, classes: {} };
    try {
        if (!Array.isArray(world_names) || !world_names.includes(bookName)) {
            return { ok: true, skills: {}, forms: {}, races: {}, classes: {}, count: 0 };
        }
        const data = await loadWorldInfo(bookName);
        const skills = {};
        const forms = {};
        const races = {};
        const classes = {};
        let count = 0;
        for (const entry of Object.values(data?.entries || {})) {
            const ext = entry?.extensions;
            if (ext?.gfSkill?.name) {
                skills[ext.gfSkill.id || ext.gfSkill.name] = ext.gfSkill;
                count++;
            }
            if (ext?.gfForm?.name) {
                forms[ext.gfForm.id || ext.gfForm.name] = ext.gfForm;
                count++;
            }
            if (ext?.gfRace?.name) {
                races[ext.gfRace.id || ext.gfRace.name] = ext.gfRace;
                count++;
            }
            if (ext?.gfClass?.name) {
                classes[ext.gfClass.id || ext.gfClass.name] = ext.gfClass;
                count++;
            }
        }
        return { ok: true, bookName, skills, forms, races, classes, count };
    } catch (err) {
        return { ok: false, error: String(err?.message || err), skills: {}, forms: {}, races: {}, classes: {} };
    }
}
