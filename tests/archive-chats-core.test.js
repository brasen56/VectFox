import {
    ILS_STORE_KEY, MERGE_MARK_KEY, alignCopies, createExportHashScanner, inlineSummaryOriginalsOf, mergeCopies,
    mergedChatText, parseChatText, readByCollection, readCopy, sharedBetweenGroups, storyTimesOf,
} from '../tools/archive-chats/archive-chats-core.mjs';
import { hashSourceMessage } from '../src/features/eventbase/eventbase-message-hash.js';

const message = (mes, { name = 'Hiro', isUser = false, extra } = {}) => ({ name, is_user: isUser, mes, ...(extra ? { extra } : {}) });
const user = mes => message(mes, { name: 'Alex', isUser: true });
const texts = records => records.map(record => record.message.mes);
const copyOf = (file, messages, chatMetadata = {}) => ({ file, records: readCopy({ header: { chat_metadata: chatMetadata }, messages }, file).records });

describe('parseChatText', () => {
    it('takes a .jsonl header apart from the messages', () => {
        const text = `${JSON.stringify({ user_name: 'Alex', character_name: 'Hiro', chat_metadata: { integrity: 'u1' } })}\r\n${JSON.stringify(user('Hi'))}\n`;
        const { header, messages } = parseChatText(text, 'jsonl');
        expect(header.chat_metadata.integrity).toBe('u1');
        expect(texts(messages.map(m => ({ message: m })))).toEqual(['Hi']);
    });

    it('reads a .jsonl without a header as messages only', () => {
        const { header, messages } = parseChatText(`${JSON.stringify(user('Hi'))}\n${JSON.stringify(message('Hello'))}`, 'jsonl');
        expect(header).toBeNull();
        expect(messages).toHaveLength(2);
    });
});

describe('InlineSummary summaries', () => {
    it('reads originals embedded in the summary first, then those its Ref names', () => {
        const embedded = message('summary', { extra: { ILS_Data: { OriginalMessages: [user('a')], Ref: 'r1' } } });
        const stored = message('summary', { extra: { ILS_Data: { Ref: 'r1' } } });
        const chatMetadata = { [ILS_STORE_KEY]: { r1: [user('b')] } };
        expect(inlineSummaryOriginalsOf(embedded, { chatMetadata }).map(m => m.mes)).toEqual(['a']);
        expect(inlineSummaryOriginalsOf(stored, { chatMetadata }).map(m => m.mes)).toEqual(['b']);
        expect(inlineSummaryOriginalsOf(user('plain'), { chatMetadata })).toBeNull();
    });

    it('opens a summary within a summary, and marks one whose originals are gone', () => {
        const inner = message('inner summary', { extra: { ILS_Data: { Ref: 'inner' } } });
        const outer = message('outer summary', { extra: { ILS_Data: { Ref: 'outer' } } });
        const flattened = message('flattened summary', { extra: { ILS_Data: { Ref: 'gone' } } });
        const chatMetadata = { [ILS_STORE_KEY]: { outer: [user('1'), inner], inner: [message('2'), user('3')] } };
        const read = readCopy({ header: { chat_metadata: chatMetadata }, messages: [outer, message('4'), flattened] }, 'f.jsonl');
        expect(texts(read.records)).toEqual(['1', '2', '3', '4', 'flattened summary']);
        expect(read.summaryCount).toBe(2);
        expect(read.summaryWithoutOriginalsCount).toBe(1);
        expect(read.records.at(-1).isSummaryWithoutOriginals).toBe(true);
    });

    it('keys each message by the hash EventBase records for it', () => {
        const read = readCopy({ header: null, messages: [user('Hi <b>there</b>')] }, 'f.jsonl');
        expect(read.records[0].key).toBe(String(hashSourceMessage(user('Hi <b>there</b>'))));
    });
});

describe('alignCopies', () => {
    it('matches repeated short replies by their place among the unique ones', () => {
        const a = ['x', 'ok', 'y', 'ok', 'z'];
        const b = ['x', 'ok', 'y', 'new', 'ok', 'z'];
        expect(alignCopies(a, b)).toEqual([[0, 0], [1, 1], [2, 2], [3, 4], [4, 5]]);
    });

    it('matches nothing between copies that share nothing', () => {
        expect(alignCopies(['a', 'b'], ['c', 'd'])).toEqual([]);
    });
});

