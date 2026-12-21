/**
 * Outfit-Aware Portraits & Scene View Image Generation Controller.
 * Dispatches to SillyTavern's native /sd slash command when available, or returns
 * the composed outfit-aware prompt cleanly when no SD backend is configured.
 */

import { getContext, saveMetadataDebounced } from './st.js';
import { whoIs } from '../core/entities/names.js';
import { composePortraitPrompt, composeScenePrompt, shouldAutoGenerateVisual } from '../core/visuals/image-prompt.js';

export function createVisualsController({ store, getConfig, onUpdated }) {
    function getSceneCache() {
        const meta = getContext()?.chatMetadata;
        if (!meta) return { lastPrompt: '', lastUrl: '', lastFingerprint: '' };
        if (!meta.gf_scene_view) meta.gf_scene_view = { lastPrompt: '', lastUrl: '', lastFingerprint: '' };
        return meta.gf_scene_view;
    }

    async function invokeStSd(prompt) {
        const ctx = getContext();
        const cfg = getConfig();
        const cmd = `/sd ${cfg.visuals?.sdQuiet !== false ? 'quiet=true ' : ''}${prompt}`;
        try {
            if (typeof ctx?.executeSlashCommandsWithOptions === 'function') {
                const res = await ctx.executeSlashCommandsWithOptions(cmd);
                const url = typeof res?.pipe === 'string' && /^(https?:\/\/|\/|data:image\/)/i.test(res.pipe.trim())
                    ? res.pipe.trim()
                    : '';
                return { ok: true, url, prompt };
            }
        } catch (err) {
            return { ok: false, url: '', prompt, error: err?.message || 'SD unavailable' };
        }
        return { ok: true, url: '', prompt, note: 'Prompt composed (no active ST /sd backend)' };
    }

    function previewScenePrompt() {
        const cfg = getConfig();
        return composeScenePrompt({
            world: store.getState('world'),
            npcs: store.getState('npcs')?.records || {},
            stylePrefix: cfg.visuals?.stylePrefix || 'masterpiece, atmospheric environment art',
        });
    }

    function previewPortraitPrompt(npcName) {
        const cfg = getConfig();
        const world = store.getState('world') || {};
        const npcs = store.getState('npcs')?.records || {};
        const npcKey = whoIs(npcs, npcName, { nickname: true });
        const castKey = whoIs(world.cast || {}, npcName, { nickname: true });
        return composePortraitPrompt({
            npc: npcKey ? npcs[npcKey] : { name: npcName },
            castEntry: castKey ? world.cast[castKey] : { name: npcName },
            world,
            stylePrefix: cfg.visuals?.stylePrefix || 'masterpiece, detailed illustration',
        });
    }

    async function generateSceneImage() {
        const { prompt, fingerprint } = previewScenePrompt();
        const res = await invokeStSd(prompt);
        const cache = getSceneCache();
        cache.lastPrompt = prompt;
        cache.lastFingerprint = fingerprint;
        if (res.url) cache.lastUrl = res.url;
        saveMetadataDebounced();
        onUpdated?.();
        return res;
    }

    async function generateNpcPortrait(npcName) {
        const { prompt } = previewPortraitPrompt(npcName);
        const res = await invokeStSd(prompt);
        if (res.url) {
            const npcs = store.getState('npcs')?.records || {};
            const key = whoIs(npcs, npcName, { nickname: true });
            if (key) {
                store.recordUserEdit('npcs', {
                    delta: { update: [{ key, field: 'portrait', op: '~', value: res.url }] },
                    summary: `Updated portrait for ${npcName}`,
                });
            }
        }
        onUpdated?.();
        return res;
    }

    async function maybeAutoGenerateScene(turnCount = 0) {
        const cfg = getConfig();
        const triggerMode = cfg.visuals?.autoTrigger || 'manual';
        if (triggerMode === 'manual') return null;
        const { fingerprint } = previewScenePrompt();
        const cache = getSceneCache();
        const shouldRun = shouldAutoGenerateVisual({
            triggerMode,
            lastFingerprint: cache.lastFingerprint || '',
            nextFingerprint: fingerprint,
            turnCount,
            everyNTurns: cfg.visuals?.everyNTurns ?? 3,
        });
        if (!shouldRun) return null;
        return await generateSceneImage();
    }

    return {
        getSceneCache,
        previewScenePrompt,
        previewPortraitPrompt,
        generateSceneImage,
        generateNpcPortrait,
        maybeAutoGenerateScene,
    };
}
