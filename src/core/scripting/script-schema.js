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
 */
export function parseCommandInvocation(userText, commandPrefix) {
    const prefix = String(commandPrefix || '').trim();
    if (!prefix) return null;
    const lines = String(userText || '').split('\n');
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^\\s*${escaped}(?:\\s+([^\\s:]+):?)?(?:\\s+(.*))?$`, 'i');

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
                subcommand: action,
                rawArgs: argsText,
            };
        }
    }
    return null;
}

export function buildToolSchemaFromActions(scriptDef) {
    const actionNames = (scriptDef.actions || []).map(a => a.name).filter(Boolean);
    return {
        type: 'object',
        properties: {
            action: actionNames.length
                ? { type: 'string', enum: actionNames, description: 'Action to execute' }
                : { type: 'string', description: 'Action name' },
            args: { type: 'object', description: 'Optional action arguments' },
        },
        required: ['action'],
    };
}

export function detectScriptCollisions(scripts = []) {
    const warnings = [];
    const seenPrefix = new Map();
    const seenTool = new Map();

    for (const s of scripts) {
        if (!s || !s.enabled) continue;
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