describe('mergeCopies', () => {
    it('adds what a copy holds past the longest one, and where it sits in it', () => {
        const longer = copyOf('a.jsonl', [user('1'), message('2'), user('3'), message('4')]);
        const other = copyOf('b.jsonl', [user('1'), message('1.5'), message('2'), user('3'), message('4'), user('5')]);
        const merged = mergeCopies([longer, other]);
        expect(merged.baseFile).toBe('b.jsonl');
        expect(texts(merged.records)).toEqual(['1', '1.5', '2', '3', '4', '5']);
        expect(merged.decisions).toEqual([]);
    });

    it('takes the originals over the flattened summary that stands for them', () => {
        // Flatten leaves a plain message, with no InlineSummary data to tell it by.
        const withSummary = copyOf('flat.jsonl', [user('1'), message('Summary: 2 and 3 happened.'), message('4'), user('5'), message('6')]);
        const withOriginals = copyOf('old.jsonl', [user('1'), message('2'), user('3'), message('4')]);
        const merged = mergeCopies([withSummary, withOriginals]);
        expect(texts(merged.records)).toEqual(['1', '2', '3', '4', '5', '6']);
        expect(merged.decisions).toHaveLength(1);
        expect(merged.decisions[0]).toMatchObject({ at: 1, kind: 'versions', leftOut: { count: 1, files: ['flat.jsonl'] } });
        expect(merged.leftOutCount).toBe(1);
    });

    it('joins copies from before and after a Flatten, keeping the stretch both cover once', () => {
        const early = copyOf('early.jsonl', [
            message('Greeting'),
            message('[8:00 AM, April 1, 2000] One.'), user('Two.'), message('[6:00 PM, April 2, 2000] Three.'),
        ]);
        const late = copyOf('late.jsonl', [
            message('Greeting'),
            message('Summary: April 1 and 2.'),
            message('[9:00 AM, April 3, 2000] Four.'), user('Five.'), message('[7:00 PM, April 4, 2000] Six.'),
        ]);
        const merged = mergeCopies([early, late]);
        expect(texts(merged.records)).toEqual(['Greeting', expect.stringContaining('One'), 'Two.', expect.stringContaining('Three'),
            expect.stringContaining('Four'), 'Five.', expect.stringContaining('Six')]);
        expect(merged.decisions).toHaveLength(1);
        expect(merged.decisions[0]).toMatchObject({ kind: 'continued', leftOut: { count: 1, files: ['late.jsonl'], first: 'Hiro: Summary: April 1 and 2.' } });
    });

    it('joins copies that cover different stretches of story time, the earlier first', () => {
        const april = copyOf('april.jsonl', [message('[8:00 AM, April 1, 2000] A.'), user('B.')]);
        const may = copyOf('may.jsonl', [message('[8:00 AM, May 1, 2000] C.'), user('D.'), message('E.')]);
        const merged = mergeCopies([april, may]);
        expect(texts(merged.records).map(text => text.slice(-2))).toEqual(['A.', 'B.', 'C.', 'D.', 'E.']);
        expect(merged.decisions[0]).toMatchObject({ kind: 'joined', leftOut: null });
        expect(merged.leftOutCount).toBe(0);
    });

    it('keeps the swipe the story went on from', () => {
        const before = copyOf('before.jsonl', [user('Hi.'), message('[9:00 AM, April 3, 2000] First swipe.')]);
        const after = copyOf('after.jsonl', [user('Hi.'), message('[9:00 AM, April 3, 2000] Second swipe.'), user('And then?'), message('[9:30 AM, April 3, 2000] On.')]);
        const merged = mergeCopies([before, after]);
        expect(texts(merged.records)).toEqual(['Hi.', expect.stringContaining('Second swipe'), 'And then?', expect.stringContaining('On.')]);
        expect(merged.decisions[0].leftOut).toMatchObject({ count: 1, files: ['before.jsonl'] });
    });

    it('keeps the leading copy\'s version of an edited message on a tie, and reports the other', () => {
        const lead = copyOf('a.jsonl', [user('1'), message('2 edited'), user('3'), message('4')]);
        const other = copyOf('b.jsonl', [user('1'), message('2'), user('3')]);
        const merged = mergeCopies([lead, other]);
        expect(texts(merged.records)).toEqual(['1', '2 edited', '3', '4']);
        expect(merged.decisions).toHaveLength(1);
        expect(merged.decisions[0]).toMatchObject({ at: 1, kind: 'versions', leftOut: { count: 1, files: ['b.jsonl'] } });
        expect(merged.records[0].files).toEqual(['a.jsonl', 'b.jsonl']);
    });
});

