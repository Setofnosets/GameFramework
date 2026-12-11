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

import { extension_settings, getContext } from '../../../../../extensions.js';
import { getRequestHeaders } from '../../../../../../script.js';

let _internalLlmCallActive = false;
export function isInternalLlmCallActive() {
    return _internalLlmCallActive;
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

    _internalLlmCallActive = true;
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
            const out = await ctx.generateRaw({ prompt: usr, systemPrompt: sys });
            return String(out || '');
        }

        throw new Error('No SillyTavern Connection Manager profile or generateRaw API available.');
    } finally {
        _internalLlmCallActive = false;
    }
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
