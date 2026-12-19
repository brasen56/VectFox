/**
 * Tests for ordering events by story date (src/features/eventbase/story-time-core.js).
 *
 * Guards that:
 *   - a stored DateTime reads as UTC, and anything else as no date,
 *   - only a date with a time of day counts as a message's time stamp, in the ways chats write one,
 *   - events come in the order their dates give, each stretch of a window under one number that grows by its messages,
 *     and a second read of the same scenes never puts an event before one it follows,
 *   - a slip of the year is put right, and a scene from another time, or the first after a jump, keeps its date,
 *   - an event with no date goes by its own window, then by the event read just before it,
 *   - the stored message numbers come back, and a collection with no dates keeps them,
 *   - a chat whose numbers were mixed up is told from one with a flashback or two.
 */

import { describe, it, expect } from 'vitest';

import {
    compareMessageAndStoryOrder, eventTimeOf, inChosenNumbers, placesOfEvent, sceneSpanOf, storyNumberingOf, withStoredNumbers,
} from '../src/features/eventbase/story-time-core.js';
import { earlierEventsOf, inTimelineOrder } from '../src/features/eventbase/story-arc-links-core.js';

const storyTime = { eventbase_timeline_source: 'story_time' };
const at = iso => Date.parse(`${iso}Z`);
/** An event of the 10-message window starting at `start`, read at `readAt`. */
const event = (id, start, date, { readAt = 1, order = 0, size = 10, ...extra } = {}) => ({
    event_id: id, source_window_start: start, source_window_end: start + size - 1, window_event_order: order, created_at: readAt,
    DateTime: date === null ? null : `${date}.000Z`, ...extra,
});
const ids = events => events.map(item => item.event_id);
const inStoryOrder = events => inTimelineOrder(inChosenNumbers(events, storyTime));
/** One event a day from 1 July 1500, read in order, with the given ones put in at their place. */
const july = (changes = {}) => Array.from({ length: 24 }, (_, day) => changes[day] ?? event(`d${day}`, day * 10, `1500-07-${String(day + 1).padStart(2, '0')}T12:00:00`, { readAt: day }));
const timeOf = (events, id) => storyNumberingOf(events).place(events.find(item => item.event_id === id))._storyTime;

describe('eventTimeOf', () => {
    it('reads a stored date as UTC, whatever it leaves out', () => {
        expect(eventTimeOf({ DateTime: '1987-07-07T17:53:00.000Z' })).toBe(at('1987-07-07T17:53:00'));
        expect(eventTimeOf({ DateTime: '1987-07-07T17:53' })).toBe(at('1987-07-07T17:53:00'));
        expect(eventTimeOf({ DateTime: '1987-07-07' })).toBe(at('1987-07-07T00:00:00'));
        expect(eventTimeOf({ DateTime: '0476-09-04T08:00:00.000Z' })).toBe(Date.parse('0476-09-04T08:00:00.000Z'));
    });

    it('gives null for no date, or words', () => {
        for (const DateTime of [null, undefined, '', 'the third evening', '1987-13-45T10:00:00.000Z']) expect(eventTimeOf({ DateTime }), String(DateTime)).toBeNull();
        expect(eventTimeOf(undefined)).toBeNull();
    });
});

describe('sceneSpanOf', () => {
    it('reads a time stamp in the ways chats write one', () => {
        for (const text of ['[8:15 PM, Thursday, September 17, 1987]', '1987-09-17T20:15', '1987-09-17 20:15 | Harbor', 'September 17th, 1987 at 8:15 pm',
            '17 September 1987, 20:15', '8:15 p.m. · Thu, Sept 17, 1987', '1987年9月17日 20:15']) {
            expect(sceneSpanOf([text]), text).toEqual({ from: at('1987-09-17T20:15:00'), to: at('1987-09-17T20:15:00') });
        }
        expect(sceneSpanOf(['12:05 AM, January 1, 2001']).from).toBe(at('2001-01-01T00:05:00'));
    });

    it('spans every message\'s time stamp, and leaves out a date with no time of day', () => {
        const span = sceneSpanOf(['[9:30 PM, May 2, 1500] "It began on June 1, 1498," Nora says.', 'Rin nods.', '[8:10 PM, May 2, 1500]']);
        expect(span).toEqual({ from: at('1500-05-02T20:10:00'), to: at('1500-05-02T21:30:00') });
    });

    it('is null with no time stamp, or one that names no real moment', () => {
        for (const text of ['', undefined, 'June 12, 1987', '25:99, June 12, 1987', '1:00 PM, February 30, 1987', 'chapter 12']) expect(sceneSpanOf([text]), String(text)).toBeNull();
        expect(sceneSpanOf([])).toBeNull();
    });
});

