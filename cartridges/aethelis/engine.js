// Aethelis Modular Main-Character State Machine Engine
// Pure ES runtime — injected with `const DATA = ...;` by cartridges/aethelis/build.mjs.

function clamp(v, lo, hi) {
    const n = Number(v);
    if (!Number.isFinite(n)) return lo;
    return Math.min(hi, Math.max(lo, Math.round(n)));
}

function normStr(v) {
    return String(v || '').trim().toLowerCase();
}

function slug(v) {
    return normStr(v).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function compareOp(actual, op, target) {
    if (actual === null || actual === undefined) return false;
    if (op === '==') return actual === target;
    if (op === '!=') return actual !== target;
    const a = Number(actual);
    const b = Number(target);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    if (op === '>') return a > b;
    if (op === '>=') return a >= b;
    if (op === '<') return a < b;
    if (op === '<=') return a <= b;
    return false;
}

function getCharDef(idOrName) {
    const q = normStr(idOrName);
    if (!q) return null;
    for (let i = 0; i < DATA.characters.length; i++) {
        const c = DATA.characters[i];
        if (normStr(c.id) === q || normStr(c.name) === q) return c;
        if (Array.isArray(c.aliases)) {
            for (let j = 0; j < c.aliases.length; j++) {
                if (normStr(c.aliases[j]) === q) return c;
            }
        }
    }
    for (let i = 0; i < DATA.characters.length; i++) {
        const c = DATA.characters[i];
        if (normStr(c.name).indexOf(q) !== -1 || normStr(c.id).indexOf(q) !== -1) return c;
    }
    return null;
}

function effectiveHost(state, ctx) {
    const incoming = (ctx && ctx.hostState && typeof ctx.hostState === 'object') ? ctx.hostState : null;
    const base = incoming || state.hostCache || {};
    const player = base.player && typeof base.player === 'object' ? base.player : {};
    const ov = state.hostOverrides || {};
    return {
        player: {
            name: String(player.name || (ctx && ctx.user && ctx.user.name) || 'Player'),
            level: ov.playerLevel !== undefined ? ov.playerLevel : (player.level !== undefined ? player.level : null),
            sex: String(player.sex || ''),
            gender: String(player.gender || ''),
            isFemale: ov.isFemale !== undefined ? ov.isFemale : (player.isFemale !== undefined ? player.isFemale : null),
            species: String(player.species || ''),
            className: String(player.className || ''),
        },
        gold: ov.gold !== undefined ? ov.gold : (base.gold !== undefined ? base.gold : null),
        items: Array.isArray(base.items) ? base.items : [],
        location: String(base.location || ''),
        presentNames: Array.isArray(base.presentNames) ? base.presentNames : [],
        worldTime: String(base.worldTime || (ctx && ctx.worldTime) || ''),
    };
}

function hasHostItem(host, needle) {
    const q = slug(needle);
    if (!q) return false;
    const list = host && Array.isArray(host.items) ? host.items : [];
    for (let i = 0; i < list.length; i++) {
        const it = list[i];
        if (!it) continue;
        if (slug(it.id) === q || slug(it.name) === q) return true;
        if (normStr(it.name).indexOf(normStr(needle)) !== -1) return true;
    }
    return false;
}

function powerLabel(p) {
    const n = clamp(p, -100, 100);
    if (n >= 15) return '+' + n + ' Dom';
    if (n <= -15) return n + ' Sub';
    return (n > 0 ? '+' : '') + n + ' Balanced';
}

function vixxyStageLabel(charDef, charState) {
    if (charDef.id !== 'vixxy') return charDef.race;
    const lv = Number(charState.unique.level || 1);
    if (lv >= 100) return 'High Succubus (Lv.' + lv + ')';
    if (lv >= 50) return 'Succubus (Lv.' + lv + ')';
    return 'Lesser Imp (Lv.' + lv + ')';
}

function createCharState(def) {
    const unique = {};
    const uKeys = Object.keys(def.uniqueStats || {});
    for (let i = 0; i < uKeys.length; i++) {
        const k = uKeys[i];
        unique[k] = Number(def.uniqueStats[k].initial || 0);
    }
    const counters = {};
    const cKeys = Object.keys(def.counters || {});
    for (let i = 0; i < cKeys.length; i++) {
        const k = cKeys[i];
        counters[k] = Number(def.counters[k].initial || 0);
    }
    return {
        met: false,
        node: 'unmet',
        history: [],
        affection: clamp(def.initialStats.affection, 0, 100),
        trust: clamp(def.initialStats.trust, 0, 100),
        power: clamp(def.initialStats.power, -100, 100),
        unique: unique,
        counters: counters,
        flags: {},
    };
}

function ensureState(raw, ctx) {
    const base = raw && typeof raw === 'object' ? raw : {};
    const state = {
        lock: base.lock && typeof base.lock === 'object'
            ? {
                type: base.lock.type || null,
                charId: String(base.lock.charId || ''),
                nodeId: String(base.lock.nodeId || ''),
                label: String(base.lock.label || ''),
                compatRoutes: Array.isArray(base.lock.compatRoutes) ? base.lock.compatRoutes.slice() : [],
            }
            : { type: null, charId: '', nodeId: '', label: '', compatRoutes: [] },
        pinned: Array.isArray(base.pinned) ? base.pinned.map(String) : [],
        lastFocus: Array.isArray(base.lastFocus) ? base.lastFocus.map(String) : [],
        globalFlags: base.globalFlags && typeof base.globalFlags === 'object' ? { ...base.globalFlags } : {},
        hostCache: base.hostCache && typeof base.hostCache === 'object' ? base.hostCache : {},
        hostOverrides: base.hostOverrides && typeof base.hostOverrides === 'object' ? { ...base.hostOverrides } : {},
        chars: {},
        notice: String(base.notice || ''),
        hud: {},
    };
    const rawChars = base.chars && typeof base.chars === 'object' ? base.chars : {};
    for (let i = 0; i < DATA.characters.length; i++) {
        const def = DATA.characters[i];
        const prev = rawChars[def.id];
        const fresh = createCharState(def);
        if (prev && typeof prev === 'object') {
            fresh.met = Boolean(prev.met);
            fresh.node = String(prev.node || (fresh.met ? def.startNode : 'unmet'));
            fresh.history = Array.isArray(prev.history) ? prev.history.map(String) : [];
            fresh.affection = clamp(prev.affection !== undefined ? prev.affection : fresh.affection, 0, 100);
            fresh.trust = clamp(prev.trust !== undefined ? prev.trust : fresh.trust, 0, 100);
            fresh.power = clamp(prev.power !== undefined ? prev.power : fresh.power, -100, 100);
            if (prev.unique && typeof prev.unique === 'object') {
                const uKeys = Object.keys(def.uniqueStats || {});
                for (let j = 0; j < uKeys.length; j++) {
                    const uk = uKeys[j];
                    const uDef = def.uniqueStats[uk];
                    if (prev.unique[uk] !== undefined) {
                        fresh.unique[uk] = clamp(prev.unique[uk], uDef.min, uDef.max);
                    }
                }
            }
            if (prev.counters && typeof prev.counters === 'object') {
                const cKeys = Object.keys(def.counters || {});
                for (let j = 0; j < cKeys.length; j++) {
                    const ck = cKeys[j];
                    if (prev.counters[ck] !== undefined) {
                        fresh.counters[ck] = Math.max(0, Math.round(Number(prev.counters[ck]) || 0));
                    }
                }
            }
            if (prev.flags && typeof prev.flags === 'object') {
                fresh.flags = { ...prev.flags };
            }
        }
        state.chars[def.id] = fresh;
    }
    if (ctx && ctx.hostState && typeof ctx.hostState === 'object') {
        state.hostCache = ctx.hostState;
    }
    return state;
}

function isRouteAllowedUnderLock(state, charDef, tr) {
    const lk = state.lock;
    if (!lk || !lk.type) return true;
    if (lk.charId === charDef.id) return true;
    const routeKey = charDef.id + ':' + tr.to;
    if (Array.isArray(lk.compatRoutes) && lk.compatRoutes.indexOf(routeKey) !== -1) return true;
    return false;
}

function evalPredicate(state, charDef, charState, pred, host) {
    if (!pred || typeof pred !== 'object') return { met: true, pct: 1, text: '' };
    if (Array.isArray(pred.anyOf)) {
        let bestPct = 0;
        const parts = [];
        for (let i = 0; i < pred.anyOf.length; i++) {
            const sub = evalPredicate(state, charDef, charState, pred.anyOf[i], host);
            if (sub.met) return { met: true, pct: 1, text: sub.text };
            if (sub.pct > bestPct) bestPct = sub.pct;
            if (sub.text) parts.push(sub.text);
        }
        return { met: false, pct: bestPct, text: '(' + parts.join(' OR ') + ')' };
    }
    if (pred.stat) {
        const cur = Number(charState[pred.stat] || 0);
        const ok = compareOp(cur, pred.op, pred.value);
        let pct = ok ? 1 : 0;
        if (!ok && (pred.op === '>' || pred.op === '>=')) {
            pct = pred.value > 0 ? Math.max(0, Math.min(0.95, cur / pred.value)) : 0;
        } else if (!ok && (pred.op === '<' || pred.op === '<=')) {
            pct = pred.value < 0 ? Math.max(0, Math.min(0.95, cur / pred.value)) : 0;
        }
        return { met: ok, pct: pct, text: pred.stat + ' ' + pred.op + ' ' + pred.value + ' [now ' + cur + ']' };
    }
    if (pred.unique) {
        const cur = Number(charState.unique[pred.unique] || 0);
        const uDef = (charDef.uniqueStats && charDef.uniqueStats[pred.unique]) || { label: pred.unique };
        const ok = compareOp(cur, pred.op, pred.value);
        const pct = ok ? 1 : (pred.value > 0 ? Math.max(0, Math.min(0.95, cur / pred.value)) : 0);
        return { met: ok, pct: pct, text: uDef.label + ' ' + pred.op + ' ' + pred.value + ' [now ' + cur + ']' };
    }
    if (pred.counter) {
        const cur = Number(charState.counters[pred.counter] || 0);
        const cDef = (charDef.counters && charDef.counters[pred.counter]) || { label: pred.counter };
        const ok = compareOp(cur, pred.op, pred.value);
        const pct = ok ? 1 : (pred.value > 0 ? Math.max(0, Math.min(0.95, cur / pred.value)) : 0);
        return { met: ok, pct: pct, text: cDef.label + ' ' + pred.op + ' ' + pred.value + ' [now ' + cur + ']' };
    }
    if (pred.flag) {
        const expected = pred.value === undefined ? true : Boolean(pred.value);
        const actual = Boolean(charState.flags[pred.flag] || state.globalFlags[pred.flag]);
        const ok = actual === expected;
        return { met: ok, pct: ok ? 1 : 0, text: 'flag:' + pred.flag };
    }
    if (pred.host) {
        let actual = null;
        if (pred.host === 'player.level') actual = host.player.level;
        else if (pred.host === 'player.isFemale') actual = host.player.isFemale;
        else if (pred.host === 'gold') actual = host.gold;
        const ok = compareOp(actual, pred.op, pred.value);
        let pct = ok ? 1 : 0;
        if (!ok && pred.host === 'gold' && actual !== null && pred.value > 0) {
            pct = Math.max(0, Math.min(0.95, actual / pred.value));
        }
        return { met: ok, pct: pct, text: pred.host + ' ' + pred.op + ' ' + pred.value + ' [now ' + (actual === null ? '?' : actual) + ']' };
    }
    if (pred.hostItem) {
        const ok = hasHostItem(host, pred.hostItem);
        return { met: ok, pct: ok ? 1 : 0, text: 'item:' + pred.hostItem };
    }
    if (pred.otherChar) {
        const other = state.chars[pred.otherChar];
        if (!other) return { met: false, pct: 0, text: pred.otherChar + ' missing' };
        if (pred.met && !other.met) return { met: false, pct: 0, text: pred.otherChar + ' met' };
        if (pred.node && other.node !== pred.node) return { met: false, pct: other.met ? 0.4 : 0, text: pred.otherChar + '@' + pred.node + ' [now ' + other.node + ']' };
        if (Array.isArray(pred.nodes) && pred.nodes.indexOf(other.node) === -1) {
            return { met: false, pct: other.met ? 0.4 : 0, text: pred.otherChar + '@' + pred.nodes.join('/') };
        }
        return { met: true, pct: 1, text: pred.otherChar + ' ok' };
    }
    return { met: true, pct: 1, text: '' };
}

function transitionMatchesFrom(tr, nodeId) {
    if (tr.from === '*') return true;
    if (Array.isArray(tr.from)) return tr.from.indexOf(nodeId) !== -1;
    return tr.from === nodeId;
}

function getOutgoingTransitions(charDef, nodeId) {
    const out = [];
    for (let i = 0; i < charDef.transitions.length; i++) {
        const tr = charDef.transitions[i];
        if (transitionMatchesFrom(tr, nodeId)) out.push(tr);
    }
    return out;
}

function evaluateTransition(state, charDef, charState, tr, host) {
    const allowed = isRouteAllowedUnderLock(state, charDef, tr);
    const reqs = Array.isArray(tr.require) ? tr.require : [];
    const missing = [];
    let sumPct = 0;
    let allMet = allowed;
    if (!allowed) {
        missing.push('paused by ' + state.lock.type + ' (' + state.lock.charId + ':' + state.lock.nodeId + ')');
    }
    for (let i = 0; i < reqs.length; i++) {
        const r = evalPredicate(state, charDef, charState, reqs[i], host);
        sumPct += r.pct;
        if (!r.met) {
            allMet = false;
            if (r.text) missing.push(r.text);
        }
    }
    const pct = reqs.length ? Math.round((sumPct / reqs.length) * 100) : (allowed ? 100 : 0);
    return { met: allMet, allowed: allowed, pct: pct, missing: missing };
}

function applyTransition(state, charDef, charState, tr, host, events) {
    const fromNode = charState.node;
    const toNode = tr.to;
    const targetDef = charDef.nodes[toNode];
    if (!targetDef) return false;
    if (fromNode && fromNode !== 'unmet') {
        charState.history.push(fromNode);
    }
    charState.node = toNode;
    if (targetDef.lockType === 'PONR') {
        state.lock = {
            type: 'PONR',
            charId: charDef.id,
            nodeId: toNode,
            label: charDef.name + ' — ' + targetDef.label,
            compatRoutes: Array.isArray(targetDef.compatRoutes) ? targetDef.compatRoutes.slice() : [],
        };
    } else if (targetDef.lockType === 'RL' && state.lock.type !== 'PONR') {
        state.lock = {
            type: 'RL',
            charId: charDef.id,
            nodeId: toNode,
            label: charDef.name + ' — ' + targetDef.label,
            compatRoutes: Array.isArray(targetDef.compatRoutes) ? targetDef.compatRoutes.slice() : [],
        };
    }
    events.push('[PATH] ' + charDef.name + ' advanced: ' + fromNode + ' -> ' + toNode + ' (' + targetDef.label + '). ' + targetDef.hint);

    const effects = Array.isArray(tr.onFire) ? tr.onFire : [];
    for (let i = 0; i < effects.length; i++) {
        const fx = effects[i];
        if (fx.type === 'inc_counter' && state.chars[fx.char]) {
            const cur = Number(state.chars[fx.char].counters[fx.counter] || 0);
            state.chars[fx.char].counters[fx.counter] = Math.max(0, cur + Number(fx.delta || 1));
        } else if (fx.type === 'sync_node' && state.chars[fx.char]) {
            const otherDef = getCharDef(fx.char);
            if (otherDef && otherDef.nodes[fx.to] && state.chars[fx.char].node !== fx.to) {
                state.chars[fx.char].history.push(state.chars[fx.char].node);
                state.chars[fx.char].node = fx.to;
                events.push('[CROSSOVER] ' + otherDef.name + ' synced to ' + fx.to + ' (' + otherDef.nodes[fx.to].label + ').');
            }
        } else if (fx.type === 'host_note' && fx.text) {
            events.push('[HOST_SYNC] ' + fx.text);
        } else if (fx.type === 'conditional_tf_note') {
            const note = host.player.isFemale === true ? fx.whenFemale : fx.whenNotFemale;
            if (note) events.push('[HOST_SYNC] ' + note);
        }
    }
    return true;
}

function evaluateAutoTransitions(state, host, events) {
    for (let pass = 0; pass < 8; pass++) {
        let changed = false;
        for (let i = 0; i < DATA.characters.length; i++) {
            const def = DATA.characters[i];
            const cs = state.chars[def.id];
            if (!cs.met || cs.node === 'unmet') continue;
            const outgoing = getOutgoingTransitions(def, cs.node);
            // Global interrupts first, then regular auto transitions
            outgoing.sort(function (a, b) {
                return (b.interrupt ? 1 : 0) - (a.interrupt ? 1 : 0);
            });
            for (let j = 0; j < outgoing.length; j++) {
                const tr = outgoing[j];
                if (!tr.auto) continue;
                const ev = evaluateTransition(state, def, cs, tr, host);
                if (ev.met) {
                    applyTransition(state, def, cs, tr, host, events);
                    changed = true;
                    break;
                }
            }
        }
        if (!changed) break;
    }
}

function computeClosestAndNext(state, def, cs, host) {
    if (!cs.met || cs.node === 'unmet') {
        return { closest: 'Not yet met', nextLines: [] };
    }
    const outgoing = getOutgoingTransitions(def, cs.node);
    if (!outgoing.length) {
        return { closest: 'Route Complete (' + (def.nodes[cs.node] ? def.nodes[cs.node].label : cs.node) + ')', nextLines: [] };
    }
    const scored = [];
    for (let i = 0; i < outgoing.length; i++) {
        const tr = outgoing[i];
        const ev = evaluateTransition(state, def, cs, tr, host);
        const tag = ev.met ? '[READY]' : (ev.pct + '%');
        const line = tr.to + ' (' + tag + (ev.missing.length ? ' — need: ' + ev.missing.join(', ') : '') + ')';
        scored.push({ tr: tr, ev: ev, line: line });
    }
    scored.sort(function (a, b) { return b.ev.pct - a.ev.pct; });
    const top = scored[0];
    const closest = top.tr.to + ' (' + top.ev.pct + '%' + (top.ev.met ? ' READY' : '') + ')';
    const nextLines = scored.map(function (x) { return x.line; });
    return { closest: closest, nextLines: nextLines };
}

function detectFocusIds(state, host, userText) {
    const focus = [];
    const seen = {};
    function add(id) {
        if (!seen[id] && state.chars[id] && state.chars[id].met) {
            seen[id] = true;
            focus.push(id);
        }
    }
    for (let i = 0; i < state.pinned.length; i++) add(state.pinned[i]);

    const present = Array.isArray(host.presentNames) ? host.presentNames : [];
    for (let i = 0; i < present.length; i++) {
        const def = getCharDef(present[i]);
        if (def) add(def.id);
    }

    const hay = normStr(userText);
    if (hay) {
        for (let i = 0; i < DATA.characters.length; i++) {
            const def = DATA.characters[i];
            if (!state.chars[def.id].met) continue;
            if (hay.indexOf(normStr(def.name)) !== -1 || hay.indexOf(normStr(def.id)) !== -1) {
                add(def.id);
            }
        }
    }
    return focus;
}

function formatUniqueSummary(def, cs) {
    const parts = [];
    const uKeys = Object.keys(def.uniqueStats || {});
    for (let i = 0; i < uKeys.length; i++) {
        const k = uKeys[i];
        parts.push(def.uniqueStats[k].label + ': ' + cs.unique[k]);
    }
    const cKeys = Object.keys(def.counters || {});
    for (let i = 0; i < cKeys.length; i++) {
        const k = cKeys[i];
        if (cs.counters[k] > 0) parts.push(def.counters[k].label + ': ' + cs.counters[k]);
    }
    return parts.length ? parts.join(' | ') : 'None';
}

function buildCharCard(state, def, cs, host) {
    const isPinned = state.pinned.indexOf(def.id) !== -1;
    if (!cs.met) {
        return {
            id: def.id,
            met: false,
            title: '???',
            subtitle: 'Unmet — explore Aethelis to encounter',
            affection: 0,
            trust: 0,
            powerMeter: 50,
            powerLabel: 'Unknown',
            uniqueSummary: '—',
            nodeLabel: 'Unmet',
            closestPath: 'Hidden until met',
            spoilerNext: ['Encounter this character in play to unlock paths.'],
            pinLabel: 'Pin',
            pinCmd: '!aethelis pin ' + def.id,
        };
    }
    const nodeDef = def.nodes[cs.node] || { label: cs.node, hint: '' };
    const cn = computeClosestAndNext(state, def, cs, host);
    return {
        id: def.id,
        met: true,
        title: def.name,
        subtitle: vixxyStageLabel(def, cs) + ' · ' + def.region,
        affection: cs.affection,
        trust: cs.trust,
        powerMeter: Math.round((cs.power + 100) / 2),
        powerLabel: powerLabel(cs.power),
        uniqueSummary: formatUniqueSummary(def, cs),
        nodeLabel: nodeDef.label + (nodeDef.lockType ? ' [' + nodeDef.lockType + ']' : ''),
        closestPath: cn.closest,
        spoilerNext: cn.nextLines.length ? cn.nextLines : ['No further transitions from this node.'],
        pinLabel: isPinned ? 'Unpin' : 'Pin to Scene',
        pinCmd: (isPinned ? '!aethelis unpin ' : '!aethelis pin ') + def.id,
    };
}

function syncHudViews(state, host, focusIds) {
    const lk = state.lock;
    const hasLock = Boolean(lk && lk.type);
    const lockBanner = hasLock
        ? (lk.type + ': ' + lk.label + (lk.compatRoutes.length ? ' (Crossovers: ' + lk.compatRoutes.join(', ') + ')' : ''))
        : 'None — all met routes open';

    const p = host.player;
    const playerSummary = [
        p.name || 'PC',
        p.level !== null ? ('Lv.' + p.level) : 'Lv.?',
        host.gold !== null ? (host.gold + 'g') : 'Gold:?',
        p.isFemale === true ? 'Female' : (p.isFemale === false ? 'Non-Female' : 'Sex:?'),
    ].join(' · ');

    const focus = Array.isArray(focusIds) ? focusIds : state.lastFocus;
    state.lastFocus = focus.slice();

    const activeCards = [];
    const rosterCards = [];
    let metCount = 0;
    for (let i = 0; i < DATA.characters.length; i++) {
        const def = DATA.characters[i];
        const cs = state.chars[def.id];
        if (cs.met) metCount++;
        const card = buildCharCard(state, def, cs, host);
        rosterCards.push(card);
        if (cs.met && focus.indexOf(def.id) !== -1) {
            activeCards.push(card);
        }
    }

    state.hud = {
        hasLock: hasLock,
        lockBanner: lockBanner,
        playerSummary: playerSummary,
        metSummary: metCount + '/' + DATA.characters.length + ' Main Characters Met',
        notice: state.notice || '',
        hasNotice: Boolean(state.notice),
        activeCards: activeCards,
        rosterCards: rosterCards,
    };
}

function serializeCharDetail(state, def, host) {
    const cs = state.chars[def.id];
    const nodeDef = def.nodes[cs.node] || { label: cs.node, hint: '' };
    const cn = computeClosestAndNext(state, def, cs, host);
    return {
        id: def.id,
        name: def.name,
        met: cs.met,
        race: vixxyStageLabel(def, cs),
        classRole: def.classRole,
        region: def.region,
        node: cs.node,
        nodeLabel: nodeDef.label,
        hint: nodeDef.hint,
        stats: { affection: cs.affection, trust: cs.trust, power: cs.power, powerLabel: powerLabel(cs.power) },
        unique: cs.unique,
        counters: cs.counters,
        flags: Object.keys(cs.flags).filter(function (k) { return cs.flags[k]; }),
        closestPath: cn.closest,
        nextTransitions: cn.nextLines,
    };
}

function handleAction(state, action, args, host) {
    const a = slug(action);
    const events = [];
    state.notice = '';

    if (a === 'reset') {
        const fresh = ensureState({}, { hostState: host });
        syncHudViews(fresh, host, []);
        return { state: fresh, ok: true, result: { ok: true, message: 'Aethelis state reset.' }, events: ['Aethelis script state reset.'] };
    }

    if (a === 'get_chars' || a === 'get' || a === 'status') {
        const raw = String((args && (args.chars || args.raw)) || 'all').trim();
        const list = [];
        if (!raw || normStr(raw) === 'all') {
            for (let i = 0; i < DATA.characters.length; i++) {
                list.push(serializeCharDetail(state, DATA.characters[i], host));
            }
        } else {
            const parts = raw.split(/[,\s]+/).filter(Boolean);
            for (let i = 0; i < parts.length; i++) {
                const def = getCharDef(parts[i]);
                if (def) list.push(serializeCharDetail(state, def, host));
            }
        }
        return {
            state: state,
            ok: true,
            result: { ok: true, lock: state.lock, characters: list },
            events: ['[CHARS] ' + list.map(function (c) { return c.name + ' (' + c.node + ', Aff ' + c.stats.affection + ', Trust ' + c.stats.trust + ', Power ' + c.stats.powerLabel + ')'; }).join(' ; ')],
        };
    }

    if (a === 'meet') {
        const def = getCharDef(args.char || args.raw);
        if (!def) return { state: state, ok: false, result: { ok: false, error: 'Unknown character.' }, events: [] };
        const cs = state.chars[def.id];
        if (!cs.met) {
            cs.met = true;
            cs.node = def.startNode;
            events.push('[MET] ' + def.name + ' encountered (' + def.nodes[def.startNode].label + '). ' + def.nodes[def.startNode].hint);
        }
        if (state.pinned.indexOf(def.id) === -1) state.pinned.push(def.id);
        evaluateAutoTransitions(state, host, events);
        state.notice = 'Met ' + def.name;
        return { state: state, ok: true, result: { ok: true, character: serializeCharDetail(state, def, host), events: events }, events: events };
    }

    if (a === 'update_stats' || a === 'stat') {
        const def = getCharDef(args.char);
        if (!def) return { state: state, ok: false, result: { ok: false, error: 'Unknown character.' }, events: [] };
        const cs = state.chars[def.id];
        if (!cs.met) { cs.met = true; cs.node = def.startNode; }
        if (args.affection_delta !== undefined) cs.affection = clamp(cs.affection + Number(args.affection_delta), 0, 100);
        if (args.trust_delta !== undefined) cs.trust = clamp(cs.trust + Number(args.trust_delta), 0, 100);
        if (args.power_delta !== undefined) cs.power = clamp(cs.power + Number(args.power_delta), -100, 100);
        if (args.unique_deltas && typeof args.unique_deltas === 'object') {
            const uKeys = Object.keys(args.unique_deltas);
            for (let i = 0; i < uKeys.length; i++) {
                const k = uKeys[i];
                if (def.uniqueStats && def.uniqueStats[k]) {
                    const uDef = def.uniqueStats[k];
                    cs.unique[k] = clamp(cs.unique[k] + Number(args.unique_deltas[k]), uDef.min, uDef.max);
                }
            }
        }
        if (args.counter_deltas && typeof args.counter_deltas === 'object') {
            const cKeys = Object.keys(args.counter_deltas);
            for (let i = 0; i < cKeys.length; i++) {
                const k = cKeys[i];
                if (def.counters && def.counters[k]) {
                    cs.counters[k] = Math.max(0, Math.round(cs.counters[k] + Number(args.counter_deltas[k])));
                }
            }
        }
        evaluateAutoTransitions(state, host, events);
        state.notice = 'Updated ' + def.name + ' stats';
        return { state: state, ok: true, result: { ok: true, character: serializeCharDetail(state, def, host), events: events }, events: events };
    }

    if (a === 'set_flag' || a === 'flag') {
        const flagName = slug(args.flag);
        if (!flagName) return { state: state, ok: false, result: { ok: false, error: 'Provide a flag name.' }, events: [] };
        const val = args.value === undefined ? true : Boolean(args.value);
        if (!args.char || normStr(args.char) === 'global') {
            state.globalFlags[flagName] = val;
        } else {
            const def = getCharDef(args.char);
            if (!def) return { state: state, ok: false, result: { ok: false, error: 'Unknown character.' }, events: [] };
            if (!state.chars[def.id].met) { state.chars[def.id].met = true; state.chars[def.id].node = def.startNode; }
            state.chars[def.id].flags[flagName] = val;
        }
        evaluateAutoTransitions(state, host, events);
        state.notice = 'Flag ' + flagName + '=' + val;
        return { state: state, ok: true, result: { ok: true, flag: flagName, value: val, events: events }, events: events };
    }

    if (a === 'advance_node' || a === 'advance') {
        const def = getCharDef(args.char);
        if (!def) return { state: state, ok: false, result: { ok: false, error: 'Unknown character.' }, events: [] };
        const cs = state.chars[def.id];
        if (!cs.met) return { state: state, ok: false, result: { ok: false, error: def.name + ' has not been met yet.' }, events: [] };
        const target = String(args.target_node || '').trim();
        const outgoing = getOutgoingTransitions(def, cs.node);
        let match = null;
        for (let i = 0; i < outgoing.length; i++) {
            if (normStr(outgoing[i].to) === normStr(target)) { match = outgoing[i]; break; }
        }
        if (!match) {
            return { state: state, ok: false, result: { ok: false, error: 'No transition from ' + cs.node + ' to ' + target }, events: [] };
        }
        const ev = evaluateTransition(state, def, cs, match, host);
        if (!ev.met) {
            state.notice = 'Blocked: ' + ev.missing.join(', ');
            return { state: state, ok: false, result: { ok: false, error: 'Requirements not met', missing: ev.missing }, events: ['[BLOCKED] ' + def.name + ' -> ' + match.to + ' missing: ' + ev.missing.join(', ')] };
        }
        applyTransition(state, def, cs, match, host, events);
        evaluateAutoTransitions(state, host, events);
        state.notice = def.name + ' -> ' + cs.node;
        return { state: state, ok: true, result: { ok: true, character: serializeCharDetail(state, def, host), events: events }, events: events };
    }

    if (a === 'focus' || a === 'pin' || a === 'unpin' || a === 'unlock') {
        const mode = a === 'focus' ? slug(args.mode || 'pin') : a;
        if (mode === 'unlock' || mode === 'unlock_rl') {
            if (state.lock.type === 'PONR') {
                state.notice = 'Cannot unlock a Point of No Return (PONR).';
                return { state: state, ok: false, result: { ok: false, error: 'Cannot unlock PONR.' }, events: ['[REFUSED] PONR lock cannot be removed.'] };
            }
            state.lock = { type: null, charId: '', nodeId: '', label: '', compatRoutes: [] };
            state.notice = 'Route Lock cleared.';
            return { state: state, ok: true, result: { ok: true, message: 'Route Lock cleared.' }, events: ['Route Lock cleared; other routes resumed.'] };
        }
        const def = getCharDef(args.char || args.raw);
        if (!def) return { state: state, ok: false, result: { ok: false, error: 'Unknown character.' }, events: [] };
        if (mode === 'pin') {
            if (state.pinned.indexOf(def.id) === -1) state.pinned.push(def.id);
            state.notice = 'Pinned ' + def.name;
        } else if (mode === 'unpin') {
            state.pinned = state.pinned.filter(function (x) { return x !== def.id; });
            state.notice = 'Unpinned ' + def.name;
        }
        return { state: state, ok: true, result: { ok: true, pinned: state.pinned }, events: [] };
    }

    return { state: state, ok: false, result: { ok: false, error: 'Unknown action: ' + action }, events: [] };
}

function parseCommandArgs(action, argsText) {
    const parts = String(argsText || '').trim().split(/\s+/).filter(Boolean);
    const a = slug(action);
    if (a === 'stat' && parts.length >= 3) {
        const char = parts[0];
        const key = slug(parts[1]);
        const val = Number(parts[2]);
        const out = { char: char };
        if (key === 'affection' || key === 'aff') out.affection_delta = val;
        else if (key === 'trust') out.trust_delta = val;
        else if (key === 'power' || key === 'dom') out.power_delta = val;
        else if (key === 'sub') out.power_delta = -val;
        else {
            const def = getCharDef(char);
            if (def && def.counters && def.counters[key]) out.counter_deltas = { [key]: val };
            else out.unique_deltas = { [key]: val };
        }
        return out;
    }
    if (a === 'flag' && parts.length >= 2) {
        return { char: parts[0], flag: parts[1], value: parts[2] === 'false' ? false : true };
    }
    if (a === 'advance' && parts.length >= 2) {
        return { char: parts[0], target_node: parts[1] };
    }
    return { raw: String(argsText || '').trim(), char: parts[0] || '' };
}

// ── GameFramework Tier-2 Hooks ─────────────────────────────────────────────

function initState(ctx) {
    const state = ensureState({}, ctx);
    const host = effectiveHost(state, ctx);
    syncHudViews(state, host, []);
    return state;
}

function onBeforeGenerate(rawState, ctx) {
    let state = ensureState(rawState, ctx);
    const host = effectiveHost(state, ctx);
    const events = [];
    let stripCommand = false;

    if (ctx && ctx.command && ctx.command.action) {
        const parsed = parseCommandArgs(ctx.command.action, ctx.command.argsText);
        const res = handleAction(state, ctx.command.action, parsed, host);
        state = res.state;
        if (res.events && res.events.length) {
            for (let i = 0; i < res.events.length; i++) events.push(res.events[i]);
        }
        stripCommand = true;
    }

    evaluateAutoTransitions(state, host, events);
    const focus = detectFocusIds(state, host, ctx ? ctx.userText : '');
    syncHudViews(state, host, focus);

    return {
        state: state,
        promptInjection: events.join('\n'),
        stripCommand: stripCommand,
    };
}

function onToolCall(rawState, call, ctx) {
    let state = ensureState(rawState, ctx);
    const host = effectiveHost(state, ctx);
    const res = handleAction(state, call && call.action, (call && call.args) || {}, host);
    state = res.state;
    const focus = detectFocusIds(state, host, '');
    syncHudViews(state, host, focus);
    return {
        state: state,
        toolResult: res.result,
    };
}

function renderMemo(rawState, ctx) {
    const state = ensureState(rawState, ctx);
    const host = effectiveHost(state, ctx);
    const lines = [];

    if (state.lock && state.lock.type) {
        lines.push('((DANGER)) ' + state.lock.type + ': ' + state.lock.label + (state.lock.compatRoutes.length ? ' | Allowed crossovers: ' + state.lock.compatRoutes.join(', ') : ' | Other routes paused'));
    }

    const metParts = [];
    for (let i = 0; i < DATA.characters.length; i++) {
        const def = DATA.characters[i];
        const cs = state.chars[def.id];
        if (!cs.met) continue;
        metParts.push(def.name + '[' + cs.node + ']');
    }
    lines.push('Met MCs: ' + (metParts.length ? metParts.join(', ') : 'none yet'));

    const focus = state.lastFocus && state.lastFocus.length ? state.lastFocus : detectFocusIds(state, host, ctx ? ctx.userText : '');
    for (let i = 0; i < focus.length; i++) {
        const def = getCharDef(focus[i]);
        if (!def) continue;
        const cs = state.chars[def.id];
        if (!cs.met) continue;
        const nodeDef = def.nodes[cs.node] || { label: cs.node, hint: '' };
        const cn = computeClosestAndNext(state, def, cs, host);
        lines.push('((NPC)) ' + def.name + ' (' + vixxyStageLabel(def, cs) + ' | ' + cs.node + ')');
        lines.push('Stats: Aff ' + cs.affection + ' | Trust ' + cs.trust + ' | Power ' + powerLabel(cs.power) + ' | ' + formatUniqueSummary(def, cs));
        lines.push('Tone: ' + nodeDef.hint);
        lines.push('Closest: ' + cn.closest);
        if (cn.nextLines.length) {
            lines.push('Next: ' + cn.nextLines.slice(0, 3).join(' ; '));
        }
    }

    return { AETHELIS_PATHS: lines.join('\n') };
}
