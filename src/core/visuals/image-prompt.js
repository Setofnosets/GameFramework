/**
 * Outfit-Aware Portrait & Scene Image Prompt Composer + Fingerprint Deduplication.
 * Combines permanent NPC `imageTags` with live World State `outfit`, `mood`, `location`, `weather`, and `time`.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { parseTime } from '../time/clock.js';

export function timeLightingCue(timeStr) {
    const p = parseTime(timeStr);
    if (!p) return 'natural lighting';
    const h = p.hour;
    if (h >= 5 && h < 9) return 'soft morning sunlight, dawn glow';
    if (h >= 9 && h < 16) return 'bright daylight, crisp shadows';
    if (h >= 16 && h < 19) return 'warm golden hour lighting, long shadows';
    if (h >= 19 && h < 21) return 'twilight dusk, ambient lanterns';
    return 'nighttime, moonlight, dramatic lantern lighting';
}

function simpleHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
}

export function composePortraitPrompt({ npc = {}, castEntry = {}, world = {}, stylePrefix = 'masterpiece, detailed illustration' }) {
    const parts = [
        stylePrefix,
        'character portrait',
        npc.imageTags || npc.appearance || npc.name || castEntry.name || 'character',
        castEntry.outfit ? `wearing ${castEntry.outfit}` : '',
        castEntry.mood ? `expression: ${castEntry.mood}` : '',
        castEntry.position ? `pose: ${castEntry.position}` : '',
        world.location ? `background: ${world.location}` : '',
        world.weather ? world.weather : '',
        timeLightingCue(world.time),
    ].map(s => String(s || '').trim()).filter(Boolean);

    const prompt = parts.join(', ');
    return { prompt, fingerprint: simpleHash(prompt) };
}

export function composeScenePrompt({ world = {}, npcs = {}, stylePrefix = 'masterpiece, atmospheric environment art' }) {
    const present = Object.values(world.cast || {})
        .filter(c => c.presence === 'present')
        .slice(0, 3)
        .map(c => `${c.name}${c.outfit ? ` (${c.outfit})` : ''}`);

    const parts = [
        stylePrefix,
        world.location || 'scenic fantasy courtyard',
        world.weather || '',
        timeLightingCue(world.time),
        present.length ? `characters present: ${present.join(', ')}` : '',
    ].map(s => String(s || '').trim()).filter(Boolean);

    const prompt = parts.join(', ');
    return { prompt, fingerprint: simpleHash(prompt) };
}

export function shouldAutoGenerateVisual({
    triggerMode = 'manual',
    lastFingerprint = '',
    nextFingerprint = '',
    turnCount = 0,
    everyNTurns = 3,
} = {}) {
    if (triggerMode === 'manual') return false;
    if (!nextFingerprint || nextFingerprint === lastFingerprint) return false;
    if (triggerMode === 'on_change') return true;
    if (triggerMode === 'every_n') {
        return turnCount > 0 && turnCount % Math.max(1, Number(everyNTurns) || 3) === 0;
    }
    return false;
}
