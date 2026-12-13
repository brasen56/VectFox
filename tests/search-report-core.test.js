/**
 * Tests for the report of a turn's search, which the Query Tester shows (src/features/eventbase/search-report-core.js).
 *
 * Guards that:
 *   - every event the searches found has one fate, and only those not sent are listed, each with why,
 *   - an event the normal search cut and the planner seated counts as sent by the planner,
 *   - each of the planner's searches says what it found, what it added and whether its closest event was sent,
 *   - the report says which searches answered, and what became of the planner when it added nothing.
 */

import { describe, it, expect } from 'vitest';

import {
    EVENT_OUTCOME, PLANNER_STATE, SEARCH_PATH, describeSearchReport, plannerSearchReports, searchReportOf, searchedEventFates, withPlannerFates,
} from '../src/features/eventbase/search-report-core.js';

const event = (id, extra = {}) => ({ event_id: id, event_type: 'discovery', summary: `summary of ${id}`, ...extra });
const none = { sentEvents: [], trimmedEvents: [], inContextEvents: [], repeats: [], unimportantEvents: [], replaced: [] };
const outcomes = fates => Object.fromEntries(fates.map(fate => [fate.event.event_id, fate.outcome]));

describe('withPlannerFates', () => {
    const fates = searchedEventFates({ ...none, sentEvents: [event('sent')], trimmedEvents: [event('cut'), event('rescued')] });

    it('marks a cut event the planner seated as sent, and adds what only the planner found, each once', () => {
        const hitLists = [[event('rescued'), event('new'), event('twin'), event('low'), event('late')], [event('late'), event('cut'), event('sent')]];
        const result = withPlannerFates({
            fates,
            addedEvents: [event('rescued'), event('new')],
            passedOver: [
                { event: event('twin'), refusal: '', repeated: event('sent') },
                { event: event('low'), refusal: EVENT_OUTCOME.BELOW_IMPORTANCE, repeated: null },
            ],
            hitLists,
            replaced: [{ copy: event('copy'), original: event('new') }],
        });
        expect(outcomes(result)).toEqual({
            sent: EVENT_OUTCOME.SENT,
            cut: EVENT_OUTCOME.BELOW_THE_CUT,
            rescued: EVENT_OUTCOME.ADDED_BY_PLANNER,
            new: EVENT_OUTCOME.ADDED_BY_PLANNER,
            twin: EVENT_OUTCOME.REPEATS_ANOTHER,
            low: EVENT_OUTCOME.BELOW_IMPORTANCE,
            late: EVENT_OUTCOME.NO_PLANNER_SEAT,
            copy: EVENT_OUTCOME.REPLACED_BY_ORIGINAL,
        });
        expect(result).toHaveLength(8);
    });
});

describe('plannerSearchReports', () => {
    it('counts one search over its collections, and says whether a closest event was sent', () => {
        const searches = [
            { queryText: 'who taught her', hits: [event('a'), event('b')] },
            { queryText: 'who taught her', hits: [event('c')] },
            { queryText: 'the sealed letter', hits: [event('d'), event('a')] },
            { queryText: 'nothing like it', hits: [] },
        ];
        expect(plannerSearchReports(searches, [event('a'), event('b')], [event('b')])).toEqual([
            { queryText: 'who taught her', hitCount: 3, addedCount: 1, isClosestSent: true },
            { queryText: 'the sealed letter', hitCount: 2, addedCount: 0, isClosestSent: false },
            { queryText: 'nothing like it', hitCount: 0, addedCount: 0, isClosestSent: false },
        ]);
    });
});

describe('describeSearchReport', () => {
    it('lists each event not sent with why, its story time and its type, and leaves out the sent ones', () => {
        const eventFates = searchedEventFates({
            sentEvents: [event('sent')],
            trimmedEvents: [event('cut', { DateTime: '2000-07-07T17:53:00.000Z' })],
            repeats: [{ event: event('twin'), repeated: event('sent') }],
            inContextEvents: [event('recent')],
            unimportantEvents: [event('small')],
            replaced: [{ copy: event('copy'), original: event('sent') }],
        });
        expect(describeSearchReport(searchReportOf({ eventFates })).cutLines).toEqual([
            'Ranked too low · 2000-07-07 17:53 · discovery · summary of cut',
            'Too close to "summary of sent" · discovery · summary of twin',
            'Its messages are still in the prompt · discovery · summary of recent',
            'Below Minimum importance · discovery · summary of small',
            'A copy of "summary of sent", used in its place · discovery · summary of copy',
        ]);
    });

    it('reads an event\'s summary from its text when it has no field for it, and cuts a long one', () => {
        const trimmedEvents = [
            { event_id: 'a', event_type: 'battle', text: '[battle] The gate falls\nCharacters: Nora' },
            event('b', { summary: 'long '.repeat(60) }),
        ];
        const [fromText, long] = describeSearchReport(searchReportOf({ eventFates: searchedEventFates({ ...none, trimmedEvents }) })).cutLines;
        expect(fromText).toBe('Ranked too low · battle · The gate falls');
        expect(long.endsWith('…')).toBe(true);
        expect(long.length).toBeLessThan(200);
    });

    it('says which searches answered, and what the planner did when it added nothing', () => {
        const pathText = debug => describeSearchReport(searchReportOf(debug)).pathText;
        expect(pathText({})).toBe('The normal search answered. Agent Mode is off.');
        expect(pathText({ planner: { state: PLANNER_STATE.FAILED } })).toContain('planner failed');
        expect(pathText({ planner: { state: PLANNER_STATE.LEFT_TO_STORY_ARC } })).toContain('StoryArc has this chat\'s links');
        expect(pathText({ searchPath: SEARCH_PATH.STORY_ARC_BLOCK })).toContain('StoryArc answered');
        const eventFates = [
            { event: event('a'), outcome: EVENT_OUTCOME.SENT, other: null },
            { event: event('b'), outcome: EVENT_OUTCOME.SENT, other: null },
            { event: event('c'), outcome: EVENT_OUTCOME.ADDED_BY_PLANNER, other: null },
        ];
        expect(pathText({ searchPath: SEARCH_PATH.NORMAL_AND_PLANNER, planner: { state: PLANNER_STATE.RAN }, eventFates }))
            .toBe('Events sent: 2 from the normal search, 1 from Agent Mode\'s planner.');
    });

    it('says what ordered the events with Event order on Story date, and nothing about it otherwise', () => {
        const pathText = storyOrder => describeSearchReport(searchReportOf({ storyOrder })).pathText;
        expect(pathText('story-time')).toContain('Ordered by story date.');
        expect(pathText('not-read')).toContain('could not be read in time');
        expect(pathText('no-dates')).toContain('No event has a date');
        expect(pathText(undefined)).not.toContain('rdered');
    });

    it('gives a line for each of the planner\'s searches', () => {
        const searches = [
            { queryText: 'the letter', hitCount: 28, addedCount: 2, isClosestSent: true },
            { queryText: 'the dog', hitCount: 0, addedCount: 0, isClosestSent: false },
        ];
        expect(describeSearchReport(searchReportOf({ planner: { state: PLANNER_STATE.RAN, searches } })).plannerLines).toEqual([
            'the letter · 28 found, 2 added, closest event sent',
            'the dog · 0 found, 0 added, no closest event',
        ]);
    });

    it('has nothing to say when nothing was searched', () => {
        expect(describeSearchReport(undefined)).toEqual({ pathText: '', plannerLines: [], cutLines: [] });
    });
});
