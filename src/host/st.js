/**
 * Single SillyTavern relative-import facade.
 * Located at: public/scripts/extensions/third-party/GameFramework/src/host/st.js
 * - public/scripts/ is 5 levels up: ../../../../../
 * - public/ is 6 levels up: ../../../../../../
 * Rule: NO other file in GameFramework imports SillyTavern directly.
 */

export {
    extension_settings,
    getContext,
    saveMetadataDebounced,
} from '../../../../../extensions.js';

export {
    saveSettingsDebounced,
    event_types,
    eventSource,
    substituteParams,
    saveChatConditional as saveChat,
    getRequestHeaders,
    chat_metadata,
    saveMetadata,
    isGenerating,
    name1,
} from '../../../../../../script.js';

export { debounce } from '../../../../../utils.js';
export { Popup, POPUP_TYPE } from '../../../../../popup.js';
export { ToolManager } from '../../../../../tool-calling.js';
export {
    world_names,
    loadWorldInfo,
    saveWorldInfo,
    createNewWorldInfo,
    createWorldInfoEntry,
    getSortedEntries,
} from '../../../../../world-info.js';
import * as _worldInfoModule from '../../../../../world-info.js';
// Namespace import: optional World Info state (selected_world_info, world_info.charLore, METADATA_KEY)
// differs between SillyTavern versions; a missing name is just undefined here instead of a load error.
export const worldInfoModule = _worldInfoModule;

export async function deleteWorldInfo(worldInfoName) {
    if (typeof _worldInfoModule.deleteWorldInfo === 'function') {
        return await _worldInfoModule.deleteWorldInfo(worldInfoName);
    }
    return false;
}

import { extension_settings, getContext } from '../../../../../extensions.js';
import { getRequestHeaders } from '../../../../../../script.js';

let _internalPromptPending = false;
/**
 * True once for the prompt of a worker's own generateRaw call, which raises ST's prompt event too.
 * Only that prompt is claimed: the player's next turn may be sent while the worker is still running.
 */
export function claimInternalPrompt() {
    const pending = _internalPromptPending;
    _internalPromptPending = false;
    return pending;
}

export function listConnectionProfiles() {
    const profiles = extension_settings?.connectionManager?.profiles;
    if (!Array.isArray(profiles)) return [];
    return profiles.map(p => ({
        id: p.id,
        name: p.name || p.id,
        api: p.api || '',
        model: p.model || '',
        preset: p.preset || '',
    }));
}

export function getActiveConnectionProfileId() {
    return extension_settings?.connectionManager?.selectedProfile || '';
}

function extractAnswerText(res) {
    if (!res) return '';
    if (typeof res === 'string') return res;
    if (typeof res.content === 'string') return res.content;
    if (typeof res.text === 'string') return res.text;
    if (Array.isArray(res.choices) && res.choices[0]?.message?.content) {
        return String(res.choices[0].message.content);
    }
    return '';
}

/**
 * Dispatches an LLM request directly to a SillyTavern Connection Manager profile
 * without switching the active chat connection or firing CHAT_COMPLETION_PROMPT_READY.
 */
export async function sendLlmRequest({ profileId = '', messages = [], maxTokens = 1200, signal = null }) {
    if (signal?.aborted) {
        throw new DOMException('GameFramework worker job aborted.', 'AbortError');
    }
    const ctx = getContext();
    const targetProfileId = profileId || getActiveConnectionProfileId();

    // Only Chat Completion profiles take message parts; the other routes would turn a picture into "[object Object]".
    if (messages.some(m => Array.isArray(m?.content))) {
        const api = listConnectionProfiles().find(p => p.id === targetProfileId)?.api;
        if (!api) throw new Error('reading pictures needs a Connection Profile with a model that can read images');
        const type = ctx?.CONNECT_API_MAP?.[api]?.selected;
        if (type && type !== 'openai') throw new Error('reading pictures needs a Chat Completion connection profile');
    }

    try {
        if (targetProfileId && typeof ctx?.ConnectionManagerRequestService?.sendRequest === 'function') {
            let res = await ctx.ConnectionManagerRequestService.sendRequest(
                targetProfileId,
                messages,
                maxTokens,
                { stream: false, extractData: true, includePreset: true, signal }
            );
            if (typeof res === 'function') {
                let last = null;
                for await (const chunk of res()) {
                    if (signal?.aborted) throw new DOMException('GameFramework worker job aborted.', 'AbortError');
                    last = chunk;
                }
                res = { content: last ? String(last.text || '') : '' };
            }
            return extractAnswerText(res);
        }

        // Fallback: ST generateRaw with direct prompt strings
        if (typeof ctx?.generateRaw === 'function') {
            const sys = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
            const usr = messages.filter(m => m.role !== 'system').map(m => m.content).join('\n\n');
            _internalPromptPending = true;
            const out = await ctx.generateRaw({ prompt: usr, systemPrompt: sys });
            return String(out || '');
        }

        throw new Error('No SillyTavern Connection Manager profile or generateRaw API available.');
    } finally {
        _internalPromptPending = false;
    }
}

