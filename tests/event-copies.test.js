/**
 * Tests for marked copies of an event (src/features/eventbase/event-copies-core.js and event-copies.js).
 *
 * Guards that:
 *   - only an active mark of the version this branch knows makes an event a copy,
 *   - the event a copy repeats takes its place and its scores, and none of the copy's own words,
 *   - a copy stays when the event it repeats is missing, filtered, slow to read or fails to read,
 *   - the repeated event is read once, by the ID EventBase stores it under, as a step of the run, only when the search
 *     does not hold it, and never from an archive.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const getChunkMock = vi.fn();
vi.mock('../src/features/vector-backend/index.js', () => ({ getChunk: (...args) => getChunkMock(...args), queryCollection: vi.fn() }));
vi.mock('../src/shared/collection-ids.js', () => ({ resolveBackendForCollection: key => ({ backend: key.split(':')[0], collectionId: key }) }));
const logWarnMock = vi.fn();
vi.mock('../src/sillytavern/log.js', () => ({
    log: { warn: (...args) => logWarnMock(...args), error: vi.fn(), verbose: vi.fn(), trace: vi.fn(), lifecycle: vi.fn(), enabled: () => false, domainEnabled: () => false },
}));

const { repeatedEventIdOf, withOriginalsInPlaceOfCopies } = await import('../src/features/eventbase/event-copies-core.js');
const { replaceEventCopies } = await import('../src/features/eventbase/event-copies.js');
const { eventPointHash } = await import('../src/features/eventbase/event-point-hash.js');
const { startTimedRun } = await import('../src/shared/timed-run.js');

const COLLECTION = 'qdrant:vf_eventbase_chat';
const marked = (repeatedId, status = 'active', v = 1) => ({ v, duplicate_of: { event_id: repeatedId, status } });
const copyOf = (repeatedId, extra = {}) => ({
    event_id: 'copy', continuity: marked(repeatedId), score: 0.7, vectorScore: 0.6, _rerankApplied: true, _sortFrame: COLLECTION, _hash: 1, cause: 'told twice', ...extra,
});
const original = { event_id: 'original', importance: 6, text: '[discovery] Nora finds the ledger', _hash: 2 };
const storedPoint = event => ({ hash: 2, text: event.text, metadata: event });
const ids = events => events.map(event => event.event_id);
const always = () => true;

describe('repeatedEventIdOf', () => {
    it('reads an active mark, and no other', () => {
        expect(repeatedEventIdOf(copyOf('original'))).toBe('original');
        expect(repeatedEventIdOf(original)).toBeNull();
        expect(repeatedEventIdOf({ event_id: 'a', continuity: marked('original', 'dismissed') })).toBeNull();
        expect(repeatedEventIdOf({ event_id: 'a', continuity: marked('original', 'active', 2) })).toBeNull();
        expect(repeatedEventIdOf({ event_id: 'a', continuity: marked('a') })).toBeNull();
        expect(repeatedEventIdOf({ event_id: 'a', continuity: { v: 1, duplicate_of: {} } })).toBeNull();
    });
});

describe('withOriginalsInPlaceOfCopies', () => {
    it('puts the repeated event in the copy\'s place, with the copy\'s scores and its own words', () => {
        const before = { event_id: 'before' };
        const { events, replaced } = withOriginalsInPlaceOfCopies([before, copyOf('original')], new Map([['original', { ...original, _finalScore: 9 }]]), always);
        expect(ids(events)).toEqual(['before', 'original']);
        expect(events[1]).toEqual({ ...original, score: 0.7, vectorScore: 0.6, _rerankApplied: true, _sortFrame: COLLECTION });
        expect(replaced).toHaveLength(1);
        expect(replaced[0].copy.event_id).toBe('copy');
    });

    it('keeps the copy when the repeated event is not at hand, or may take no seat', () => {
        expect(ids(withOriginalsInPlaceOfCopies([copyOf('gone')], new Map(), always).events)).toEqual(['copy']);
        const refused = withOriginalsInPlaceOfCopies([copyOf('original')], new Map([['original', original]]), () => false);
        expect(ids(refused.events)).toEqual(['copy']);
        expect(refused.replaced).toEqual([]);
    });
});

describe('replaceEventCopies', () => {
    const replace = (events, extra = {}) => replaceEventCopies({
        events, collectionKeys: [COLLECTION], canTakeSeat: always, settings: {}, run: startTimedRun({ name: 'EventBase search', timeLimitMs: null }), ...extra,
    });

    beforeEach(() => {
        getChunkMock.mockReset().mockResolvedValue(storedPoint(original));
        logWarnMock.mockReset();
    });
    afterEach(() => vi.useRealTimers());

    it('reads nothing when no event is a copy', async () => {
        expect(ids((await replace([original])).events)).toEqual(['original']);
        expect(getChunkMock).not.toHaveBeenCalled();
    });

    it('reads nothing when the search, or what the caller knows, holds the repeated event', async () => {
        expect(ids((await replace([copyOf('original'), original])).events)).toEqual(['original', 'original']);
        expect(ids((await replace([copyOf('original')], { knownEvents: [original] })).events)).toEqual(['original']);
        expect(getChunkMock).not.toHaveBeenCalled();
    });

    it('reads a missing one once, by its stored ID, on its step\'s signal', async () => {
        const { events } = await replace([copyOf('original'), copyOf('original', { event_id: 'second copy' })]);
        expect(ids(events)).toEqual(['original', 'original']);
        expect(getChunkMock).toHaveBeenCalledTimes(1);
        expect(getChunkMock).toHaveBeenCalledWith(COLLECTION, eventPointHash('original'), {}, { signal: expect.any(AbortSignal) });
        expect(events[0]).toMatchObject({ text: original.text, _hash: eventPointHash('original') });
    });

    it('never reads an archive, whose copy stays', async () => {
        expect(ids((await replace([copyOf('original', { _sortFrame: 'an archive' })])).events)).toEqual(['copy']);
        expect(getChunkMock).not.toHaveBeenCalled();
    });

    it('keeps the copy when the stored point is gone, or is another event', async () => {
        getChunkMock.mockResolvedValueOnce(null).mockResolvedValueOnce(storedPoint({ ...original, event_id: 'someone else' }));
        expect(ids((await replace([copyOf('original')])).events)).toEqual(['copy']);
        expect(ids((await replace([copyOf('original')])).events)).toEqual(['copy']);
    });

    it('keeps the copy and goes on when the read fails', async () => {
        getChunkMock.mockRejectedValue(new Error('database down'));
        const run = startTimedRun({ name: 'EventBase search', timeLimitMs: null });
        expect(ids((await replace([copyOf('original')], { run })).events)).toEqual(['copy']);
        expect(run.isCurrent()).toBe(true);
        expect(logWarnMock).toHaveBeenCalled();
    });

    it('waits at most 2 seconds for a read', async () => {
        vi.useFakeTimers();
        getChunkMock.mockImplementation((collection, hash, settings, { signal }) => new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
        }));
        const replacing = replace([copyOf('original')]);
        await vi.advanceTimersByTimeAsync(2000);
        expect(ids((await replacing).events)).toEqual(['copy']);
    });
});
