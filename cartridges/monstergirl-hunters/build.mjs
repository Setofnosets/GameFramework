/**
 * Builds the script, the cartridge and the GameFramework edition of the narrator card in examples/.
 *
 *   node cartridges/monstergirl-hunters/build.mjs [path/to/monstergirl-hunters.json] [path/to/monstergirl-hunters-gm.json]
 *
 * With a lorebook path, data.json is regenerated from it first. Without one, the checked-in
 * data.json is used, so the script can be rebuilt without the lorebook at hand. The card edition is
 * only rebuilt when the original card is given.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { exportScriptJson } from '../../src/core/scripting/script-schema.js';
import { exportCartridge } from '../../src/core/config/cartridges.js';
import { CARTRIDGE, buildCard } from './card.mjs';
import { ALIASES, ANNOTATIONS, ICONS, MORE_NAMES, NAMES, TEMPLES, genericRaceLaws } from './laws.mjs';

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const SECTIONS = { sub: /^Subjugation:$/, tol: /^Toleration:$/, gear: /^Tier unlocks:$/, asc: /^Ascendancy — (.+):$/, conq: /^Conquest — (.+):$/ };

const splitList = (text) => text.split(/,(?![^(]*\))/).map(s => s.trim()).filter(Boolean);

function parseRace(content) {
    const desc = content.match(/what_it_is>\n([\s\S]*?)\n<\//)?.[1].trim() || '';
    const out = { desc, sub: [], tol: [], gear: [], asc: [], conq: [], paths: {} };
    let section = '';
    for (const line of content.split('\n').map(l => l.trim())) {
        const header = Object.keys(SECTIONS).find(key => SECTIONS[key].test(line));
        if (header) {
            section = header;
            const title = line.match(SECTIONS[header])[1];
            if (title) out.paths[section] = { title, blurb: '' };
            continue;
        }
        if (!section || !line || line.startsWith('<')) continue;
        if (section === 'gear') {
            const m = line.match(/^\d\.\s*(.+)$/);
            if (m) out.gear.push(splitList(m[1]));
        } else if (section === 'sub' || section === 'tol') {
            const m = line.match(/^- ([^:]+):\s*(.+)$/);
            if (m) out[section].push({ name: m[1].trim(), effect: m[2].trim() });
        } else {
            const m = line.match(/^- \d\. (.+?) \(Req: (.+?)\): (.+)$/);
            if (m) out[section].push({ name: m[1], reqText: m[2], effect: m[3] });
            else out.paths[section].blurb = line.replace(/\s*(Ranks above Noble|Castes below Slave):.*$/, '');
        }
    }
    return out;
}

function parseClasses(content) {
    const classes = {};
    for (const line of content.split('\n')) {
        const m = line.match(/^- ([^:]+)(?::\s*(.*))?$/);
        if (!m) continue;
        const body = m[2] || '';
        const avail = body.match(/^Available for ([^.:(]+)(?:\((?:Ascendancy|Conquest)\))?[.:]?\s*(.*)$/);
        classes[m[1].trim()] = {
            races: avail ? splitList(avail[1]) : [],
            skills: splitList(avail ? avail[2] : body),
        };
    }
    return classes;
}

export function buildData(lorebook) {
    const entries = Object.values(lorebook.entries);
    const find = (comment) => {
        const e = entries.find(x => x.comment === comment);
        if (!e) throw new Error(`Lorebook entry missing: ${comment}`);
        return e.content;
    };
    const classText = find('[Concept] Classes');
    const classes = parseClasses(classText);
    const problems = [];
    const races = {};

    for (const [race, note] of Object.entries(ANNOTATIONS)) {
        const content = find(`[Concept] ${note.entry}`);
        const parsed = parseRace(content);
        const haystack = `${content}\n${classText}`.toLowerCase();
        const check = (name, where) => {
            if (!haystack.includes(name.toLowerCase())) problems.push(`${race} ${where}: "${name}" is not in the lorebook`);
        };
        for (const name of [note.leader, ...(note.breakIn.gear || []), ...(note.breakIn.body || [])]) check(name, 'leader');
        if (parsed.gear.length !== 5) problems.push(`${race}: expected 5 gear tiers, found ${parsed.gear.length}`);
        for (const branch of ['sub', 'tol', 'asc', 'conq']) {
            if (parsed[branch].length !== 5 || note[branch].length !== 5) {
                problems.push(`${race} ${branch}: expected 5 laws, lorebook has ${parsed[branch].length}, laws.mjs has ${note[branch].length}`);
                continue;
            }
            parsed[branch] = parsed[branch].map((law, i) => {
                const a = note[branch][i];
                const names = [
                    ...['ranks', 'items', 'classes', 'grants', 'actions'].flatMap(key => a[key] || []),
                    ...(a.buildings || []).map(b => [b].flat()[0]),
                    ...(a.title ? [a.title] : []),
                ];
                for (const n of names) check(n, `${branch} ${i + 1}`);
                for (const cls of a.classes || []) classes[cls] ??= { races: [race], skills: [] };
                return { ...law, ...a };
            });
        }
        races[race] = { icon: ICONS[race], full: true, leader: note.leader, breakIn: note.breakIn, good: note.good, ...parsed };
    }

    const listed = [...find('[Concept] Monster Girls').matchAll(/^- (\w+)$/gm)].map(m => m[1]);
    for (const race of Object.keys(ANNOTATIONS)) {
        if (!listed.includes(race)) problems.push(`${race} is not in the race list`);
    }
    for (const race of listed.filter(r => !races[r])) {
        races[race] = {
            icon: ICONS[race] || '✦', full: false, desc: '', gear: [], paths: {}, asc: [], conq: [],
            sub: genericRaceLaws(race, 'sub'), tol: genericRaceLaws(race, 'tol'),
        };
    }

    const temples = {};
    for (const id of TEMPLES) {
        const entry = entries.find(x => x.comment === `[Faction] Temple of ${id}`);
        const tiers = entry
            ? [...entry.content.matchAll(/^\d\. (.+)$/gm)].map(m => splitList(m[1]).filter(x => !x.startsWith('Clergy of')))
            : [];
        if (entry && tiers.length !== 5) problems.push(`Temple of ${id}: expected 5 tiers, found ${tiers.length}`);
        if (!classes[`Cleric of ${id}`]) problems.push(`No Cleric of ${id} class`);
        else if (entry) classes[`Paladin of ${id}`] ??= { races: classes[`Cleric of ${id}`].races, skills: [] };
        temples[id] = { tiers };
    }

    if (problems.length) throw new Error(`Lorebook and laws.mjs disagree:\n- ${problems.join('\n- ')}`);
    return { races, classes, temples, aliases: ALIASES, names: NAMES, moreNames: MORE_NAMES };
}

/** Puts the data into the engine source; the sandbox runs scripts as one self-contained text. */
export async function buildScript(data) {
    const { SCRIPT_META } = await import('./script-meta.mjs');
    const engine = ['./engine.js', './world.js', './events.js'].map(file => fs.readFileSync(here(file), 'utf8').replace(/\r\n/g, '\n')).join('\n');
    const marker = '/*__DATA__*/ null';
    if (!engine.includes(marker)) throw new Error('engine.js has no data marker');
    return exportScriptJson({ ...SCRIPT_META, code: engine.replace(marker, () => JSON.stringify(data)) });
}

