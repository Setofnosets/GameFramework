/**
 * Keeps XP and character levels out of story replies while no system uses them. Cards and chat presets
 * often make the narrator end replies with a status footer ("Day 2 | Docks | Lv. 3 | XP: 120/300"), and it
 * keeps copying the footer from earlier replies. The footer itself is left alone; only XP / level goes.
 * Pure JS, zero DOM/SillyTavern dependencies.
 */

import { isXpOrLevelName, resolveAllTrackers } from '../../modules/custom-trackers.js';

/** True when nothing in this campaign uses XP or levels: no RPG Sheet, card scripts, MVU card or own XP tracker. */
export function isXpFreeStory(config, state = {}) {
    if (!config?.modules || config.modules.rpgSheet || config.modules.scripting || config.scripts?.mvuCoexistence) return false;
    if (!config.modules.customTrackers) return true;
    return !resolveAllTrackers(state.customTrackers, config)
        .filter(t => t.status !== 'archived')
        .some(t => isXpOrLevelName(t.name) || (t.fields || []).some(f => isXpOrLevelName(f.label || f.id)));
}

export const NO_XP_RULE = 'This story has no XP or character levels. Never add XP, experience points or a level to a reply, including in any status line, header or footer, even if earlier replies or other instructions show them.';

const NUM = '[+-]?\\d[\\d,.]*(?:\\s*(?:/|of)\\s*\\d[\\d,.]*)?\\s*%?';
const XP = '(?:xp|exp|experience(?:\\s+points?)?)';
const LVL = '(?:(?:character|player)\\s+)?(?:level|lvl|lv)\\.?';
const ONE = `(?:${XP}\\s*[:=-]?\\s*${NUM}|${NUM}\\s*${XP}|${LVL}\\s*[:=-]?\\s*${NUM})(?:\\s*${XP})?`;
/** A whole status entry that is only XP and/or level: "XP: 120/300", "Lv. 3 (120/300 XP)", "+20 XP". */
const XP_ENTRY = new RegExp(`^${ONE}(?:\\s*[(,\\-]?\\s*${ONE}\\)?)*$`, 'i');

/** Entry text without markdown, tags, brackets or icons around it. */
function bare(entry) {
    return entry
        .replace(/<[^>]*>/g, '')
        .replace(/[*_`~[\]{}]/g, '')
        .replace(/^[^\p{L}\p{N}+-]+/u, '')
        .replace(/^-\s+/, '')
        .replace(/[\s.;]+$/, '')
        .trim();
}

const isXpEntry = (entry) => XP_ENTRY.test(bare(entry));

/** Wrappers around a whole line (tags, brackets, quote marks), kept when an entry inside is removed. */
const LINE = /^((?:\s|>|\[|\(|<[^>]*>)*)(.*?)((?:\s|\]|\)|<[^>]*>)*)$/;

function cleanLine(line) {
    if (!/\b(?:xp|exp|experience|level|lvl|lv)\b/i.test(line) || !/\d/.test(line)) return line;
    if (isXpEntry(line)) return null;
    const [, open, inner, close] = line.match(LINE) || [];
    const parts = String(inner || '').split(/(\s*[|•·]\s*)/);
    if (parts.length < 3) return line;
    const kept = [];
    let dropped = false;
    for (let i = 0; i < parts.length; i += 2) {
        if (isXpEntry(parts[i])) { dropped = true; continue; }
        if (kept.length) kept.push(parts[i - 1]);
        kept.push(parts[i]);
    }
    if (!dropped) return line;
    return kept.some(p => bare(p)) ? `${open}${kept.join('')}${close}` : null;
}

/** Removes XP / level entries from status lines. Ordinary prose is never touched. */
export function stripXpFromStatusLines(text) {
    const src = String(text ?? '');
    const lines = src.split('\n');
    const out = lines.map(cleanLine);
    return out.every((l, i) => l === lines[i]) ? src : out.filter(l => l !== null).join('\n');
}

/** Cleans narrator messages in the outgoing prompt copy; changed messages are new objects, the chat is not edited. */
export function stripXpFromChat(messages) {
    return messages.map(m => {
        if (!m || m.is_user || typeof m.mes !== 'string') return m;
        const mes = stripXpFromStatusLines(m.mes);
        return mes === m.mes ? m : { ...m, mes };
    });
}