describe('the order of events', () => {
    it('breaks tied historical dates by original message order, including events within a window', () => {
        const same = '1500-07-01T10:00:00';
        const events = [
            event('last', 78, same, { history_id: 'old', readAt: 1 }),
            event('middle', 39, same, { history_id: 'old', readAt: 2 }),
            event('first-b', 0, same, { history_id: 'old', readAt: 3, order: 1 }),
            event('first-a', 0, same, { history_id: 'old', readAt: 3 }),
        ];
        expect(ids(inStoryOrder(events))).toEqual(['first-a', 'first-b', 'middle', 'last']);
        expect(ids(inStoryOrder([...events].reverse()))).toEqual(['first-a', 'first-b', 'middle', 'last']);
    });

    it('follows the dates, whatever the message numbers', () => {
        const events = [event('late', 10, '1500-07-09T10:00:00'), event('early', 900, '1500-07-01T10:00:00'), event('middle', 400, '1500-07-05T10:00:00')];
        expect(ids(inStoryOrder(events))).toEqual(['early', 'middle', 'late']);
        expect(ids(inTimelineOrder(inChosenNumbers(events, {})))).toEqual(['late', 'middle', 'early']);
        expect(inChosenNumbers(events, {})).toBe(events);
    });

    it('gives a window\'s events one number, and grows it by the messages the window holds', () => {
        const events = [event('a1', 50, '1500-07-01T10:00:00'), event('a2', 50, '1500-07-01T11:00:00', { order: 1 }), event('b', 20, '1500-07-02T10:00:00', { readAt: 2, size: 25 }), event('c', 5, '1500-07-03T10:00:00', { readAt: 3 })];
        const numbered = inStoryOrder(events);
        expect(numbered.map(item => [item.event_id, item.source_window_start, item.source_window_end, item.window_event_order])).toEqual([
            ['a1', 0, 9, 0], ['a2', 0, 9, 1], ['b', 10, 34, 0], ['c', 35, 44, 0],
        ]);
        expect(storyNumberingOf(events).length).toBe(45);
    });

    it('never counts an event as earlier than one it follows, with the same scenes read twice', () => {
        const firstRead = [1, 2, 3, 4].map(hour => event(`first${hour}`, 0, `1500-07-01T0${hour}:00:00`, { order: hour }));
        const secondRead = [1, 2, 3, 4].map(hour => event(`second${hour}`, 700, `1500-07-01T0${hour}:30:00`, { order: hour, readAt: 9 }));
        const numbered = inStoryOrder([...secondRead, ...firstRead]);
        expect(ids(numbered)).toEqual(['first1', 'second1', 'first2', 'second2', 'first3', 'second3', 'first4', 'second4']);
        for (const item of numbered) for (const earlier of earlierEventsOf(item, numbered)) expect(earlier._storyTime).toBeLessThan(item._storyTime);
    });

    it('puts events of one moment in the order they were read, an older event by the place its id ends with', () => {
        const same = '1500-07-01T10:00:00';
        const withoutOrder = (id, start, readAt) => ({ ...event(id, start, same, { readAt }), window_event_order: undefined });
        const events = [withoutOrder('eb_5_40_2_abcde', 40, 5), withoutOrder('eb_5_40_0_vwxyz', 40, 5), event('later read', 10, same, { readAt: 8 })];
        expect(ids(inStoryOrder(events))).toEqual(['eb_5_40_0_vwxyz', 'eb_5_40_2_abcde', 'later read']);
    });
});

