/**
 * Campaign grounding for the class-system compilers. Pure.
 *
 * Builds a short "Campaign Records" block from what this chat already knows: the PC sheet, party
 * members and NPC Bank records. Only records that are clearly about the target (whole-word match on
 * the race/form/class name, or owned by a named character) are included, so one unusual species in
 * the chat does not leak its traits into an unrelated race.
 */

// Words too generic to match on their own ("Blood Elf" should not pull in every "blood" mention).
const GENERIC_TOKENS = new Set([
    'race', 'races', 'folk', 'kin', 'kind', 'people', 'blood', 'born', 'form', 'forms', 'aspect',
    'high', 'low', 'elder', 'lesser', 'greater', 'true', 'half', 'dark', 'light', 'shadow', 'beast',
    'human', 'humans', 'class', 'mage', 'knight', 'the', 'and', 'with', 'from', 'lineage', 'bloodline',
]);

const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const lower = (v) => clean(v).toLowerCase();

function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function containsWholeTerm(haystack, term) {
    const h = lower(haystack);
    const t = lower(term);
    if (!h || !t) return false;
    return new RegExp(`(^|[^a-z0-9])${escapeRegex(t)}([^a-z0-9]|$)`, 'i').test(h);
}

/** Distinctive tokens of a target name: length ≥ 4 and not generic. */
export function distinctiveTokens(name) {
    return lower(name).split(/[^a-z0-9]+/).filter(t => t.length >= 4 && !GENERIC_TOKENS.has(t));
}

function matchesTarget(text, target, tokens) {
    if (!target) return false;
    if (containsWholeTerm(text, target)) return true;
    return tokens.some(tok => containsWholeTerm(text, tok));
}

function snippet(text, max) {
    const t = String(text || '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

function personBlock(label, person, fields, budget) {
    const lines = [];
    for (const [key, title] of fields) {
        const val = Array.isArray(person?.[key]) ? person[key].join('; ') : person?.[key];
        if (clean(val)) lines.push(`${title}: ${clean(val)}`);
    }
    if (!lines.length) return '';
    return snippet(`### [${label}] ${clean(person.name) || 'Unnamed'}\n${lines.join('\n')}`, budget);
}

const PC_FIELDS = [['species', 'Species'], ['className', 'Class'], ['appearance', 'Appearance'], ['personality', 'Personality'], ['bio', 'Bio']];
const PARTY_FIELDS = [['species', 'Species'], ['className', 'Class'], ['appearance', 'Appearance'], ['bio', 'Bio'], ['notes', 'Notes']];
const NPC_FIELDS = [['species', 'Species'], ['role', 'Role'], ['appearance', 'Appearance'], ['background', 'Background'], ['notes', 'Notes / Other']];

/**
 * @param {object} p
 * @param {string} p.targetName race, form or class being compiled
 * @param {string[]} [p.ownerNames] characters who have it (always included)
 * @param {object} [p.rpgState] rpgSheet state ({ pc, party })
 * @param {object} [p.npcRecords] NPC Bank records
 * @param {boolean} [p.includePlayer] include the PC even without a match (e.g. their own class)
 * @param {number} [p.maxChars]
 * @returns {{ text: string, sources: string[] }}
 */
export function buildCampaignGrounding({
    targetName = '',
    ownerNames = [],
    rpgState = {},
    npcRecords = {},
    includePlayer = false,
    maxChars = 3600,
} = {}) {
    const target = clean(targetName);
    const tokens = distinctiveTokens(target);
    const owners = new Set((ownerNames || []).map(lower).filter(n => n && !['player', 'user', 'pc', '{{user}}'].includes(n)));
    const playerOwned = (ownerNames || []).some(n => ['player', 'user', 'pc', '{{user}}'].includes(lower(n)));
    const header = '## CAMPAIGN RECORDS (this chat\'s characters)\n';
    const blocks = [];
    const sources = [];
    let used = header.length;

    const push = (label, person, fields, cap) => {
        const block = personBlock(label, person, fields, Math.min(cap, maxChars - used - 2));
        if (!block || used + block.length + 2 > maxChars) return false;
        blocks.push(block);
        used += block.length + 2;
        sources.push(`${label}: ${clean(person.name) || 'Unnamed'}`);
        return true;
    };

    const textOf = (p, fields) => fields.map(([k]) => (Array.isArray(p?.[k]) ? p[k].join(' ') : p?.[k] || '')).join(' ');
    const isOwner = (p) => owners.has(lower(p?.name)) || (p?.aliases || []).some(a => owners.has(lower(a)));

    // 1. Player character
    const pc = rpgState?.pc;
    if (pc && clean(pc.name || pc.bio || pc.species)) {
        const relevant = includePlayer || playerOwned || isOwner(pc)
            || lower(pc.species) === lower(target)
            || matchesTarget(textOf(pc, PC_FIELDS), target, tokens);
        if (relevant) push('Player Character', pc, PC_FIELDS, 1600);
    }

    // 2. Party members, then NPCs: owners first, then whole-term matches, most specific first.
    const ranked = [];
    for (const m of Object.values(rpgState?.party || {})) {
        if (!clean(m?.name)) continue;
        const score = isOwner(m) ? 3 : (lower(m.species) === lower(target) ? 2 : (matchesTarget(textOf(m, PARTY_FIELDS), target, tokens) ? 1 : 0));
        if (score) ranked.push({ score, label: 'Party Member', person: m, fields: PARTY_FIELDS });
    }
    for (const r of Object.values(npcRecords || {})) {
        if (!clean(r?.name) || r.injection === 'off') continue;
        const score = isOwner(r) ? 3 : (lower(r.species) === lower(target) ? 2 : (matchesTarget(textOf(r, NPC_FIELDS), target, tokens) ? 1 : 0));
        if (score) ranked.push({ score, label: 'NPC', person: r, fields: NPC_FIELDS });
    }
    ranked.sort((a, b) => b.score - a.score);
    for (const item of ranked.slice(0, 6)) push(item.label, item.person, item.fields, 900);

    if (!blocks.length) return { text: '', sources: [] };
    return { text: `${header}${blocks.join('\n\n')}`, sources };
}

/**
 * Formats SillyTavern character cards (already hydrated) for compiler prompts, within a budget.
 * @param {{ name: string, description?: string, personality?: string, scenario?: string, mes_example?: string, data?: object }[]} cards
 */
export function formatCharacterCardsForCompiler(cards = [], { maxChars = 5000 } = {}) {
    const list = (cards || []).filter(c => clean(c?.name));
    if (!list.length) return { text: '', used: [] };
    const header = '## CHARACTER CARDS (selected SillyTavern cards)\n';
    const per = Math.max(600, Math.floor((maxChars - header.length) / list.length));
    const blocks = [];
    const used = [];
    let total = header.length;
    for (const c of list) {
        const d = c.data || {};
        const parts = [
            ['Description', c.description ?? d.description],
            ['Personality', c.personality ?? d.personality],
            ['Scenario', c.scenario ?? d.scenario],
        ].filter(([, v]) => clean(v)).map(([k, v]) => `${k}: ${String(v).trim()}`);
        if (!parts.length) continue;
        const block = snippet(`### [Card] ${clean(c.name)}\n${parts.join('\n')}`, per);
        if (total + block.length + 2 > maxChars) break;
        blocks.push(block);
        used.push(clean(c.name));
        total += block.length + 2;
    }
    return used.length ? { text: `${header}${blocks.join('\n\n')}`, used } : { text: '', used: [] };
}
