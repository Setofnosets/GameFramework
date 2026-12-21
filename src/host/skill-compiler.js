/**
 * Host Skill Compiler & Batch Intent Classifier (Combat-Multihog parity).
 * Compiles skills/spells/traits/abilities into structured SkillEntry recipes with 1 automatic retry + offline fallback.
 */

import { sendLlmRequest } from './st.js';
import { parseClerkResponse } from '../modules/clerk-protocol.js';
import { loadSelectedLorebookEntries } from './class-compiler.js';
import { scoreLorebookEntries } from '../core/class-system/prompts.js';
import {
    normalizeSkillEntry,
    buildSkillCompilerMessages,
    buildBatchSkillIntentMessages,
    buildFallbackCompiledSkill,
    slugifySkill,
} from '../core/rulesets/skill-registry.js';

export async function compileSkillWithAi({
    skillName,
    existing = {},
    schema = null,
    lorebookFilter = [],
    lorebooksEnabled = true,
    profileId = '',
    maxTokens = 3000,
}) {
    const name = String(skillName || existing?.name || '').trim();
    if (!name) return { ok: false, error: 'Missing skill name' };

    try {
        const entries = await loadSelectedLorebookEntries(lorebookFilter, lorebooksEnabled);
        const lorebookText = scoreLorebookEntries(entries, [name, existing?.brief || '', ...(existing?.tags || [])], 3500);
        const messages = buildSkillCompilerMessages({ skillName: name, existing, schema, lorebookText });

        for (let attempt = 0; attempt < 2; attempt++) {
            const raw = await sendLlmRequest({ profileId, messages, maxTokens });
            const parsed = parseClerkResponse(raw);
            if (parsed.ok && parsed.updates && (parsed.updates.name || parsed.updates.intent || parsed.updates.mechanics)) {
                const compiled = normalizeSkillEntry({
                    ...existing,
                    ...parsed.updates,
                    id: existing?.id || slugifySkill(parsed.updates.name || name),
                    name: parsed.updates.name || name,
                    source: 'compiler',
                    status: 'resolved',
                    intentSource: 'ai',
                });
                return { ok: true, skill: compiled, fallback: false };
            }
            if (attempt === 0) {
                messages.push({
                    role: 'user',
                    content: `Previous JSON was invalid (${parsed.parseError || 'missing fields'}). Return ONLY a valid JSON SkillEntry object.`,
                });
            }
        }
    } catch { /* fallback below */ }

    return {
        ok: true,
        skill: buildFallbackCompiledSkill(name, existing, schema),
        fallback: true,
    };
}

export async function compileBatchSkillIntents({
    skills = [],
    schema = null,
    profileId = '',
    maxTokens = 3000,
}) {
    if (!skills.length) return { ok: true, skills: [] };
    try {
        const messages = buildBatchSkillIntentMessages({ skills, schema });
        const raw = await sendLlmRequest({ profileId, messages, maxTokens });
        const parsed = parseClerkResponse(raw);
        if (parsed.ok && Array.isArray(parsed.updates?.classifications)) {
            const byName = new Map(skills.map(s => [s.name.toLowerCase(), s]));
            const out = [];
            for (const c of parsed.updates.classifications) {
                if (!c?.name) continue;
                const orig = byName.get(String(c.name).toLowerCase()) || { name: c.name };
                out.push(normalizeSkillEntry({
                    ...orig,
                    intent: c.intent || orig.intent,
                    brief: c.brief || orig.brief,
                    effectSummary: c.effectSummary || orig.effectSummary,
                    intentSource: 'ai-intent',
                    source: 'compiler',
                    status: 'confirmed',
                }));
            }
            if (out.length) return { ok: true, skills: out, fallback: false };
        }
    } catch { /* fallback below */ }

    return {
        ok: true,
        skills: skills.map(s => buildFallbackCompiledSkill(s.name, s, schema)),
        fallback: true,
    };
}

export async function compilePendingSkills({
    registry,
    schema = null,
    lorebookFilter = [],
    lorebooksEnabled = true,
    profileId = '',
    maxTokens = 3000,
    limit = 6,
}) {
    const pending = Object.values(registry?.skills || {})
        .filter(s => !s.locked && s.status !== 'resolved')
        .slice(0, limit);
    if (!pending.length) return { ok: true, compiled: [], fallbackCount: 0 };

    const compiled = [];
    let fallbackCount = 0;
    for (const sk of pending) {
        const res = await compileSkillWithAi({
            skillName: sk.name,
            existing: sk,
            schema,
            lorebookFilter,
            lorebooksEnabled,
            profileId,
            maxTokens,
        });
        if (res.ok && res.skill) {
            compiled.push(res.skill);
            if (res.fallback) fallbackCount++;
        }
    }
    return { ok: true, compiled, fallbackCount };
}
