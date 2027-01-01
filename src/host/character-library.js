/**
 * Host Global Character Library Controller.
 * Persists to extension_settings.game_framework.portableNpcLibrary,
 * externalizes local/data-URL portraits via /api/files/upload (with scaled thumbnail fallback),
 * and handles .gfchar.json / .mnpc.json file export & import.
 */

import { getSettingsRoot } from './storage.js';
import { normalizeGroups, groupFor, linkInGroups, unlinkInGroups, removeMemberFromGroups } from '../core/entities/form-groups.js';
import { saveSettingsDebounced, uploadLibraryPortraitFile } from './st.js';
import {
    createLibraryCharacterRecord,
    findLibraryCharacterById,
    findLibraryCharacterByName,
    uniqueLibraryCharacterName,
    upsertLibraryCharacter,
    removeLibraryCharacter,
    serializeLibraryCharacter,
    serializeLibraryPack,
    parseImportedCharacterPackages,
    portraitPayloadFromDataUrl,
    slugifyCharacterName,
    sanitizePortraitRef,
} from '../core/entities/character-library.js';

export function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('Failed to read image'));
        reader.readAsDataURL(blob);
    });
}

export async function fetchPortraitAsDataUrl(src) {
    const clean = sanitizePortraitRef(src);
    if (!clean) return '';
    if (clean.startsWith('data:image/')) return clean;
    try {
        const res = await fetch(clean);
        if (!res.ok) return '';
        const blob = await res.blob();
        const dataUrl = await blobToDataUrl(blob);
        return dataUrl.startsWith('data:image/') ? dataUrl : '';
    } catch {
        return '';
    }
}

/** Re-encodes an image as JPEG with its longest side at most `maxDim`. `background` fills transparent areas. */
export async function downscaleDataUrl(dataUrl, maxDim = 256, { background = '' } = {}) {
    if (typeof document === 'undefined' || typeof Image === 'undefined') return dataUrl;
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
            try {
                const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
                const w = Math.max(1, Math.round((img.width || maxDim) * scale));
                const h = Math.max(1, Math.round((img.height || maxDim) * scale));
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const g = canvas.getContext('2d');
                if (g && background) {
                    g.fillStyle = background;
                    g.fillRect(0, 0, w, h);
                }
                g?.drawImage(img, 0, 0, w, h);
                resolve(canvas.toDataURL('image/jpeg', 0.82));
            } catch {
                resolve(dataUrl);
            }
        };
        img.onerror = () => resolve(dataUrl);
        img.src = dataUrl;
    });
}

export async function persistLibraryPortrait(src, name = 'character') {
    const clean = sanitizePortraitRef(src);
    if (!clean) return '';
    if (!clean.startsWith('data:image/')) return clean;
    const payload = portraitPayloadFromDataUrl(clean);
    if (!payload) return '';
    const ext = payload.mime.includes('png') ? 'png' : payload.mime.includes('webp') ? 'webp' : 'jpg';
    const filename = `gf_char_${slugifyCharacterName(name)}_${Date.now()}.${ext}`;
    const uploaded = await uploadLibraryPortraitFile(filename, payload.data);
    if (uploaded) return uploaded;
    return await downscaleDataUrl(clean, 256);
}

// ── Form groups (linked forms of the same character) ─────────────────────

export function listFormGroups() {
    return normalizeGroups(getSettingsRoot().npcFormGroups);
}

export function getFormGroupFor(libraryId) {
    return groupFor(listFormGroups(), libraryId);
}

/** Saves a link between two Library characters (creating/merging groups). */
export function saveLibraryFormLink(link) {
    const root = getSettingsRoot();
    const res = linkInGroups(root.npcFormGroups, link);
    root.npcFormGroups = res.groups;
    saveSettingsDebounced();
    return res;
}

/** Deletes the Library link joining two Library characters (either direction). */
export function deleteLibraryFormLinkBetween(a, b) {
    const g = groupFor(listFormGroups(), a);
    const l = g?.links.find(x => (x.from === a && x.to === b) || (x.from === b && x.to === a));
    if (l) deleteLibraryFormLink(l.id);
    return Boolean(l);
}

