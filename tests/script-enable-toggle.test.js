import { describe, it, expect } from 'vitest';
import {
    normalizeScriptDef,
    setScriptEnabled,
    filterActiveScripts,
    detectScriptCollisions,
    exportScriptJson,
    importScriptJson,
} from '../src/core/scripting/script-schema.js';

const mk = (over) => normalizeScriptDef({ name: 'S', ...over });

describe('Saved script enable/disable toggle', () => {
    it('setScriptEnabled flips one script and leaves the input untouched', () => {
        const lib = [mk({ id: 'a' }), mk({ id: 'b' })];
        const next = setScriptEnabled(lib, 1, false);
        expect(next[1].enabled).toBe(false);
        expect(next[0].enabled).toBe(true);
        expect(lib[1].enabled).toBe(true);
        expect(setScriptEnabled(next, 1, true)[1].enabled).toBe(true);
    });

    it('setScriptEnabled ignores out-of-range indexes', () => {
        const lib = [mk({ id: 'a' })];
        expect(setScriptEnabled(lib, 5, false)).toEqual(lib);
        expect(setScriptEnabled(lib, -1, false)).toEqual(lib);
        expect(setScriptEnabled(undefined, 0, false)).toEqual([]);
    });

    it('filterActiveScripts drops disabled scripts and respects character binding', () => {
        const lib = [
            mk({ id: 'on' }),
            mk({ id: 'off', enabled: false }),
            mk({ id: 'bound', scope: 'character', boundCharacters: ['Lyra'] }),
            mk({ id: 'boundOff', scope: 'character', boundCharacters: ['Lyra'], enabled: false }),
        ];
        expect(filterActiveScripts(lib, 'lyra').map(s => s.id)).toEqual(['on', 'bound']);
        expect(filterActiveScripts(lib, 'Other').map(s => s.id)).toEqual(['on']);
    });

    it('disabled scripts do not raise collision warnings', () => {
        const lib = [mk({ id: 'a', commandPrefix: '!x' }), mk({ id: 'b', commandPrefix: '!x' })];
        expect(detectScriptCollisions(lib)).toHaveLength(1);
        expect(detectScriptCollisions(setScriptEnabled(lib, 1, false))).toHaveLength(0);
    });

    it('enabled flag survives export and re-import', () => {
        const res = importScriptJson(exportScriptJson(mk({ id: 'a', enabled: false })));
        expect(res.ok).toBe(true);
        expect(res.script.enabled).toBe(false);
    });
});
