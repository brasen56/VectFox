/**
 * Tests for the seats Agent Mode's planner adds beside pre-search's own
 * (src/features/eventbase/planner-seats-core.js).
 *
 * Guards that:
 *   - the queries take turns, each seating its best event with no seat yet, one pre-search found and cut included,
 *   - no more than the set number of seats are added, and pre-search loses none,
 *   - a filtered event or a duplicate of a seated one takes no seat, its query moves on, and the result says why,
 *   - a query with nothing left gives its turn away,
 *   - the Events added setting is 5 when absent, and held to its slider's range.
 */

import { describe, it, expect } from 'vitest';

import { resolveAgenticSeats, seatPlannerHits } from '../src/features/eventbase/planner-seats-core.js';

const event = (id, extra = {}) => ({ event_id: id, ...extra });
const ids = events => events.map(item => item.event_id);
const run = ({ hitLists, seatedEvents = [], seatCount = 5, refusalOf = () => '', isDuplicate = () => false }) => seatPlannerHits({ hitLists, seatedEvents, seatCount, refusalOf, isDuplicate });
const seat = params => ids(run(params).addedEvents);

describe('seatPlannerHits', () => {
    it('lets the queries take turns, in their order', () => {
        const hitLists = [[event('a1'), event('a2'), event('a3')], [event('b1'), event('b2'), event('b3')]];
        expect(seat({ hitLists })).toEqual(['a1', 'b1', 'a2', 'b2', 'a3']);
    });

    it('adds no more than the seats it is given', () => {
        const hitLists = [Array.from({ length: 12 }, (_, place) => event(`hit${place}`))];
        expect(seat({ hitLists })).toEqual(['hit0', 'hit1', 'hit2', 'hit3', 'hit4']);
        expect(seat({ hitLists, seatCount: 8 })).toHaveLength(8);
    });

    it('skips what pre-search seated, and seats what it found and cut', () => {
        const hitLists = [[event('kept'), event('trimmed'), event('new')]];
        expect(seat({ hitLists, seatedEvents: [event('kept')] })).toEqual(['trimmed', 'new']);
    });

    it('seats an event two queries found once', () => {
        const hitLists = [[event('shared'), event('a')], [event('shared'), event('b')]];
        expect(seat({ hitLists })).toEqual(['shared', 'b', 'a']);
    });

    it('tells events apart by hash when they have no event id', () => {
        const hitLists = [[{ _hash: 1 }, { _hash: 2 }]];
        expect(run({ hitLists, seatedEvents: [{ _hash: 1 }] }).addedEvents).toEqual([{ _hash: 2 }]);
    });

    it('gives a filtered event no seat, moves that query on, and says what refused it', () => {
        const hitLists = [[event('low'), event('fine')]];
        const { addedEvents, passedOver } = run({ hitLists, refusalOf: item => (item.event_id === 'low' ? 'too low' : '') });
        expect(ids(addedEvents)).toEqual(['fine']);
        expect(passedOver).toEqual([{ event: event('low'), refusal: 'too low', repeated: null }]);
    });

    it('gives a duplicate of a pre-search seat no seat, and names the event it repeats', () => {
        const hitLists = [[event('twin', { group: 1 }), event('other', { group: 2 })]];
        const isDuplicate = (candidate, seated) => candidate.group === seated.group;
        const { addedEvents, passedOver } = run({ hitLists, seatedEvents: [event('kept', { group: 1 })], isDuplicate });
        expect(ids(addedEvents)).toEqual(['other']);
        expect(passedOver[0]).toMatchObject({ event: { event_id: 'twin' }, refusal: '', repeated: { event_id: 'kept' } });
    });

    it('gives a duplicate of an added seat no seat', () => {
        const hitLists = [[event('first', { group: 1 })], [event('twin', { group: 1 }), event('other', { group: 2 })]];
        const isDuplicate = (candidate, seated) => candidate.group === seated.group;
        expect(seat({ hitLists, isDuplicate })).toEqual(['first', 'other']);
    });

    it('lets the other queries take the turns of one with nothing left', () => {
        const hitLists = [[], [event('a')], [event('b1'), event('b2'), event('b3')]];
        expect(seat({ hitLists })).toEqual(['a', 'b1', 'b2', 'b3']);
    });

    it('adds nothing when every hit has a seat, or there is none', () => {
        expect(run({ hitLists: [] })).toEqual({ addedEvents: [], passedOver: [] });
        expect(seat({ hitLists: [[event('kept')]], seatedEvents: [event('kept')] })).toEqual([]);
    });
});

describe('resolveAgenticSeats', () => {
    it('is 5 when absent or unusable, and held to 1 to 16', () => {
        for (const bad of [undefined, null, '', 'lots', 0, -3, NaN]) expect(resolveAgenticSeats({ agentic_retrieval_seats: bad }), String(bad)).toBe(5);
        expect(resolveAgenticSeats(undefined)).toBe(5);
        expect(resolveAgenticSeats({ agentic_retrieval_seats: '10' })).toBe(10);
        expect(resolveAgenticSeats({ agentic_retrieval_seats: 40 })).toBe(16);
    });
});