describe('storyTimesOf', () => {
    it('counts time stamps, the longest run without one and steps back of over a day', () => {
        const records = [
            message('[9:00 AM, April 3, 2000] Morning.'),
            user('Sure.'),
            user('Okay.'),
            message('April 1, 2000 at 8:15 PM: a flashback.'),
            message('2000-04-03 10:30 back again'),
        ].map(m => ({ message: m }));
        const times = storyTimesOf(records);
        expect(times.datedCount).toBe(3);
        expect(times.datedAiCount).toBe(3);
        expect(times.earliest).toBe('2000-04-01T20:15:00.000Z');
        expect(times.longestUndatedRun).toEqual({ start: 1, length: 2 });
        expect(times.stepsBackOverADay.count).toBe(1);
        expect(times.stepsBackOverADay.firstFew[0].at).toBe(3);
    });
});

describe('the collection check', () => {
    it('reads hashes from an export cut into pieces anywhere', () => {
        const text = JSON.stringify({ chunks: [{ metadata: { source_message_hashes: [111, 222] } }, { metadata: { source_message_hashes: ['333'] } }] });
        for (const size of [1, 7, 23, text.length]) {
            const scanner = createExportHashScanner();
            for (let at = 0; at < text.length; at += size) scanner.push(text.slice(at, at + size));
            expect([...scanner.hashes].sort()).toEqual(['111', '222', '333']);
        }
    });

    it('finds the merged messages the collection already read, in runs', () => {
        const records = readCopy({ header: null, messages: [user('1'), message('2'), user('3'), message('4')] }, 'f').records;
        const known = new Set([records[0].key, records[1].key, records[3].key]);
        expect(readByCollection(records, known)).toEqual({ readCount: 3, runs: [{ start: 0, end: 2 }, { start: 3, end: 4 }], runCount: 2 });
    });
});

describe('sharedBetweenGroups', () => {
    const chat = (name, prefix, shared) => ({
        name,
        records: readCopy({ header: null, messages: [...shared.map(text => user(text)), ...Array.from({ length: 40 }, (_, k) => message(`${prefix} ${k}`))] }, name).records,
    });

    it('leaves out sessions that share only a template message or two', () => {
        expect(sharedBetweenGroups([chat('a', 'A', ['[OOC: WRITEBACK]']), chat('b', 'B', ['[OOC: WRITEBACK]'])])).toEqual([]);
    });

    it('names two chats that share a stretch, as one chat under two IDs does', () => {
        const stretch = Array.from({ length: 12 }, (_, k) => `shared ${k}`);
        expect(sharedBetweenGroups([chat('a', 'A', stretch), chat('b', 'B', stretch)])).toEqual([{ a: 'a', b: 'b', shared: 12 }]);
    });
});

describe('mergedChatText', () => {
    it('writes the header without the summary store, with a mark, then one message a line', () => {
        const header = { character_name: 'Hiro', chat_metadata: { integrity: 'u1', [ILS_STORE_KEY]: { r: [] } } };
        const records = readCopy({ header, messages: [user('1'), message('2')] }, 'f').records;
        const lines = mergedChatText(header, records, { files: ['f'], mergedAt: 'now' }).trim().split('\n').map(line => JSON.parse(line));
        expect(lines[0].chat_metadata[ILS_STORE_KEY]).toBeUndefined();
        expect(lines[0].chat_metadata.integrity).toBe('u1');
        expect(lines[0].chat_metadata[MERGE_MARK_KEY]).toEqual({ files: ['f'], merged_at: 'now', message_count: 2 });
        expect(lines.slice(1).map(line => line.mes)).toEqual(['1', '2']);
    });
});
