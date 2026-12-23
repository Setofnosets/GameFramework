/**
 * Portable .script.json schema normalizer, command parser, URL sanitizer,
 * ST tool JSON-schema compiler, and collision detector.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

export function sanitizePortraitUrl(url) {
    const s = String(url || '').trim();
    if (!s) return '';
    if (/^(https?:\/\/|\/|data:image\/)/i.test(s)) return s;
    return '';
}

export function sanitizeTrackerTag(raw) {
    return String(raw ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

/** Accepts `{ tag, label, icon }` objects, "TAG:Label:Icon" strings, or a comma-separated string of those. */
export function normalizeExtraTrackerTags(raw, primaryTag = '') {
    const items = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split(',') : []);
    const seen = new Set([sanitizeTrackerTag(primaryTag), '']);
    const out = [];
    for (const item of items) {
        const src = typeof item === 'string'
            ? (([tag, label, ...icon]) => ({ tag, label, icon: icon.join(':') }))(item.split(':'))
            : (item || {});
        const tag = sanitizeTrackerTag(src.tag ?? src.trackerTag);
        if (seen.has(tag)) continue;
        seen.add(tag);
        out.push({ tag, label: String(src.label ?? '').trim(), icon: String(src.icon ?? '').trim() });
    }
    return out;
}

/** Every tracker card a script owns, primary first, with display label and icon resolved. */
export function getScriptTrackers(script) {
    const primary = sanitizeTrackerTag(script?.trackerTag);
    const extras = normalizeExtraTrackerTags(script?.extraTrackerTags, primary);
    return [
        ...(primary ? [{ tag: primary, label: script.trackerLabel || script.name || primary, icon: script.icon || '' }] : []),
        ...extras.map(t => ({ tag: t.tag, label: t.label || t.tag, icon: t.icon || script.icon || '' })),
    ];
}

export function normalizeScriptDef(raw = {}) {
    const name = String(raw.name || 'Untitled Script').trim() || 'Untitled Script';
    const id = String(raw.id || name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'script');
    const safeToolSuffix = name.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 32) || 'Custom';
    const rawLang = String(raw.language || raw.lang || '').trim().toLowerCase();
    const language = (rawLang === 'declarative')
        ? 'declarative'
        : (rawLang === 'python' || rawLang === 'py')
            ? 'python'
            : (rawLang === 'javascript' || rawLang === 'js' || raw.code)
                ? 'javascript'
                : 'declarative';

    return {
        id,
        name,
        icon: String(raw.icon || '⚙'),
        description: String(raw.description || ''),
        language,
        scope: ['global', 'character', 'chat'].includes(raw.scope) ? raw.scope : 'global',
        enabled: raw.enabled !== false,
        boundCharacters: Array.isArray(raw.boundCharacters) ? raw.boundCharacters.map(String) : [],
        commandPrefix: String(raw.commandPrefix || '').trim(),
        stripCommand: Boolean(raw.stripCommand ?? raw.stripCommandFromPrompt),
        toolEnabled: Boolean(raw.toolEnabled),
        toolName: String(raw.toolName || `Script_${safeToolSuffix}`),
        toolDescription: String(raw.toolDescription || ''),
        actions: Array.isArray(raw.actions) ? raw.actions : (Array.isArray(raw.toolActions) ? raw.toolActions : []),
        trackerTag: sanitizeTrackerTag(raw.trackerTag),
        trackerLabel: String(raw.trackerLabel || '').trim(),
        extraTrackerTags: normalizeExtraTrackerTags(raw.extraTrackerTags, raw.trackerTag),
        gmPrompt: String(raw.gmPrompt || ''),
        portraitUrl: sanitizePortraitUrl(raw.portraitUrl),
        // Tier 1 Declarative
        schema: raw.schema && typeof raw.schema === 'object' ? raw.schema : {},
        formulas: raw.formulas && typeof raw.formulas === 'object' ? raw.formulas : {},
        eventPacks: Array.isArray(raw.eventPacks) ? raw.eventPacks : [],
        hudLayout: raw.hudLayout && typeof raw.hudLayout === 'object' ? raw.hudLayout : null,
        customHtml: String(raw.customHtml || ''),
        // Tier 2 Code
        code: String(raw.code || ''),
    };
}

