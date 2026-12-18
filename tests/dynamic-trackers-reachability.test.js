import { describe, it, expect } from 'vitest';

import { createDefaultConfig, BLUEPRINTS } from '../src/core/config/blueprints.js';
import { buildClerkMessages } from '../src/modules/clerk-protocol.js';
import {
    buildPostTurnDecisionQuestions,
    applyPostTurnDecisionAnswers,
    trackerSpawnOpen,
    CLERK_GATE_DYNAMIC_TRACKERS_DESC,
} from '../src/core/decisions/decisions.js';
import {
    customTrackersModule,
    normalizeTrackerField,
    stampSpawnPolicy,
    resolveAllTrackers,
    TRACKER_TEMPLATES,
} from '../src/modules/custom-trackers.js';
import { renderTrackerField, renderTrackerBody, trackerColor, MAX_UNITS } from '../src/ui/tracker-render.js';

const clerkText = (config, state = {}, allowedModules = null) =>
    buildClerkMessages({ config, state, allowedModules }).map(m => m.content).join('\n');

const dynConfig = (bp = 'full_rpg') => {
    const c = createDefaultConfig(bp);
    c.modules.customTrackers = true;
    c.customTrackers.dynamicEnabled = true;
    return c;
};

describe('Dynamic trackers: reachability in the Clerk prompt', () => {
    it('stays opt-in: no shipped blueprint offers spawnTrackers by default', () => {
        for (const id of Object.keys(BLUEPRINTS)) {
            expect(clerkText(createDefaultConfig(id))).not.toContain('spawnTrackers');
        }
    });

    it('offers spawnTrackers in every blueprint once module + dynamic are on', () => {
        for (const id of Object.keys(BLUEPRINTS)) {
            const txt = clerkText(dynConfig(id));
            expect(txt).toContain('spawnTrackers');
            expect(txt).toContain('exempt from the "omit what did not change" rule');
            expect(txt).toContain('"display"');
        }
    });
});

describe('Dynamic trackers: Decisions gate chicken-and-egg', () => {
    const answers = (vals) => Object.fromEntries(Object.entries(vals).map(([k, v]) => [`clerk__${k}`, { type: 'noul', noul: v }]));

    it('asks about new arcs, not only value changes, when dynamic is on', () => {
        const q = buildPostTurnDecisionQuestions({ config: { ...dynConfig(), decisions: { enabled: true } }, state: {} });
        expect(q.questions.clerk__customTrackers.instructions).toContain(CLERK_GATE_DYNAMIC_TRACKERS_DESC);
        expect(q.meta.trackerSpawnOpen).toBe(true);

        const off = createDefaultConfig('full_rpg');
        const q2 = buildPostTurnDecisionQuestions({ config: { ...off, decisions: { enabled: true } }, state: {} });
        expect(q2.questions.clerk__customTrackers.instructions).not.toContain('new multi-turn pressure');
        expect(q2.meta.trackerSpawnOpen).toBe(false);
    });

    it('keeps customTrackers in a Clerk pass that runs anyway while nothing is tracked yet', () => {
        const config = { ...dynConfig(), decisions: { enabled: true } };
        const { meta } = buildPostTurnDecisionQuestions({ config, state: {} });
        const res = applyPostTurnDecisionAnswers({ answers: answers({ world: 0.9, customTrackers: 0.1 }), config, meta });
        expect(res.triggeredClerkModules).toContain('customTrackers');
        expect(res.shouldSkipClerk).toBe(false);
    });

    it('does not force a Clerk run on its own when every module votes no', () => {
        const config = { ...dynConfig(), decisions: { enabled: true } };
        const { meta } = buildPostTurnDecisionQuestions({ config, state: {} });
        const all = Object.fromEntries(meta.clerkModules.map(m => [m, 0.05]));
        const res = applyPostTurnDecisionAnswers({ answers: answers(all), config, meta });
        expect(res.shouldSkipClerk).toBe(true);
    });

    it('stops forcing once a tracker exists', () => {
        const config = dynConfig();
        const state = { customTrackers: { dynamicTrackers: { heist: { id: 'heist', name: 'Heist', status: 'active' } }, meta: {} } };
        expect(trackerSpawnOpen(config, state)).toBe(false);
        state.customTrackers.meta.heist = { status: 'archived' };
        expect(trackerSpawnOpen(config, state)).toBe(true);
    });
});

