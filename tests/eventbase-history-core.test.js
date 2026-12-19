import { describe, expect, it } from 'vitest';
import { isHistoryEvent, liveEventPositions } from '../src/features/eventbase/eventbase-history-core.js';
import { findReplacedEvents, mayHoldEarlierEvents, replacementIdsOf, windowSpanOf } from '../src/features/eventbase/eventbase-window-replacement-core.js';
import { describeStretch } from '../src/features/eventbase/eventbase-read-again-core.js';
import { planCompaction } from '../src/features/eventbase/eventbase-compaction-core.js';
import { selectChunksBeforeSplit, summarizeCopiedWindows, toBranchChunk } from '../src/features/eventbase/eventbase-fork-core.js';

const event = (id, historyId, time = 1000) => ({
    event_id: id, ...(historyId ? { history_id: historyId, history_file: `${historyId}.jsonl` } : {}),
    source_window_start: 4, source_window_end: 5, source_message_hashes: [40, 41], created_at: time,
});
const ids = events => events.map(e => e.event_id);

describe('history source boundaries', () => {
    const live = event('live');
    const first = event('first', 'old-a');
    const second = event('second', 'old-b');
    const mixed = [live, first, second];

    it('recognizes only a marked history, not chat_uuid or history_file alone', () => {
        expect(mixed.map(isHistoryEvent)).toEqual([false, true, true]);
        expect(isHistoryEvent({ chat_uuid: 'old-a', history_file: 'old.jsonl' })).toBe(false);
        expect(liveEventPositions([...mixed, { ...first, source_window_end: 999 }])).toEqual([{ end: 5, createdAt: 1000 }]);
        expect(liveEventPositions([first, second])).toEqual([]);
    });

    it('keys each source separately and always checks a history for older extractions', () => {
        expect(new Set(mixed.map(windowSpanOf)).size).toBe(3);
        expect(windowSpanOf(live)).toBe('4-5');
        expect(mayHoldEarlierEvents([first], 0)).toBe(true);
    });

    it.each([undefined, 'old-a', 'old-b'])('replaces only its own source %s, including an empty read', historyId => {
        const fresh = event('fresh', historyId, 2000);
        const expected = mixed.filter(e => e.history_id === historyId);
        expect(findReplacedEvents(mixed, [fresh], new Set())).toEqual(expected);
        expect(findReplacedEvents(mixed, [], new Set(), [fresh])).toEqual(expected);
        const replacements = replacementIdsOf(mixed, [fresh]);
        for (const old of mixed) expect(replacements.get(old.event_id)).toBe(old.history_id === historyId ? 'fresh' : null);
    });

    it('counts only live events in a stretch, but retains incoming history links', () => {
        const linked = { ...first, story_links: [{ event_id: 'live', type: 'continues' }] };
        const stretch = describeStretch([{ start: 4, end: 5 }], [live, linked, second]);
        expect(stretch.heldEvents).toEqual([live]);
        expect(stretch.eventsLinkingIn).toEqual([linked]);
    });

    it('compacts each source independently and moves links within that source', () => {
        const fresh = mixed.map(e => ({ ...e, event_id: `new-${e.event_id}`, created_at: e.created_at + (e.history_id ? 2000 : 1000) }));
        const linked = { ...event('linked'), source_window_start: 8, source_window_end: 9,
            story_links: mixed.map(e => ({ event_id: e.event_id, type: 'continues' })) };
        const plan = planCompaction([...mixed, ...fresh, linked]);
        expect(ids(plan.repeats)).toEqual(ids(mixed));
        expect(plan.repeatWindowCount).toBe(3);
        expect(plan.linkMoves[0].links.map(link => link.event_id)).toEqual(ids(fresh));
        expect(planCompaction([live, { ...first, created_at: 2000 }, { ...second, created_at: 3000 }]).repeats).toEqual([]);
    });

    it('copies every history before any split, preserving provenance without raising the inherited tip', () => {
        const history = { metadata: { ...first, source_window_end: 999 } };
        const chunks = [{ metadata: live }, history, { metadata: { ...second, source_window_end: undefined } }];
        expect(selectChunksBeforeSplit(chunks, 0)).toEqual(chunks.slice(1));
        expect(selectChunksBeforeSplit(chunks, 6)).toEqual(chunks);
        expect(toBranchChunk(history, 'branch').metadata).toEqual({ ...history.metadata, chat_uuid: 'branch' });
        expect(summarizeCopiedWindows(chunks).tip).toBe(6);
        expect(summarizeCopiedWindows([history]).tip).toBe(0);
        expect(summarizeCopiedWindows(chunks).sourceHashLists).toHaveLength(3);
    });
});