describe('dates put right and filled in', () => {
    it('fills historical dates from their own message neighbours, even after an out-of-order resume', () => {
        const events = [
            event('live', 90, '1500-09-01T12:00:00', { readAt: 1 }),
            event('missing', 10, null, { history_id: 'january', readAt: 2 }),
            event('after', 20, '1500-01-03T12:00:00', { history_id: 'january', readAt: 3 }),
            event('before', 0, '1500-01-01T12:00:00', { history_id: 'january', readAt: 10 }),
            event('other', 10, '1500-06-01T12:00:00', { history_id: 'june', readAt: 2 }),
            event('no witnesses', 0, null, { history_id: 'undated', readAt: 20 }),
        ];
        expect(timeOf(events, 'missing')).toBe(at('1500-01-01T12:00:00'));
        expect(timeOf(events.filter(item => item.event_id !== 'before'), 'missing')).toBe(at('1500-01-03T12:00:00'));
        expect(timeOf(events, 'no witnesses')).toBeNull();
    });

    it.each([['before 1970', '1500'], ['after 1970', '1999']])('puts a history with no date after the dated histories and before the chat, %s', (_, year) => {
        const events = [
            event('own-1', 0, `${year}-09-01T12:00:00`, { readAt: 1 }),
            event('own-2', 10, `${year}-09-02T12:00:00`, { readAt: 2 }),
            event('dated', 0, `${year}-03-01T12:00:00`, { history_id: 'march', readAt: 3 }),
            event('undated-1', 0, null, { history_id: 'undated', readAt: 4 }),
            event('undated-2', 10, null, { history_id: 'undated', readAt: 5 }),
        ];
        expect(ids(inStoryOrder(events))).toEqual(['dated', 'undated-1', 'undated-2', 'own-1', 'own-2']);
        expect(timeOf(events, 'undated-1')).toBeNull();
    });

    it.each([['before 1970', '1500'], ['after 1970', '1999']])('puts the chat\'s own events with no date after every history, %s', (_, year) => {
        const events = [
            event('own-1', 0, null, { readAt: 1 }),
            event('own-2', 10, null, { readAt: 2 }),
            event('dated', 0, `${year}-03-01T12:00:00`, { history_id: 'march', readAt: 3 }),
            event('undated', 0, null, { history_id: 'undated', readAt: 4 }),
        ];
        expect(ids(inStoryOrder(events))).toEqual(['dated', 'undated', 'own-1', 'own-2']);
    });

    it('gives an event of a source with no date no story time to keep as a place', () => {
        const events = [event('dated', 0, '1999-03-01T12:00:00', { history_id: 'march' }), event('undated', 0, null, { history_id: 'undated', readAt: 2 })];
        const numbering = storyNumberingOf(events);
        expect(placesOfEvent(numbering.place(events[1])).storyTime).toBeNull();
        expect(placesOfEvent(numbering.place(events[0])).storyTime).toEqual({ time: at('1999-03-01T12:00:00'), readAt: 1 });
    });

    it('puts right a year that slipped, its day and month fitting the events around it', () => {
        expect(timeOf(july({ 12: event('slip', 120, '1524-07-13T12:00:00', { readAt: 12 }) }), 'slip')).toBe(at('1500-07-13T12:00:00'));
        // Several in a row, which still see the story's own year on both sides.
        const row = july(Object.fromEntries([10, 11, 12, 13].map(day => [day, event(`slip${day}`, day * 10, `1524-07-${day + 1}T12:00:00`, { readAt: day })])));
        expect([10, 11, 12, 13].map(day => timeOf(row, `slip${day}`))).toEqual([10, 11, 12, 13].map(day => at(`1500-07-${day + 1}T12:00:00`)));
    });

    it('keeps the date of a scene from another time', () => {
        expect(timeOf(july({ 12: event('past', 120, '1488-02-03T12:00:00', { readAt: 12 }) }), 'past')).toBe(at('1488-02-03T12:00:00'));
    });

    it('keeps the dates after a jump in time, at the story\'s end and within it', () => {
        const before = july();
        const jumped = day => event(`j${day}`, 240 + day * 10, `1510-07-${String(24 + day).padStart(2, '0')}T12:00:00`, { readAt: 30 + day });
        expect(timeOf([...before, jumped(0)], 'j0')).toBe(at('1510-07-24T12:00:00'));
        const after = [0, 1, 2, 3, 4, 5].map(jumped);
        for (const item of after) expect(timeOf([...before, ...after], item.event_id)).toBe(eventTimeOf(item));
    });

    it('gives an event with no date its own window\'s, on either side, or the last one read before it', () => {
        const events = july({
            5: event('alone', 50, null, { readAt: 5 }),
            8: event('first of window', 80, null, { readAt: 8 }),
            9: event('second of window', 80, '1500-07-20T12:00:00', { readAt: 8, order: 1 }),
        });
        expect(timeOf(events, 'alone')).toBe(at('1500-07-05T12:00:00'));
        expect(timeOf(events, 'first of window')).toBe(at('1500-07-20T12:00:00'));
        expect(timeOf([event('undated', 0, null, { readAt: 0 }), event('dated', 10, '1500-07-02T12:00:00')], 'undated')).toBe(at('1500-07-02T12:00:00'));
    });
});

