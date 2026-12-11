/**
 * Library-level form groups (Roadmap step 2): link Library characters that are forms of the same
 * person once, and every chat that imports any member gets the whole group.
 *   group = { id, members: [libraryId], links: [{ id, from, to, trigger, direction, mode, steer }] }
 * Link endpoints are Library ids, which are also the chat-side form ids.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import { normalizeLink, normalizeForm } from './npc-forms.js';
import { libraryRecordToNpcRecord } from './character-library.js';

function newGroupId() {
    return `fg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function normalizeGroups(list) {
    return (Array.isArray(list) ? list : [])
        .filter(g => g && Array.isArray(g.members))
        .map(g => ({
            id: String(g.id || newGroupId()),
            members: [...new Set(g.members.map(String).filter(Boolean))],
            links: (Array.isArray(g.links) ? g.links : []).map(l => normalizeLink(l)),
        }))
        .filter(g => g.members.length > 1 || g.links.length);
}

export function groupFor(groups, libraryId) {
    return (groups || []).find(g => g.members.includes(libraryId)) || null;
}

/**
 * Adds/updates a link between two Library characters, merging their groups if needed.
 * Returns { groups, group, link }.
 */
export function linkInGroups(groups, rawLink) {
    const link = normalizeLink(rawLink);
    if (!link.from || !link.to || link.from === link.to) return { groups: normalizeGroups(groups), group: null, link: null };
    let list = normalizeGroups(deepClone(groups || []));
    const ga = groupFor(list, link.from);
    const gb = groupFor(list, link.to);
    let group;
    if (ga && gb && ga !== gb) {
        group = { id: ga.id, members: [...new Set([...ga.members, ...gb.members])], links: [...ga.links, ...gb.links] };
        list = list.filter(g => g !== ga && g !== gb).concat(group);
    } else {
        group = ga || gb;
        if (!group) {
            group = { id: newGroupId(), members: [], links: [] };
            list.push(group);
        }
        group.members = [...new Set([...group.members, link.from, link.to])];
    }
    const idx = group.links.findIndex(l => l.id === link.id
        || (l.from === link.from && l.to === link.to)
        || ((l.direction === 'two_way' || link.direction === 'two_way') && l.from === link.to && l.to === link.from));
    if (idx === -1) group.links.push(link);
    else group.links[idx] = { ...link, id: group.links[idx].id };
    return { groups: list, group, link: group.links[idx === -1 ? group.links.length - 1 : idx] };
}

/** Removes a link; members that end up unlinked leave the group. */
export function unlinkInGroups(groups, linkId) {
    const list = normalizeGroups(deepClone(groups || []));
    for (const g of list) {
        const before = g.links.length;
        g.links = g.links.filter(l => l.id !== linkId);
        if (g.links.length !== before) {
            const linked = new Set(g.links.flatMap(l => [l.from, l.to]));
            g.members = g.members.filter(m => linked.has(m));
        }
    }
    return list.filter(g => g.members.length > 1);
}

/** Drops a deleted Library character from all groups. */
export function removeMemberFromGroups(groups, libraryId) {
    const list = normalizeGroups(deepClone(groups || []));
    for (const g of list) {
        g.links = g.links.filter(l => l.from !== libraryId && l.to !== libraryId);
        const linked = new Set(g.links.flatMap(l => [l.from, l.to]));
        g.members = g.members.filter(m => m !== libraryId && linked.has(m));
    }
    return list.filter(g => g.members.length > 1 && g.links.length);
}

/** Library record → chat form snapshot. */
export function libraryRecordToForm(libRec) {
    const npc = libraryRecordToNpcRecord(libRec);
    return normalizeForm({ ...npc, id: libRec.id, label: libRec.name, libraryId: libRec.id });
}

/**
 * Builds chat-side form data for a group.
 * Members missing from `libRecords` are skipped (and their links dropped).
 */
export function buildFormsFromGroup(group, libRecords = [], startId = '') {
    if (!group) return null;
    const byId = new Map(libRecords.map(r => [r.id, r]));
    const forms = group.members.filter(id => byId.has(id)).map(id => libraryRecordToForm(byId.get(id)));
    if (forms.length < 2) return null;
    const ids = new Set(forms.map(f => f.id));
    return {
        forms,
        formLinks: group.links.filter(l => ids.has(l.from) && ids.has(l.to)).map(l => ({ ...l })),
        activeFormId: ids.has(startId) ? startId : forms[0].id,
    };
}