/**
 * Exports a GameFramework script definition to a portable `.script.json` string.
 */
export function exportScriptJson(scriptDef) {
    const norm = normalizeScriptDef(scriptDef);
    return JSON.stringify({
        format: 'GameFramework.Script',
        schemaVersion: 2,
        ...norm,
    }, null, 2);
}

/**
 * Imports a `.script.json` string or object (auto-adapts Combat-Multihog & GameFramework scripts).
 */
export function importScriptJson(raw) {
    let parsed = raw;
    if (typeof raw === 'string') {
        try {
            parsed = JSON.parse(raw);
        } catch (err) {
            return { ok: false, script: null, adaptedFrom: null, error: `Invalid script JSON: ${err.message}` };
        }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, script: null, adaptedFrom: null, error: 'Script JSON must be an object.' };
    }
    if (parsed.format === 'GameFramework.Cartridge' || (parsed.payload && typeof parsed.payload === 'object' && Array.isArray(parsed.groups))) {
        return {
            ok: false,
            script: null,
            adaptedFrom: null,
            error: 'This file is a GameFramework Cartridge (.cartridge.json), not a standalone script. Import it via Settings → Game Cartridges (Export / Import Hub).',
        };
    }
    if (parsed.spec === 'chara_card_v2' || parsed.spec === 'chara_card_v3') {
        return {
            ok: false,
            script: null,
            adaptedFrom: null,
            error: 'This file is a SillyTavern character card, not a script.',
        };
    }
    if (parsed.entries && typeof parsed.entries === 'object' && !parsed.code && !parsed.schema && !parsed.eventPacks && !parsed.hudLayout && parsed.format !== 'GameFramework.Script') {
        return {
            ok: false,
            script: null,
            adaptedFrom: null,
            error: 'This file looks like a lorebook/World Info file, not a script.',
        };
    }
    const isMultihog = Boolean(parsed.lang || parsed.toolActions || parsed.stripCommandFromPrompt !== undefined || parsed.trackerTag);
    const script = normalizeScriptDef(parsed);
    return {
        ok: true,
        script,
        adaptedFrom: isMultihog ? 'combat-multihog' : 'gameframework',
        error: null,
    };
}

/**
 * Parses `!prefix <action>[:] [rest]` from a user message.
 * Returns both GameFramework (`action`, `argsText`) and Combat-Multihog (`subcommand`, `rawArgs`) aliases.
 * For a bare `!prefix`, `action` is "status" while `subcommand` stays empty, as Multihog scripts expect.
 */