export function deleteLibraryFormLink(linkId) {
    const root = getSettingsRoot();
    root.npcFormGroups = unlinkInGroups(root.npcFormGroups, linkId);
    saveSettingsDebounced();
}

export function listLibraryCharacters() {
    const root = getSettingsRoot();
    return Array.isArray(root.portableNpcLibrary) ? root.portableNpcLibrary : [];
}

export function getLibraryCharacter(id) {
    return findLibraryCharacterById(listLibraryCharacters(), id);
}

export function findLibraryCharacter(name) {
    return findLibraryCharacterByName(listLibraryCharacters(), name);
}

export async function saveCharacterToLibrary(recordInput, { overwriteId = '', portraitSrc = undefined } = {}) {
    const root = getSettingsRoot();
    const current = Array.isArray(root.portableNpcLibrary) ? root.portableNpcLibrary : [];
    const existing = overwriteId ? findLibraryCharacterById(current, overwriteId) : null;
    let portrait = existing?.portrait || sanitizePortraitRef(recordInput?.portrait);
    if (portraitSrc !== undefined) {
        portrait = portraitSrc ? await persistLibraryPortrait(portraitSrc, recordInput?.name) : '';
    } else if (portrait && portrait.startsWith('data:image/')) {
        portrait = await persistLibraryPortrait(portrait, recordInput?.name);
    }

    const normalized = createLibraryCharacterRecord({
        ...recordInput,
        id: overwriteId || recordInput?.id,
        portrait,
    });
    const { list, record } = upsertLibraryCharacter(current, normalized, { overwriteId });
    root.portableNpcLibrary = list;
    saveSettingsDebounced();
    return record;
}

export function deleteLibraryCharacter(id) {
    const root = getSettingsRoot();
    const current = Array.isArray(root.portableNpcLibrary) ? root.portableNpcLibrary : [];
    const { list, removed } = removeLibraryCharacter(current, id);
    if (!removed) return false;
    root.portableNpcLibrary = list;
    root.npcFormGroups = removeMemberFromGroups(root.npcFormGroups, id);
    saveSettingsDebounced();
    return true;
}

function downloadJsonFile(filename, obj) {
    if (typeof document === 'undefined') return;
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

export async function exportLibraryCharacterToFile(id) {
    const rec = getLibraryCharacter(id);
    if (!rec) return false;
    const dataUrl = rec.portrait ? await fetchPortraitAsDataUrl(rec.portrait) : '';
    const pkg = serializeLibraryCharacter(rec, dataUrl);
    downloadJsonFile(`gf_char_${slugifyCharacterName(rec.name)}.gfchar.json`, pkg);
    return true;
}

export async function exportLibraryPackToFile(ids = null) {
    const all = listLibraryCharacters();
    const chosen = Array.isArray(ids) && ids.length ? all.filter(c => ids.includes(c.id)) : all;
    if (!chosen.length) return false;
    const items = [];
    for (const rec of chosen) {
        const portraitDataUrl = rec.portrait ? await fetchPortraitAsDataUrl(rec.portrait) : '';
        items.push({ record: rec, portraitDataUrl });
    }
    downloadJsonFile(`gf_characters_pack_${Date.now()}.gfchar.json`, serializeLibraryPack(items));
    return true;
}

export async function importLibraryPackagesFromText(text) {
    const parsed = parseImportedCharacterPackages(text);
    if (!parsed.ok) return { ok: false, imported: [], error: parsed.error };
    const imported = [];
    for (const item of parsed.items) {
        const uniqueName = uniqueLibraryCharacterName(item.record.name, listLibraryCharacters());
        const saved = await saveCharacterToLibrary(
            { ...item.record, name: uniqueName },
            { portraitSrc: item.portraitSrc || '' },
        );
        imported.push(saved);
    }
    return { ok: true, imported, error: null };
}
