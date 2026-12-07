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
    const language = ['declarative', 'javascript', 'python'].includes(raw.language)
        ? raw.language
        : (raw.code ? 'javascript' : 'declarative');

    return {
        id,
        name,
        icon: String(raw.icon || '⚙'),
        language,
        scope: ['global', 'character', 'chat'].includes(raw.scope) ? raw.scope : 'global',
        enabled: raw.enabled !== false,
        boundCharacters: Array.isArray(raw.boundCharacters) ? raw.boundCharacters.map(String) : [],
        commandPrefix: String(raw.commandPrefix || '').trim(),
        stripCommand: Boolean(raw.stripCommand),
        toolEnabled: Boolean(raw.toolEnabled),
        toolName: String(raw.toolName || `Script_${safeToolSuffix}`),
        actions: Array.isArray(raw.actions) ? raw.actions : [],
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
 * Parses `!prefix <action> [rest]` from a user message.
 */
export function parseCommandInvocation(userText, commandPrefix) {
    const prefix = String(commandPrefix || '').trim();
    if (!prefix) return null;
    const lines = String(userText || '').split('\n');
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^\\s*${escaped}(?:\\s+(\\S+))?(?:\\s+(.*))?$`, 'i');

    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(re);
        if (m) {
            return {
                lineIndex: i,
                rawLine: lines[i],
                prefix,
                action: (m[1] || 'status').trim().toLowerCase(),
                argsText: (m[2] || '').trim(),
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