/** The script plus the settings it expects, importable in one step. */
export function buildCartridge(scriptJson) {
    const { format, schemaVersion, ...script } = JSON.parse(scriptJson);
    const cartridge = exportCartridge({ ...CARTRIDGE, scripts: { library: [script] }, groups: ['blueprints', 'trackers', 'writing', 'scripts'] });
    // A fixed date, so that rebuilding unchanged sources changes nothing.
    cartridge.exportedAt = '2026-12-13T00:00:00.000Z';
    return JSON.stringify(cartridge, null, 2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    if (process.argv[2]) {
        const lorebook = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
        fs.writeFileSync(here('./data.json'), `${JSON.stringify(buildData(lorebook), null, 1)}\n`);
    }
    const data = JSON.parse(fs.readFileSync(here('./data.json'), 'utf8'));
    const scriptJson = await buildScript(data);
    const out = (name, text) => fs.writeFileSync(here(`../../examples/${name}`), `${text}\n`);
    out('monstergirl-hunters.script.json', scriptJson);
    out('monstergirl-hunters.cartridge.json', buildCartridge(scriptJson));
    if (process.argv[3]) out('monstergirl-hunters-gm.card.json', JSON.stringify(buildCard(JSON.parse(fs.readFileSync(process.argv[3], 'utf8'))), null, 4));
    console.log(`Built ${Object.keys(data.races).length} races, ${Object.keys(data.classes).length} classes, ${Object.keys(data.temples).length} temples.`);
}