describe('Dynamic trackers: replay and spawn handling', () => {
    const spawn = { spawnTrackers: [{ name: 'Ritual Clock', scope: 'temporary', fields: [{ id: 'seg', label: 'Segments', type: 'meter', max: 6 }] }] };

    it('keeps a spawn recorded while dynamic was on after the setting is turned off', () => {
        const stamped = stampSpawnPolicy(spawn, dynConfig());
        expect(stamped._spawnPolicy).toEqual({ dynamicEnabled: true, maxTemporary: 4, maxPermanent: 4 });
        const offCfg = createDefaultConfig('full_rpg');
        const { state } = customTrackersModule.apply(null, stamped, { config: offCfg, source: 'clerk' });
        expect(state.dynamicTrackers.ritual_clock).toBeTruthy();
        // Entries recorded before the stamp existed still follow the live config.
        const legacy = customTrackersModule.apply(null, spawn, { config: offCfg, source: 'clerk' });
        expect(legacy.state.dynamicTrackers.ritual_clock).toBeUndefined();
        expect(legacy.notes.join(' ')).toContain('dynamic trackers disabled');
    });

    it('keeps the cap in force when the spawn was recorded', () => {
        const cfg = dynConfig();
        cfg.customTrackers.maxTemporary = 1;
        const stamped = stampSpawnPolicy(spawn, { customTrackers: { dynamicEnabled: true, maxTemporary: 3 } });
        const { state } = customTrackersModule.apply(null, stamped, { config: cfg, source: 'clerk' });
        expect(state.dynamicTrackers.ritual_clock).toBeTruthy();
    });

    it('only stamps deltas that spawn something', () => {
        const d = { trackers: { a: 'x' } };
        expect(stampSpawnPolicy(d, dynConfig())).toBe(d);
    });

    it('accepts "title" for the tracker name and notes nameless spawns', () => {
        const { state, notes } = customTrackersModule.apply(null, { spawnTrackers: [{ title: 'Siege Line', kind: 'text' }, { scope: 'temporary' }] }, { config: dynConfig(), source: 'clerk' });
        expect(state.dynamicTrackers.siege_line?.name).toBe('Siege Line');
        expect(notes).toContain('Skipped tracker spawn with no name');
    });

    it('keeps display and color on spawned fields and drops invalid ones', () => {
        expect(normalizeTrackerField({ label: 'Mana', type: 'meter', max: 5, display: 'orbs', color: 'blue' })).toMatchObject({ display: 'orbs', color: 'blue' });
        const bad = normalizeTrackerField({ label: 'Note', type: 'text', display: 'orbs', color: 'chartreuse' });
        expect(bad.display).toBeUndefined();
        expect(bad.color).toBeUndefined();
        // The type's default style is not stored.
        expect(normalizeTrackerField({ label: 'Alarm', type: 'meter', display: 'bar' }).display).toBeUndefined();
    });

    it('ships templates whose fields all normalize with their looks intact', () => {
        for (const tpl of Object.values(TRACKER_TEMPLATES)) {
            const { state } = customTrackersModule.apply(null, { spawnTrackers: [tpl] }, { config: {}, source: 'user' });
            const t = resolveAllTrackers(state, {}).find(x => x.id === tpl.id);
            expect(t).toBeTruthy();
            tpl.fields.forEach((f, i) => {
                if (f.display && f.display !== 'bar' && f.display !== 'plain') expect(t.fields[i].display).toBe(f.display);
                if (f.color) expect(t.fields[i].color).toBe(f.color);
            });
            expect(renderTrackerBody(t, state.values[t.id])).toContain('gf-');
        }
    });
});

describe('Tracker field rendering', () => {
    const count = (html, cls) => (html.match(new RegExp(`class="${cls}`, 'g')) || []).length;

    it('draws meters as orbs and slots with the right number filled', () => {
        const orbs = renderTrackerField({ label: 'Mana', type: 'meter', min: 0, max: 5, display: 'orbs', color: 'blue' }, 3);
        expect(count(orbs, 'gf-ct-orb')).toBe(5);
        expect(count(orbs, 'gf-ct-orb gf-ct-on')).toBe(3);
        const slots = renderTrackerField({ label: 'Clock', type: 'meter', min: 0, max: 8, display: 'slots' }, 2);
        expect(count(slots, 'gf-ct-slot')).toBe(8);
        expect(count(slots, 'gf-ct-slot gf-ct-on')).toBe(2);
    });

    it('falls back to a bar when a meter has too many units', () => {
        const html = renderTrackerField({ label: 'Alarm', type: 'meter', min: 0, max: MAX_UNITS + 1, display: 'orbs' }, 5);
        expect(html).toContain('gf-meter-fill');
        expect(html).not.toContain('gf-ct-orb');
    });

    it('colors heat and vital meters by value', () => {
        expect(trackerColor('heat', 0)).toBe('hsl(120, 70%, 55%)');
        expect(trackerColor('heat', 1)).toBe('hsl(0, 70%, 55%)');
        expect(trackerColor('vital', 1)).toBe('hsl(120, 70%, 55%)');
        const bar = renderTrackerField({ label: 'Alarm', type: 'meter', min: 0, max: 100, color: 'heat' }, 100);
        expect(bar).toContain('width:100%;background:hsl(0, 70%, 55%)');
    });

    it('renders pills, colored text and list pills, escaping values', () => {
        expect(renderTrackerField({ label: 'Phase', type: 'text', display: 'pill', color: 'amber' }, 'Escape')).toContain('gf-ct-pill');
        expect(renderTrackerField({ label: 'Phase', type: 'text', display: 'colored', color: 'red' }, 'Hot')).toContain('gf-ct-colored');
        const list = renderTrackerField({ label: 'Rumors', type: 'list', display: 'pills' }, ['<b>x</b>', 'y']);
        expect(count(list, 'gf-ct-pill"')).toBe(2);
        expect(list).toContain('&lt;b&gt;x&lt;/b&gt;');
        const chk = renderTrackerField({ label: 'Signs', type: 'checklist', display: 'pills' }, [{ label: 'Tracks', done: true }, { label: 'Lair', done: false }]);
        expect(chk).toContain('gf-ct-done');
        expect(chk).toContain('gf-ct-open');
    });

    it('draws numbers as orbs up to the unit cap, then as a pill', () => {
        expect(count(renderTrackerField({ label: 'Favors', type: 'number', display: 'orbs' }, 3), 'gf-ct-orb gf-ct-on')).toBe(3);
        expect(renderTrackerField({ label: 'Favors', type: 'number', display: 'orbs' }, 50)).toContain('gf-ct-pill');
    });
});