describe('the story\'s numbers on an event', () => {
    const events = [event('a', 900, '1500-07-01T10:00:00', { timeline_sort_key: 9000000 }), event('b', 40, '1500-07-02T10:00:00', { readAt: 7 })];
    const numbering = storyNumberingOf(events);

    it('give the stored ones back, and change nothing the second time', () => {
        for (const item of events) {
            const numbered = numbering.place(item);
            expect(numbered.source_window_start).not.toBe(item.source_window_start);
            expect(withStoredNumbers(numbered)).toEqual(item);
            expect(Object.keys(withStoredNumbers(numbered)).sort()).toEqual(Object.keys(item).sort());
            expect(numbering.place(numbered)).toBe(numbered);
        }
        expect(withStoredNumbers(events[0])).toBe(events[0]);
    });

    it('put an event stored since at the end', () => {
        const placed = numbering.place(event('new', 3, '1500-07-03T10:00:00'));
        expect(placed.source_window_start).toBe(numbering.length);
    });

    it('are not made for a collection with no dates', () => {
        const undated = [event('a', 10, null), event('b', 5, null)];
        expect(storyNumberingOf(undated)).toBeNull();
        expect(storyNumberingOf([])).toBeNull();
        expect(inChosenNumbers(undated, storyTime)).toBe(undated);
    });

    it('leave a place that lasts: the message number, and the date with when it was read', () => {
        expect(placesOfEvent(numbering.place(events[0]))).toEqual({ sortKey: 9000000, storyTime: { time: at('1500-07-01T10:00:00'), readAt: 1 } });
        expect(placesOfEvent(events[1])).toEqual({ sortKey: 400000, storyTime: null });
    });
});

describe('compareMessageAndStoryOrder', () => {
    it('tells mixed-up numbers from a story with a flashback or two', () => {
        const days = Array.from({ length: 60 }, (_, i) => event(`e${i}`, i * 10, new Date(Date.UTC(1500, 0, 1 + i * 3)).toISOString().slice(0, 19)));
        expect(compareMessageAndStoryOrder(days)).toEqual({ stepCount: 59, backwardCount: 0, isOutOfOrder: false });
        const flashback = days.map((item, i) => (i === 20 ? event('flashback', 200, '1499-01-01T00:00:00') : item));
        expect(compareMessageAndStoryOrder(flashback).isOutOfOrder).toBe(false);
        // The story's second half read again under the first half's numbers.
        const mixed = days.map((item, i) => event(item.event_id, (i < 30 ? i * 20 : (i - 30) * 20 + 10), item.DateTime.slice(0, 19)));
        expect(compareMessageAndStoryOrder(mixed).isOutOfOrder).toBe(true);
        expect(compareMessageAndStoryOrder([])).toEqual({ stepCount: 0, backwardCount: 0, isOutOfOrder: false });
    });
});
