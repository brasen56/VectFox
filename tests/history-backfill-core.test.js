import { describe, expect, it } from 'vitest';
import { groupHistoryFiles, historiesOf, historyRemovalPlan, withoutHistoryWindows } from '../src/features/eventbase/history-backfill-core.js';
import { parseChatFile } from '../src/features/eventbase/content-vectorizer-core.js';
import { chatWindowsOf } from '../src/features/eventbase/eventbase-window-grid-core.js';

describe('history files', () => {
    it('joins same-chat parts in name order, preserving repeated messages, then sorts chats by first story timestamp', () => {
        const part = (archiveUUID, filename, mes) => ({ archiveUUID, filename, messages: [{ mes }] });
        const chats = groupHistoryFiles([
            part('later', 'A part 02', 'repeat'),
            part('undated', 'B', 'undated'),
            part('earlier', 'Z', '1999-12-10 10:00: older'),
            part('later', 'A part 01', '2000-04-30 10:00: newer'),
            part('later', 'A part 03', 'repeat'),
        ]);
        expect(chats.map(chat => chat.historyId)).toEqual(['earlier', 'later', 'undated']);
        expect(chats[1]).toMatchObject({ historyFile: 'A part 01', filenames: ['A part 01', 'A part 02', 'A part 03'] });
        expect(chats[1].messages.map(message => message.mes)).toEqual(['2000-04-30 10:00: newer', 'repeat', 'repeat']);
    });

    it('includes hidden messages only for history and preserves metadata needed by summary sources', () => {
        const metadata = { chat_metadata: { integrity: 'old', summaries: { one: ['original'] } } };
        const hidden = { mes: 'Hidden story', is_system: true, extra: { inlineSummary: 'one', reasoning: 'date' } };
        const text = [metadata, hidden, { mes: 'Visible' }].map(JSON.stringify).join('\n');
        expect(parseChatFile(text, 'jsonl').messages).toHaveLength(1);
        expect(parseChatFile(text, 'jsonl', { includeHidden: true })).toMatchObject({ metadata, messages: [hidden, { mes: 'Visible' }] });
        expect(parseChatFile(JSON.stringify({ chat_metadata: metadata.chat_metadata, chat: [hidden] }), 'json', { includeHidden: true }).metadata.chat_metadata).toEqual(metadata.chat_metadata);
    });

    it.each([
        [0, 4, 3, []],
        [2, 4, 3, [{ start: 0, end: 1 }]],
        [4, 4, 3, [{ start: 0, end: 3 }]],
        [5, 4, 3, [{ start: 0, end: 3 }, { start: 3, end: 4 }]],
        [7, 4, 3, [{ start: 0, end: 3 }, { start: 3, end: 6 }]],
        [9, 4, 4, [{ start: 0, end: 3 }, { start: 4, end: 7 }, { start: 8, end: 8 }]],
    ])('reads a short last window without an overlap-only extra call (%s messages)', (messageCount, windowSize, step, expected) => {
        expect(chatWindowsOf({ messageCount, windowSize, step, includePartialTail: true })).toEqual(expected);
    });
});

describe('history undo', () => {
    const events = [
        { event_id: 'h1', history_id: 'old', history_file: 'part 01.jsonl', chat_uuid: 'fork', source_message_hashes: [1, 2] },
        { event_id: 'h2', history_id: 'old', history_file: 'part 01.jsonl', source_message_hashes: [2, 3] },
        { event_id: 'other', history_id: 'other', history_file: 'other.jsonl' },
        { event_id: 'live', story_links: [{ event_id: 'h1', type: 'continues' }, { event_id: 'other', type: 'caused_by' }] },
    ];
    it('counts by history_id even after a fork rewrites chat_uuid', () => {
        expect(historiesOf(events)).toEqual([
            { historyId: 'old', historyFile: 'part 01.jsonl', eventCount: 2 },
            { historyId: 'other', historyFile: 'other.jsonl', eventCount: 1 },
        ]);
    });
    it('removes only one history and drops incoming links without changing unrelated links', () => {
        const plan = historyRemovalPlan(events, 'old');
        expect(plan.removed.map(event => event.event_id)).toEqual(['h1', 'h2']);
        expect(plan.linkMoves).toEqual([{ event: events[3], links: [{ event_id: 'other', type: 'caused_by' }] }]);
        expect(() => historyRemovalPlan(events, '')).toThrow('ID');
    });
    it('keeps a shared window owned by another history', () => {
        expect(withoutHistoryWindows({ extractedWindows: ['1,2'], historyWindows: { old: ['1,2'], other: ['1,2'] } }, 'old', events))
            .toMatchObject({ extractedWindows: ['1,2'], historyWindows: { other: ['1,2'] } });
    });
    it('forgets owned windows including empty/failed windows, keeping unrelated progress', () => {
        const progress = { extractedWindows: ['1,2', '2,3', '4,5', '6,7'], unfinishedWindows: ['8,9', '10,11'], historyWindows: { old: ['1,2', '4,5', '8,9'], other: ['6,7'] } };
        expect(withoutHistoryWindows(progress, 'old', events)).toEqual({
            extractedWindows: ['6,7'], unfinishedWindows: ['10,11'], historyWindows: { other: ['6,7'] }, historyFiles: undefined,
        });
        expect(progress.historyWindows.old).toHaveLength(3);
    });
});