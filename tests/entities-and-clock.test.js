import { describe, it, expect } from 'vitest';
import { whoIs, namedIn, knownNameList } from '../src/core/entities/names.js';
import { parseTime, formatTime, diffTimeHours, advanceTime } from '../src/core/time/clock.js';

describe('Unified Entity Name Resolver (whoIs)', () => {
    const people = {
        dom: { name: 'Dom (Dominic Morin)', aliases: ['Barkeeper'] },
        matt_r: { name: 'Matt Reyes', aliases: [] },
        cat: { name: 'Cathleen Cairns', aliases: [] },
        duncan: { name: 'Duncan Cairns', aliases: [] },
    };

    it('matches exact, aliases, parenthetical names, possessives, and unambiguous prefixes', () => {
        expect(whoIs(people, 'Dominic Morin')).toBe('dom');
        expect(whoIs(people, "Dom's")).toBe('dom');
        expect(whoIs(people, 'Barkeeper')).toBe('dom');
        expect(whoIs(people, 'Matt')).toBe('matt_r');
        expect(whoIs(people, 'Cat', { nickname: true })).toBe('cat');
    });

    it('returns null on ambiguity instead of guessing', () => {
        const ambig = {
            a: { name: 'Matt Reyes' },
            b: { name: 'Matt Cole' },
        };
        expect(whoIs(ambig, 'Matt')).toBeNull();
    });

    it('finds mentioned characters via namedIn and deduplicates knownNameList', () => {
        const hits = namedIn('Dominic handed a mug to Cathleen while Matt watched.', people);
        expect(hits).toEqual(['dom', 'matt_r', 'cat']);

        const list = knownNameList([
            { name: 'Matt Reyes', seen: 2 },
            { name: 'Matt', seen: 5 },
            { name: 'Cathleen Cairns', seen: 1 },
        ], { first: ['Cathleen Cairns'] });
        expect(list[0]).toBe('Cathleen Cairns');
        expect(list.length).toBe(2);
    });
});

describe('Deterministic 4-Format Clock Engine', () => {
    it('parses, formats, diffs, and advances Day N and DD/MM/YYYY formats', () => {
        const p1 = parseTime('Day 1, 08:30 AM');
        expect(p1).toMatchObject({ kind: 'day', day: 1, hour: 8, minute: 30 });
        expect(formatTime(p1, 'day_24h')).toBe('Day 1, 08:30');
        expect(diffTimeHours('Day 1, 08:30 AM', 'Day 2, 08:30 AM')).toBe(24);
        expect(advanceTime('Day 1, 11:30 PM', 90, 'day_12h')).toBe('Day 2, 01:00 AM');

        const p2 = parseTime('14/05/2026, 22:00');
        expect(p2).toMatchObject({ kind: 'date', hour: 22, minute: 0 });
        expect(formatTime(p2, 'date_12h')).toBe('14/05/2026, 10:00 PM');
        expect(diffTimeHours('14/05/2026, 22:00', '15/05/2026, 02:00')).toBe(4);
    });
});