export function parseCommandInvocation(userText, commandPrefix) {
    const prefix = String(commandPrefix || '').trim();
    if (!prefix) return null;
    const lines = String(userText || '').split('\n');
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^\\s*${escaped}(?:\\s+([^\\s:]+)(?::\\s*|\\s+|$)(.*))?\\s*$`, 'i');

    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(re);
        if (m) {
            const action = (m[1] || 'status').trim().toLowerCase();
            const argsText = (m[2] || '').trim();
            return {
                lineIndex: i,
                rawLine: lines[i],
                prefix,
                action,
                argsText,
                subcommand: m[1] ? action : '',
                rawArgs: argsText,
                fullMatch: lines[i],
                line: lines[i],
                strippedMessage: [...lines.slice(0, i), ...lines.slice(i + 1)].join('\n').replace(/\n{3,}/g, '\n\n').trim(),
            };
        }
    }
    return null;
}

export function buildToolSchemaFromActions(scriptDef) {
    const actions = (scriptDef.actions || []).filter(a => a?.name);
    const actionNames = actions.map(a => a.name);

    // Declared parameters become real top-level properties, merged across actions.
    const params = {};
    for (const p of actions.flatMap(a => (Array.isArray(a.params) ? a.params : []))) {
        if (!p?.name || p.name === 'action' || p.name === 'args') continue;
        const prop = params[p.name] ??= { type: p.type || 'string', description: p.description || p.name };
        if (Array.isArray(p.enum) && p.enum.length) prop.enum = [...new Set([...(prop.enum || []), ...p.enum])];
    }

    return {
        type: 'object',
        properties: {
            action: actionNames.length
                ? { type: 'string', enum: actionNames, description: 'Action to execute' }
                : { type: 'string', description: 'Action name' },
            ...(Object.keys(params).length ? params : { args: { type: 'object', description: 'Optional action arguments' } }),
        },
        required: ['action'],
    };
}

/** Tool description for the narrator: what the script does plus each action and its parameters. */
export function buildToolDescription(scriptDef) {
    const base = scriptDef.toolDescription || scriptDef.description || `Execute a deterministic action of "${scriptDef.name}".`;
    const notes = (scriptDef.actions || []).filter(a => a?.name).map(a => {
        const params = (a.params || []).filter(p => p?.name).map(p => (p.required ? `${p.name} (required)` : p.name));
        return `${a.name}: ${a.description || ''}${params.length ? ` [${params.join(', ')}]` : ''}`.trim();
    });
    return notes.length ? `${base} Actions: ${notes.join('; ')}` : base;
}

/** Flattens tool-call input: arguments may arrive at the top level, nested in `args`, or both. */
export function extractToolArgs(input) {
    const { action: _action, args, ...rest } = input || {};
    return { ...(args && typeof args === 'object' ? args : {}), ...rest };
}

export function detectScriptCollisions(scripts = []) {
    const warnings = [];
    const seenPrefix = new Map();
    const seenTool = new Map();
    const seenTag = new Map();

    for (const s of scripts) {
        if (!s || !s.enabled) continue;
        for (const { tag } of getScriptTrackers(s)) {
            if (seenTag.has(tag)) {
                warnings.push(`Duplicate tracker tag "[${tag}]" between "${seenTag.get(tag)}" and "${s.name}"`);
            } else {
                seenTag.set(tag, s.name);
            }
        }
        if (s.commandPrefix) {
            const p = s.commandPrefix.toLowerCase();
            if (seenPrefix.has(p)) {
                warnings.push(`Duplicate command prefix "${s.commandPrefix}" between "${seenPrefix.get(p)}" and "${s.name}"`);
            } else {
                seenPrefix.set(p, s.name);
            }
        }
        if (s.toolEnabled && s.toolName) {
            const t = s.toolName.toLowerCase();
            if (seenTool.has(t)) {
                warnings.push(`Duplicate tool name "${s.toolName}" between "${seenTool.get(t)}" and "${s.name}"`);
            } else {
                seenTool.set(t, s.name);
            }
        }
    }
    return warnings;
}

/**
 * Returns a new library array with the script at `idx` switched on or off.
 * Leaves the input untouched; out-of-range indexes return a shallow copy.
 */
export function setScriptEnabled(library = [], idx, enabled) {
    const next = Array.isArray(library) ? [...library] : [];
    if (!Number.isInteger(idx) || idx < 0 || idx >= next.length || !next[idx]) return next;
    next[idx] = { ...next[idx], enabled: Boolean(enabled) };
    return next;
}

/**
 * True only when a script has never been initialized yet (no data, no recorded init attempt,
 * and no recorded error). Prevents infinite init-render loops for failing or empty-schema scripts.
 */
export function needsScriptInit(scriptState) {
    if (!scriptState || typeof scriptState !== 'object') return true;
    if (scriptState.initialized) return false;
    if (scriptState.lastError) return false;
    if (typeof scriptState.updatedAt === 'number' && scriptState.updatedAt > 0) return false;
    const d = scriptState.data;
    return !d || typeof d !== 'object' || Object.keys(d).length === 0;
}

/**
 * Filters a script library down to the scripts that should run for the
 * current character: enabled ones, with character-bound scripts limited to
 * their bound characters.
 */
export function filterActiveScripts(library = [], charName = '') {
    const name = String(charName || '').toLowerCase();
    return (Array.isArray(library) ? library : []).filter(s => {
        if (!s || s.enabled === false) return false;
        if (s.scope === 'character') {
            return (s.boundCharacters || []).some(n => String(n).toLowerCase() === name);
        }
        return true;
    });
}