/**
 * Calls a System One `/api/v1/decisions` (or compatible `/v1/decisions`) endpoint.
 */
export async function sendDecisionsRequest({
    endpointUrl = 'https://openrouter.ai/api/v1/decisions',
    apiKey = '',
    model = 'liquid/d1.2',
    state = '',
    questions = {},
    sessionId = '',
    signal = null,
    timeoutMs = 8000,
} = {}) {
    if (signal?.aborted) {
        throw new DOMException('GameFramework decisions job aborted.', 'AbortError');
    }
    const url = String(endpointUrl || 'https://openrouter.ai/api/v1/decisions').trim();
    const headers = { 'Content-Type': 'application/json' };
    if (String(apiKey || '').trim()) {
        headers.Authorization = `Bearer ${String(apiKey).trim()}`;
    }

    const abort = new AbortController();
    let timer = null;
    const onParentAbort = () => abort.abort(signal.reason);
    if (signal) signal.addEventListener('abort', onParentAbort, { once: true });
    if (timeoutMs > 0) {
        timer = setTimeout(() => abort.abort(new Error(`Decisions API timed out after ${timeoutMs}ms`)), Math.max(500, Number(timeoutMs)));
    }

    try {
        const body = {
            model: String(model || 'liquid/d1.2').trim() || 'liquid/d1.2',
            state: state === undefined || state === null ? '' : state,
            questions: questions && typeof questions === 'object' ? questions : {},
        };
        if (sessionId) body.session_id = String(sessionId).slice(0, 256);

        const res = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: abort.signal,
        });
        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            const err = new Error(`Decisions API error (${res.status}): ${errText.slice(0, 300) || res.statusText}`);
            err.status = res.status;
            throw err;
        }
        return await res.json();
    } finally {
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onParentAbort);
    }
}

/**
 * Discovers available System One Decisions models from the configured endpoint's /models route.
 */
export async function discoverDecisionModels({
    endpointUrl = 'https://openrouter.ai/api/v1/decisions',
    apiKey = '',
    timeoutMs = 8000,
} = {}) {
    try {
        const rawUrl = String(endpointUrl || 'https://openrouter.ai/api/v1/decisions').trim();
        const modelsUrl = /\/decisions\/?$/i.test(rawUrl)
            ? rawUrl.replace(/\/decisions\/?$/i, '/models?output_modalities=decisions')
            : `${rawUrl.replace(/\/+$/, '')}/models?output_modalities=decisions`;
        const headers = {};
        if (String(apiKey || '').trim()) {
            headers.Authorization = `Bearer ${String(apiKey).trim()}`;
        }
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), Math.max(1000, Number(timeoutMs) || 8000));
        try {
            const res = await fetch(modelsUrl, { method: 'GET', headers, signal: abort.signal });
            if (!res.ok) return { ok: false, error: `HTTP ${res.status}`, models: [] };
            const json = await res.json();
            const list = Array.isArray(json?.data) ? json.data : (Array.isArray(json) ? json : []);
            const models = list
                .filter(m => m && (m.id || m.slug))
                .map(m => ({
                    id: String(m.id || m.slug),
                    name: String(m.name || m.id || m.slug),
                    description: String(m.description || '').slice(0, 140),
                }));
            return { ok: true, models };
        } finally {
            clearTimeout(timer);
        }
    } catch (err) {
        return { ok: false, error: String(err?.message || err), models: [] };
    }
}

/**
 * Lists SillyTavern character cards (preserving exact avatar filename for lazy hydration).
 */
export function listCharacterCards() {
    const ctx = getContext();
    const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
    return chars
        .filter(c => c && typeof c === 'object' && c.name)
        .map(c => {
            const data = c.data && typeof c.data === 'object' ? c.data : {};
            const desc = String(c.description || data.description || '');
            const pers = String(c.personality || data.personality || '');
            const avatar = typeof c.avatar === 'string' ? c.avatar : '';
            const shallow = Boolean(c.shallow === true || (!desc && !pers && avatar && avatar !== 'none'));
            return {
                name: String(c.name || data.name || '').trim(),
                avatar,
                description: desc,
                personality: pers,
                scenario: String(c.scenario || data.scenario || ''),
                first_mes: String(c.first_mes || data.first_mes || ''),
                creator_notes: String(c.creator_notes || data.creator_notes || ''),
                shallow,
            };
        });
}

/**
 * Hydrates a shallow/lazy-loaded character card on demand via POST /api/characters/get.
 */
export async function hydrateCharacterCard(avatarUrl) {
    if (!avatarUrl || avatarUrl === 'none') return null;
    try {
        const res = await fetch('/api/characters/get', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ avatar_url: avatarUrl }),
        });
        if (!res.ok) return null;
        const full = await res.json();
        if (!full || typeof full !== 'object') return null;
        const data = full.data && typeof full.data === 'object' ? full.data : {};
        return {
            ...full,
            name: String(full.name || data.name || '').trim(),
            avatar: typeof full.avatar === 'string' && full.avatar ? full.avatar : avatarUrl,
            description: String(full.description || data.description || ''),
            personality: String(full.personality || data.personality || ''),
            scenario: String(full.scenario || data.scenario || ''),
            first_mes: String(full.first_mes || data.first_mes || ''),
            creator_notes: String(full.creator_notes || data.creator_notes || ''),
            shallow: false,
        };
    } catch {
        return null;
    }
}

/**
 * Lists saved SillyTavern personas safely (returns [] outside ST).
 */
export async function listSillyTavernPersonas() {
    try {
        const [{ user_avatar }, { power_user }] = await Promise.all([
            import('../../../../../personas.js'),
            import('../../../../../power-user.js'),
        ]);
        const personas = power_user?.personas || {};
        const descs = power_user?.persona_descriptions || {};
        return Object.entries(personas).map(([avatarId, name]) => ({
            avatarId,
            name: String(name || '').trim(),
            description: String(descs[avatarId]?.description ?? (user_avatar === avatarId ? power_user.persona_description : '') ?? '').trim(),
            isActive: avatarId === user_avatar,
        })).filter(p => p.name || p.description);
    } catch {
        return [];
    }
}

export async function getActiveSillyTavernPersona() {
    const all = await listSillyTavernPersonas();
    return all.find(p => p.isActive) || null;
}

/**
 * Finds or creates a SillyTavern persona, activates it, and optionally locks it to the chat.
 * Preserves existing description when `preserveExistingDescription` is true.
 */
export async function activateSillyTavernPersona(name, { preserveExistingDescription = false, lockToChat = true } = {}) {
    const trimmed = String(name || '').replace(/['"\\]/g, '').trim();
    if (!trimmed) return { ok: false, error: 'Missing persona name' };
    try {
        const [
            { initPersona, setUserAvatar, getUserAvatars, setPersonaDescription, user_avatar, persona_description_positions },
            { findPersona },
            { power_user },
        ] = await Promise.all([
            import('../../../../../personas.js'),
            import('../../../../../utils.js'),
            import('../../../../../power-user.js'),
        ]);

        const existing = typeof findPersona === 'function'
            ? findPersona({ name: trimmed, preferCurrentPersona: preserveExistingDescription, quiet: true })
            : null;

        let avatarId;
        if (existing?.avatar) {
            avatarId = existing.avatar;
            const storedDesc = power_user.persona_descriptions?.[avatarId]?.description
                ?? (user_avatar === avatarId ? power_user.persona_description : '');
            const nextDesc = preserveExistingDescription ? String(storedDesc || '') : '';
            if (!power_user.persona_descriptions) power_user.persona_descriptions = {};
            if (!power_user.persona_descriptions[avatarId]) {
                power_user.persona_descriptions[avatarId] = {
                    description: nextDesc,
                    position: persona_description_positions?.IN_PROMPT ?? 0,
                    depth: 4,
                    role: 0,
                    lorebook: '',
                    connections: [],
                    title: '',
                };
            } else {
                power_user.persona_descriptions[avatarId].description = nextDesc;
            }
            if (user_avatar === avatarId) power_user.persona_description = nextDesc;
        } else {
            avatarId = `${Date.now()}-${trimmed.replace(/[^a-zA-Z0-9]/g, '') || 'pc'}.png`;
            if (typeof initPersona === 'function') {
                await initPersona(avatarId, trimmed, '', '');
            }
        }

        if (typeof setUserAvatar === 'function') await setUserAvatar(avatarId);
        if (typeof setPersonaDescription === 'function') setPersonaDescription();
        if (typeof getUserAvatars === 'function') await getUserAvatars(true, avatarId).catch(() => {});

        if (lockToChat) {
            const ctx = getContext();
            if (typeof ctx?.executeSlashCommandsWithOptions === 'function') {
                await ctx.executeSlashCommandsWithOptions('/persona-lock').catch(() => {});
            }
        }
        return { ok: true, avatarId };
    } catch (err) {
        return { ok: false, error: String(err?.message || err) };
    }
}

/**
 * Uploads a base64 portrait file via SillyTavern's /api/files/upload to keep extension_settings lean.
 */
export async function uploadLibraryPortraitFile(filename, base64Data) {
    if (!filename || !base64Data) return null;
    try {
        const res = await fetch('/api/files/upload', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ name: filename, data: base64Data }),
        });
        if (!res.ok) return null;
        const json = await res.json();
        return json?.path || null;
    } catch {
        return null;
    }
}

export function getActiveCharacterIdentity() {
    const ctx = getContext();
    if (ctx?.groupId) return `group::${ctx.groupId}`;
    const char = ctx?.characters?.[ctx?.characterId];
    if (char?.avatar) return `char::${char.avatar}`;
    return 'default';
}
