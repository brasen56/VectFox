/**
 * EventBase Retrieval Tests
 *
 * Primary purpose: REGRESSION GUARD for the "log is not defined" class of bug.
 * retrieveEvents() once referenced `log` (via log.enabled) without importing it,
 * throwing "ReferenceError: log is not defined" the moment the function ran —
 * but only at message-send time, never at import time, so npm test stayed green
 * and it shipped. This test CALLS retrieveEvents so any missing import / runtime
 * reference error inside the function body surfaces as a failure here.
 *
 * Isolation strategy (important — do NOT replace with a global vitest alias):
 * the modules eventbase-retrieval.js and eventbase-search.js read are mocked below,
 * and the SillyTavern host modules the vector-backend barrel still reaches are
 * empty mocks. This keeps the blast radius to this one file and needs no
 * vitest.config.js change. See [[project_vitest_host_stub]] for why the global
 * alias approach was abandoned (it collided with other tests' vi.mock calls).
 *
 * It also guards a search text over the embedding provider's piece size: it is searched in pieces, each embedded
 * once, and every event comes out once, at its best score, as from the two texts searched today.
 *
 * It also guards the similarity threshold: re-ranked events read their similarity
 * from a plain search, and Standard's query gets EventBase's threshold, never ChunkBase's.
 *
 * And the search's timed run (src/shared/timed-run.js): each embedding and each collection's search is a step of it,
 * with its step's signal. A text that fails to embed, or a failed search of the chat's own collection, ends the run, as
 * the turn needs both texts; another chat's collection and an archive continue, costing only their own events.
 *
 * And the story order (story-order.js): with it, recency and the visible messages are told by the story's numbers and
 * the messages' own time stamps, and Qdrant is asked for neither.
 *
 * And copies: an event marked as a copy gives its seat to the event it repeats, and a duplicate is told by the names
 * merged on StoryArc's Entity tab. The search says what became of every event it found.
 *
 * NOTE on mocking ./log.js: the `import { log }` line must still EXIST in the
 * source for the `log` binding to resolve to this mock. If someone deletes that
 * import again, `log` becomes an undefined reference and the call-time tests
 * below throw — exactly the regression we are guarding against.
 * 
 * npx vitest run --reporter=verbose 2>&1 | Tee-Object -FilePath C:\tmp\vitest-out.txt
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// --- mock every DIRECT dependency of src/features/eventbase/eventbase-retrieval.js ---
const queryCollectionMock = vi.fn();
const getQueryVectorMock = vi.fn();
const getChunkMock = vi.fn();
vi.mock('../src/features/vector-backend/vector-api.js', () => ({
    queryCollection: (...a) => queryCollectionMock(...a),
    getQueryVector: (...a) => getQueryVectorMock(...a),
    getChunk: (...a) => getChunkMock(...a),
}));

/** A distinct fake embedding per query text, so tests can tell which vector went where. */
const vectorFor = (text) => [text.length, 0.5];

// The native-rerank path's backend: none, so the plain path runs, except where the
// similarity threshold tests hand it a Qdrant backend.
vi.mock('../src/features/vector-backend/backend-registry.js', () => ({
    getBackendForCollection: vi.fn(async () => null),
    getBackend: vi.fn(async () => null),
}));

vi.mock('../src/shared/collection-ids.js', () => ({
    parseRegistryKey: vi.fn((id) => ({ backend: null, collectionId: id })),
    resolveBackendForCollection: vi.fn((id) => ({ backend: id.includes(':') ? id.split(':')[0] : null, collectionId: id })),
}));

vi.mock('../src/features/eventbase/eventbase-schema.js', () => ({
    parseEmbedText: vi.fn(() => ({})),
}));

// The Entity tab's merges of every collection a test searches.
let entityMerges = {};
vi.mock('../src/features/collections/index.js', () => ({
    getCollectionMeta: () => ({ storyEntityMerges: entityMerges }),
    setCollectionMeta: vi.fn(),
}));

const checkPluginAvailableMock = vi.fn(async () => true);
vi.mock('../src/shared/similharity-plugin.js', () => ({
    checkPluginAvailable: (...a) => checkPluginAvailableMock(...a),
}));

// Permissive log stub: every level is a no-op, predicates return false so the
// debug branches stay quiet. Mocking this avoids loading log.js -> extensions.js
// while STILL requiring the `import { log }` line to exist in the source.
vi.mock('../src/sillytavern/log.js', () => ({
    log: {
        enabled: () => false,
        domainEnabled: () => false,
        error: () => {},
        warn: () => {},
        lifecycle: () => {},
        verbose: () => {},
        trace: () => {},
        domain: () => {},
    },
}));

// SillyTavern modules the feature barrels reach; nothing this test runs uses them. SECRET_KEYS is
// read when embedding/providers.js loads.
vi.mock('../../../../extensions.js', () => ({}));
vi.mock('../../../../../script.js', () => ({}));
vi.mock('../../../../openai.js', () => ({}));
vi.mock('../../../../secrets.js', () => ({ SECRET_KEYS: {} }));
vi.mock('../../../../textgen-settings.js', () => ({}));

import {
    isDuplicateEvent,
    removeEventsVisibleInContext,
    retrieveEvents as retrieveEventsInRun,
    searchArchiveEvents as searchArchiveEventsInRun,
} from '../src/features/eventbase/eventbase-retrieval.js';
import { searchTokens } from '../src/features/embedding/search-pieces-core.js';
import { getBackend } from '../src/features/vector-backend/backend-registry.js';
import { RunEndedError, startTimedRun } from '../src/shared/timed-run.js';

/** A run with no time limit, as a preview's. */
const searchRun = () => startTimedRun({ name: 'EventBase search', timeLimitMs: null });
/** retrieveEvents in a run of its own; a test that looks at the run passes it. */
const retrieveEvents = params => retrieveEventsInRun({ run: searchRun(), ...params });
/** searchArchiveEvents in a run of its own; a test that looks at the run passes it. */
const searchArchiveEvents = (archives, searchText, topK, settings, run = searchRun()) => searchArchiveEventsInRun(archives, searchText, topK, settings, run);

const baseSettings = {
    vector_backend: 'standard',
    eventbase_retrieval_top_k: 8,
    eventbase_retrieval_min_importance: 1,
};

function makeEvent(i, overrides = {}) {
    return {
        event_id: `evt_${i}`,
        event_type: `type_${i}`,
        text: `Event number ${i} happened in the story.`,
        importance: 5,
        should_persist: false,
        source_window_end: i,
        score: 0.9 - i * 0.01,
        keywords: [`kw${i}`],
        ...overrides,
    };
}

beforeEach(() => {
    queryCollectionMock.mockReset();
    getQueryVectorMock.mockReset();
    getQueryVectorMock.mockImplementation(async (_backend, text) => vectorFor(text));
    checkPluginAvailableMock.mockReset();
    checkPluginAvailableMock.mockResolvedValue(true);
    getChunkMock.mockReset().mockResolvedValue(null);
    entityMerges = {};
});

describe('history visibility', () => {
    it.each([null, 'old'])('never compares raw and story-numbered positions from the same history (%s)', history_id => {
        const raw = makeEvent(10, { history_id, event_type: 'battle', characters: ['Nora'], score: 0.5 });
        const numbered = { ...raw, event_id: 'numbered', _storedNumbers: { source_window_end: 900 } };
        expect(isDuplicateEvent(raw, numbered, {}, name => name)).toBe(false);
        expect(isDuplicateEvent(numbered, raw, {}, name => name)).toBe(false);
        expect(isDuplicateEvent(raw, { ...raw }, {}, name => name)).toBe(true);
        expect(isDuplicateEvent(numbered, { ...numbered }, {}, name => name)).toBe(true);
    });

    const live = makeEvent(95);
    const history = makeEvent(96, { history_id: 'old-chat' });
    const settings = { deduplication_depth: 10 };

    it('never hides history by live message numbers, but still hides visible live hits including native-reranked hits', () => {
        expect(removeEventsVisibleInContext([live, history], { chatLength: 100, settings })).toEqual([history]);
        expect(removeEventsVisibleInContext([{ ...live, _rerankApplied: true }, { ...history, _rerankApplied: true }], { chatLength: 100, settings }))
            .toEqual([{ ...history, _rerankApplied: true }]);
    });

    it('still filters history by scene time or by its story-order position when one is available', () => {
        const dated = { ...history, DateTime: '2000-01-01T12:00:00.000Z' };
        const time = Date.parse(dated.DateTime);
        expect(removeEventsVisibleInContext([dated], { chatLength: 100, settings, order: { sceneSpan: { from: time - 1, to: time + 1 } } })).toEqual([]);
        expect(removeEventsVisibleInContext([history], { chatLength: 100, settings, order: { lengthOf: () => 100 } })).toEqual([]);
        expect(removeEventsVisibleInContext([history], { chatLength: 100, settings, order: { lengthOf: () => 200 } })).toEqual([history]);
    });

    it.each(['not-read', 'no-dates', 'story-time'])('keeps history without numbering for its own collection (%s)', outcome => {
        const oldHistory = makeEvent(950, { history_id: 'old-chat', _sortFrame: 'old' });
        const order = { outcome, sceneSpan: null, lengthOf: event => event._sortFrame === 'numbered' ? 1000 : undefined };
        expect(removeEventsVisibleInContext([live, oldHistory], { chatLength: 100, settings, order })).toEqual([oldHistory]);
        const dated = { ...oldHistory, DateTime: '2000-01-01T12:00:00.000Z' };
        const time = Date.parse(dated.DateTime);
        expect(removeEventsVisibleInContext([dated], { chatLength: 100, settings, order: { ...order, sceneSpan: { from: time, to: time } } })).toEqual([]);
    });
});

describe('retrieveEvents', () => {
    it('runs without throwing a ReferenceError (missing-import regression guard)', async () => {
        // THE guard: the original bug threw "ReferenceError: log is not defined"
        // on the first line of the function body. This call would have failed.
        queryCollectionMock.mockResolvedValue({ hashes: [], metadata: [] });

        await expect(retrieveEvents({
            searchText: 'what happened to the hero',
            keywordQuery: 'hero',
            chatLength: 50,
            settings: baseSettings,
            liveCollectionIds: ['standard:vf_eventbase_x'],
            additionalCandidates: [],
            skipLiveQuery: false,
        })).resolves.not.toThrow();
    });

    it('returns the {events, debug} shape', async () => {
        queryCollectionMock.mockResolvedValue({ hashes: [], metadata: [] });

        const result = await retrieveEvents({
            searchText: 'recap',
            keywordQuery: 'recap',
            chatLength: 50,
            settings: baseSettings,
            liveCollectionIds: ['standard:vf_eventbase_x'],
            additionalCandidates: [],
            skipLiveQuery: false,
        });

        expect(result).toBeTypeOf('object');
        expect(Array.isArray(result.events)).toBe(true);
        expect(result.debug).toBeTypeOf('object');
    });

    it('returns ranked events from the live query (non-empty path)', async () => {
        const metadata = [makeEvent(1), makeEvent(2), makeEvent(3)];
        queryCollectionMock.mockResolvedValue({
            hashes: metadata.map(m => m.event_id),
            metadata,
        });

        const { events, debug } = await retrieveEvents({
            searchText: 'story recap',
            keywordQuery: 'story',
            chatLength: 100,
            settings: baseSettings,
            liveCollectionIds: ['standard:vf_eventbase_x'],
            additionalCandidates: [],
            skipLiveQuery: false,
        });

        expect(queryCollectionMock).toHaveBeenCalled();
        expect(events.length).toBeGreaterThan(0);
        expect(debug.rawCount).toBeGreaterThan(0);
    });

    it('embeds each query text once and passes that vector to every collection\'s query', async () => {
        queryCollectionMock.mockResolvedValue({ hashes: [], metadata: [] });

        await retrieveEvents({
            searchText: 'story recap',
            keywordQuery: 'story',
            chatLength: 100,
            settings: baseSettings,
            liveCollectionIds: ['standard:vf_eventbase_a', 'standard:vf_eventbase_b'],
            additionalCandidates: [],
            skipLiveQuery: false,
        });

        // Two query texts × two collections = four queries, but only two embeddings.
        expect(getQueryVectorMock).toHaveBeenCalledTimes(2);
        expect(queryCollectionMock).toHaveBeenCalledTimes(4);
        for (const [, queryText, , , queryVector] of queryCollectionMock.mock.calls) {
            expect(queryVector).toEqual(vectorFor(queryText));
        }
    });

    // The turn needs both texts (D3 of reply-search-steps-and-cancel.md), so no search runs without one of them.
    it('ends the run when a search text fails to embed, and searches nothing', async () => {
        getQueryVectorMock.mockImplementation(async (_backend, text) => {
            if (text === 'story') throw new Error("Query embedding via 'openrouter' failed: 500");
            return vectorFor(text);
        });
        const run = searchRun();

        await expect(retrieveEventsInRun({
            searchText: 'story recap',
            keywordQuery: 'story',
            chatLength: 100,
            settings: baseSettings,
            liveCollectionIds: ['standard:vf_eventbase_a'],
            ownCollectionKey: 'standard:vf_eventbase_a',
            additionalCandidates: [makeEvent(10)],
            skipLiveQuery: false,
            run,
        })).rejects.toThrow("Query embedding via 'openrouter' failed: 500");

        expect(run.endReason()).toMatchObject({ kind: 'step-failed', failedStep: { kind: 'embedding', label: 'embedding the search text' } });
        expect(run.signal.aborted).toBe(true);
    });

    // Searching again fails the same way until the setup is fixed, so the run ends with the error that says what to fix.
    it('ends the run with the setup\'s own error when the texts fail to embed on it, such as a deleted embedding profile', async () => {
        const problem = 'Embedding: its connection profile was deleted in SillyTavern. Choose another on the Core page.';
        getQueryVectorMock.mockRejectedValue(Object.assign(new Error(problem), { code: 'invalid_model_config' }));
        const run = searchRun();

        await expect(retrieveEventsInRun({
            searchText: 'story recap',
            keywordQuery: 'story',
            chatLength: 100,
            settings: baseSettings,
            liveCollectionIds: ['standard:vf_eventbase_a'],
            additionalCandidates: [],
            skipLiveQuery: false,
            run,
        })).rejects.toThrow(problem);

        expect(run.endReason().error).toMatchObject({ code: 'invalid_model_config' });
        expect(queryCollectionMock).not.toHaveBeenCalled();
    });

    it('ends the run when the search of the chat\'s own collection fails', async () => {
        queryCollectionMock.mockImplementation(async (_collectionId, text) => {
            if (text === 'story') throw new Error('Qdrant answered 500');
            return { hashes: [], metadata: [] };
        });
        const run = searchRun();

        await expect(retrieveEventsInRun({
            searchText: 'story recap',
            keywordQuery: 'story',
            chatLength: 100,
            settings: baseSettings,
            liveCollectionIds: ['standard:vf_eventbase_a'],
            ownCollectionKey: 'standard:vf_eventbase_a',
            additionalCandidates: [],
            skipLiveQuery: false,
            run,
        })).rejects.toThrow('Qdrant answered 500');

        expect(run.endReason()).toMatchObject({ kind: 'step-failed', failedStep: { kind: 'database-search', label: 'searching the chat\'s events', detail: 'Standard' } });
    });

    it('counts a failed search of another chat\'s collection, and gives what the rest found', async () => {
        const metadata = [makeEvent(1)];
        queryCollectionMock.mockImplementation(async (collectionId) => {
            if (collectionId === 'standard:vf_eventbase_other') throw new Error('Qdrant answered 500');
            return { hashes: metadata.map(m => m.event_id), metadata };
        });
        const run = searchRun();

        const { events, debug } = await retrieveEventsInRun({
            searchText: 'story recap',
            keywordQuery: 'story',
            chatLength: 100,
            settings: baseSettings,
            liveCollectionIds: ['standard:vf_eventbase_a', 'standard:vf_eventbase_other'],
            ownCollectionKey: 'standard:vf_eventbase_a',
            additionalCandidates: [],
            skipLiveQuery: false,
            run,
        });

        expect(events.map(event => event.event_id)).toEqual(['evt_1']);
        expect(debug.failedSearchCount).toBe(2);
        expect(debug.searchFailureMessage).toBe('Qdrant answered 500');
        expect(run.isCurrent()).toBe(true);
    });

    it('hands each embedding and each search the signal of its step, which the run\'s end fires', async () => {
        queryCollectionMock.mockResolvedValue({ hashes: [], metadata: [] });
        const run = searchRun();

        await retrieveEventsInRun({
            searchText: 'story recap',
            keywordQuery: 'story',
            chatLength: 100,
            settings: baseSettings,
            liveCollectionIds: ['standard:vf_eventbase_a'],
            additionalCandidates: [],
            skipLiveQuery: false,
            run,
        });
        const signals = [
            ...getQueryVectorMock.mock.calls.map(call => call[3].signal),
            ...queryCollectionMock.mock.calls.map(call => call[5].signal),
        ];
        run.end();

        expect(signals).toHaveLength(4);
        for (const signal of signals) expect(signal).toBeInstanceOf(AbortSignal);
        expect(run.finishedSteps().map(step => [step.kind, step.outcome])).toEqual([
            ['embedding', 'ok'], ['embedding', 'ok'], ['database-search', 'ok'], ['database-search', 'ok'],
        ]);
    });

    it('cancels the searches still running when its run ends, and gives nothing', async () => {
        const abortedSignals = [];
        queryCollectionMock.mockImplementation((_collectionId, _text, _topK, _settings, _vector, { signal }) => new Promise((_, reject) => {
            signal.addEventListener('abort', () => {
                abortedSignals.push(signal);
                reject(signal.reason);
            });
        }));
        const run = searchRun();
        const search = retrieveEventsInRun({
            searchText: 'story recap',
            keywordQuery: 'story',
            chatLength: 100,
            settings: baseSettings,
            liveCollectionIds: ['standard:vf_eventbase_a'],
            ownCollectionKey: 'standard:vf_eventbase_a',
            additionalCandidates: [],
            skipLiveQuery: false,
            run,
        });
        await vi.waitFor(() => expect(queryCollectionMock).toHaveBeenCalledTimes(2));

        run.end();

        await expect(search).rejects.toBeInstanceOf(RunEndedError);
        expect(abortedSignals).toHaveLength(2);
        expect(run.finishedSteps().filter(step => step.kind === 'database-search').map(step => step.outcome)).toEqual(['cancelled', 'cancelled']);
    });

    it('counts no failed search when every query text embeds and every query answers', async () => {
        queryCollectionMock.mockResolvedValue({ hashes: [], metadata: [] });

        const { debug } = await retrieveEvents({
            searchText: 'story recap',
            keywordQuery: 'story',
            chatLength: 100,
            settings: baseSettings,
            liveCollectionIds: ['standard:vf_eventbase_a'],
            additionalCandidates: [],
            skipLiveQuery: false,
        });

        expect(debug.failedSearchCount).toBe(0);
        expect(debug.searchFailureMessage).toBe('');
        expect(debug.setupFailureMessage).toBe('');
    });

    it('skips the live query and folds in archive candidates without calling the backend', async () => {
        const archive = [makeEvent(10), makeEvent(11)];

        const { events, debug } = await retrieveEvents({
            searchText: 'recap',
            keywordQuery: 'recap',
            chatLength: 100,
            settings: baseSettings,
            liveCollectionIds: [],
            additionalCandidates: archive,
            skipLiveQuery: true,
        });

        expect(queryCollectionMock).not.toHaveBeenCalled();
        expect(debug.archiveCandidates).toBe(2);
        expect(Array.isArray(events)).toBe(true);
    });

    it('collapses duplicate events (same identity) from several searches into one', async () => {
        // Several searches can surface the SAME stored event.
        // Five identical copies (event_id evt_1, score 0.89) + one distinct event
        // arrive via additionalCandidates. Without identity-dedup the similarity
        // score-override escape hatch (0.89 >= 0.75) lets the duplicates through and
        // the "final" list is mostly one event repeated (observed 2026-06-02).
        const candidates = [
            makeEvent(1), makeEvent(1), makeEvent(1), makeEvent(1), makeEvent(1),
            makeEvent(2),
        ];

        const { events } = await retrieveEvents({
            searchText: 'recap',
            keywordQuery: 'recap',
            chatLength: 100,
            settings: baseSettings,
            liveCollectionIds: [],
            additionalCandidates: candidates,
            skipLiveQuery: true,
        });

        const ids = events.map(e => e.event_id);
        expect(ids.length).toBe(new Set(ids).size);                 // no repeated identity
        expect(ids.filter(id => id === 'evt_1').length).toBe(1);    // the duplicated event appears once
    });

    it('filters out events below minimum importance', async () => {
        const metadata = [
            makeEvent(1, { importance: 9 }),
            makeEvent(2, { importance: 1 }),
        ];
        queryCollectionMock.mockResolvedValue({
            hashes: metadata.map(m => m.event_id),
            metadata,
        });

        const { debug } = await retrieveEvents({
            searchText: 'q',
            keywordQuery: 'q',
            chatLength: 100,
            settings: { ...baseSettings, eventbase_retrieval_min_importance: 5 },
            liveCollectionIds: ['standard:vf_eventbase_x'],
            additionalCandidates: [],
            skipLiveQuery: false,
        });

        // Only the importance-9 event survives the >=5 filter.
        expect(debug.afterImportanceFilter).toBe(1);
    });
});

describe('retrieveEvents: copies and fates', () => {
    const search = (events, settings = {}) => {
        queryCollectionMock.mockResolvedValue({ hashes: events.map((_, i) => i + 1), metadata: events });
        return retrieveEvents({ searchText: 'who found the ledger', keywordQuery: null, chatLength: 100, settings: { ...baseSettings, ...settings }, liveCollectionIds: ['col_a'] });
    };
    const fatesOf = result => Object.fromEntries(result.debug.eventFates.map(fate => [fate.event.event_id, fate.outcome]));
    const copyOfEvent = (i, repeatedId, overrides = {}) => makeEvent(i, { continuity: { v: 1, duplicate_of: { event_id: repeatedId, status: 'active' } }, ...overrides });

    it.each([false, true])('removes visible hits before they suppress older memories (native=%s)', async native => {
        const scene = { event_type: 'battle', characters: ['Nora'], _rerankApplied: native };
        const result = await search([makeEvent(95, { ...scene, score: 0.7 }), makeEvent(89, { ...scene, score: 0.6 })], { deduplication_depth: 10 });
        expect(fatesOf(result)).toEqual({ evt_95: 'in-context', evt_89: 'sent' });
    });

    it.each(['message', 'no-dates', 'not-read'])('does not compare unrelated raw history positions (%s)', async outcome => {
        const scene = { event_type: 'battle', characters: ['Nora'], score: 0.5 };
        const events = [
            makeEvent(90, scene),
            makeEvent(91, { ...scene, history_id: 'old-a' }),
            makeEvent(92, { ...scene, history_id: 'old-b' }),
        ];
        queryCollectionMock.mockResolvedValue({ hashes: [90, 91, 92], metadata: events });
        const storyOrder = outcome === 'message' ? null : { ready: Promise.resolve({
            place: event => event, lengthOf: () => undefined, sceneSpan: null, outcome,
        }) };
        const result = await retrieveEvents({ searchText: 'the battle', chatLength: 100, settings: baseSettings, liveCollectionIds: ['col_a'], storyOrder });
        expect(result.events.map(event => event.event_id)).toEqual(['evt_90', 'evt_91', 'evt_92']);
        expect(result.events[1]._finalScore).toBe(result.events[2]._finalScore);
        expect(result.events[0]._finalScore).toBeGreaterThan(result.events[1]._finalScore);
    });

    it('sends the event a marked copy repeats, once, read from the collection when the search missed it', async () => {
        getChunkMock.mockResolvedValue({ hash: 99, text: 'the original', metadata: makeEvent(9, { score: undefined }) });
        const result = await search([copyOfEvent(1, 'evt_9'), copyOfEvent(2, 'evt_9'), makeEvent(3)]);
        expect(result.events.map(event => event.event_id)).toEqual(['evt_9', 'evt_3']);
        expect(getChunkMock).toHaveBeenCalledTimes(1);
        expect(fatesOf(result)).toEqual({ evt_9: 'sent', evt_3: 'sent', evt_1: 'replaced-by-original', evt_2: 'replaced-by-original' });
    });

    it('keeps the copy when the event it repeats is below Minimum importance', async () => {
        const result = await search([copyOfEvent(1, 'evt_2'), makeEvent(2, { importance: 1 })], { eventbase_retrieval_min_importance: 4 });
        expect(fatesOf(result)).toEqual({ evt_1: 'sent', evt_2: 'below-importance' });
    });

    it('tells a duplicate by the names merged on the Entity tab', async () => {
        const scene = { event_type: 'battle', source_window_end: 10, score: 0.5 };
        const events = [makeEvent(1, { ...scene, characters: ['Nora Vale', 'Rin Ashford'] }), makeEvent(2, { ...scene, score: 0.4, characters: ['Nora', 'Rin'] })];
        expect(fatesOf(await search(events))).toEqual({ evt_1: 'sent', evt_2: 'sent' });
        entityMerges = { 'Nora Vale': ['Nora'], 'Rin Ashford': ['Rin'] };
        expect(fatesOf(await search(events))).toEqual({ evt_1: 'sent', evt_2: 'repeats-another' });
    });

    it('says which events ranked below the cut, and which are still in the prompt', async () => {
        const result = await search([makeEvent(1), makeEvent(2), makeEvent(3), makeEvent(95)], { eventbase_retrieval_top_k: 2, deduplication_depth: 10 });
        expect(Object.values(fatesOf(result)).sort()).toEqual(['below-the-cut', 'in-context', 'sent', 'sent']);
        expect(fatesOf(result).evt_95).toBe('in-context');
    });
});

describe('retrieveEvents: events ordered by story date', () => {
    // The story ran backwards through the message numbers: event 1 is its last, event 9 its first.
    const place = event => ({ ...event, source_window_end: 100 - event.source_window_end * 10, _storyTime: Date.UTC(1500, 6, 20 - event.source_window_end, 12) });
    const orderOf = (sceneSpan = null) => ({ listingOf: () => undefined, ready: Promise.resolve({ place, lengthOf: () => 100, sceneSpan, outcome: 'story-time' }) });
    const alike = i => makeEvent(i, { score: 0.5 });
    const search = (settings, params = {}) => retrieveEvents({ searchText: 'the duel', keywordQuery: null, chatLength: 100, settings: { ...baseSettings, ...settings }, liveCollectionIds: ['qdrant:col_a'], ...params });
    const idsOf = result => result.events.map(event => event.event_id);
    const day = number => Date.UTC(1500, 6, number);
    let backend;

    beforeEach(() => {
        const events = [alike(9), alike(5), alike(1)];
        queryCollectionMock.mockResolvedValue({ hashes: [9, 5, 1], metadata: events });
        backend = { hybridQueryWithRerank: vi.fn(async () => ({ hashes: [9, 5, 1], metadata: events.map(event => ({ ...event, rerankApplied: true })) })) };
    });
    afterEach(() => { vi.mocked(getBackend).mockResolvedValue(null); });

    it('scores recency by the story, so of events alike the story\'s newest ranks first, not the chat\'s', async () => {
        expect(idsOf(await search({}))).toEqual(['evt_9', 'evt_5', 'evt_1']);
        const result = await search({}, { storyOrder: orderOf() });
        expect(idsOf(result)).toEqual(['evt_1', 'evt_5', 'evt_9']);
        expect(result.debug.storyOrder).toBe('story-time');
    });

    it('asks Qdrant\'s re-rank for no recency and no visible-message filter, and adds both itself', async () => {
        vi.mocked(getBackend).mockResolvedValue(backend);
        const settings = { vector_backend: 'qdrant', eventbase_native_rerank: true, deduplication_depth: 20 };
        const byStory = await search(settings, { storyOrder: orderOf() });
        const [, , , , asked] = backend.hybridQueryWithRerank.mock.calls[0];
        expect(asked.weights.recency).toBe(0);
        expect(asked.applyContextDedupFilter).toBe(false);
        // Event 1 is in the story's last 20 messages.
        expect(idsOf(byStory)).toEqual(['evt_5', 'evt_9']);

        backend.hybridQueryWithRerank.mockClear();
        await search(settings);
        const [, , , , askedByNumber] = backend.hybridQueryWithRerank.mock.calls[0];
        expect(askedByNumber.weights.recency).toBe(0);
        expect(askedByNumber.applyContextDedupFilter).toBe(false);
    });

    it('leaves out the events of the time the visible messages cover, another chat\'s too, and none while Skip visible events is off', async () => {
        const scene = orderOf({ from: day(15), to: day(16) });
        expect(idsOf(await search({ deduplication_depth: 4 }, { storyOrder: scene, skipContextDedup: true }))).toEqual(['evt_1', 'evt_9']);
        expect(idsOf(await search({ deduplication_depth: 0 }, { storyOrder: scene }))).toHaveLength(3);
        // With no time stamp in the messages, another chat's numbers say nothing of what they cover.
        expect(idsOf(await search({ deduplication_depth: 20 }, { storyOrder: orderOf(), skipContextDedup: true }))).toHaveLength(3);
    });
});

describe('retrieveEvents: native visibility replenishment', () => {
    afterEach(() => { vi.mocked(getBackend).mockResolvedValue(null); });

    it('scores recency before discarding candidates below the outer formula cut', async () => {
        const hits = [1, 2, 3, 4, 99].map(i => makeEvent(i, { score: 0.1, rerankApplied: true }));
        const backend = { hybridQueryWithRerank: vi.fn(async (_id, _text, limit) => ({
            hashes: hits.slice(0, limit).map(event => event.event_id), metadata: hits.slice(0, limit),
        })) };
        vi.mocked(getBackend).mockResolvedValue(backend);
        const result = await retrieveEvents({
            searchText: 'the duel', chatLength: 100, liveCollectionIds: ['qdrant:col_a'],
            settings: { ...baseSettings, vector_backend: 'qdrant', eventbase_native_rerank: true, eventbase_retrieval_top_k: 2,
                eventbase_rerank_w_cosine: 0, eventbase_rerank_w_importance: 0, eventbase_rerank_w_persist: 0, eventbase_rerank_w_recency: 1 },
        });
        expect(result.events[0].event_id).toBe('evt_99');
        const call = backend.hybridQueryWithRerank.mock.calls[0];
        expect(call[2]).toBe(call[5].prefetchLimit);
        expect(call[4].weights.recency).toBe(0);
    });

    it.each(['message numbers', 'without history', 'failed story listing', 'scene time'])('retrieves older hits below visible native results using %s', async mode => {
        const visible = Array.from({ length: 20 }, (_, i) => makeEvent(100 + i, { score: 0.9, DateTime: '2000-01-01T12:00:00.000Z' }));
        const older = makeEvent(1, { score: 0.8, DateTime: '1999-01-01T12:00:00.000Z' });
        const history = makeEvent(950, { score: 0.7, history_id: 'old-chat', DateTime: '1998-01-01T12:00:00.000Z' });
        const hits = mode === 'without history' ? [...visible, older] : [...visible, older, history];
        const backend = {
            hybridQueryWithRerank: vi.fn(async (_id, _text, limit) => {
                const metadata = hits.slice(0, limit).map(event => ({ ...event, rerankApplied: true }));
                return { hashes: metadata.map(event => event.event_id), metadata };
            }),
        };
        vi.mocked(getBackend).mockResolvedValue(backend);
        const time = Date.parse(visible[0].DateTime);
        const storyOrder = ['message numbers', 'without history'].includes(mode) ? null : { ready: Promise.resolve({
            place: event => event, lengthOf: () => undefined, outcome: 'not-read',
            sceneSpan: mode === 'scene time' ? { from: time, to: time } : null,
        }) };

        const result = await retrieveEvents({
            searchText: 'the duel', chatLength: 100, liveCollectionIds: ['qdrant:col_a'], storyOrder,
            settings: { ...baseSettings, vector_backend: 'qdrant', eventbase_native_rerank: true, eventbase_retrieval_top_k: 2, deduplication_depth: 10, eventbase_rerank_w_recency: 0 },
        });

        expect(result.events.map(event => event.event_id)).toEqual(mode === 'without history' ? ['evt_1'] : ['evt_1', 'evt_950']);
        const limits = backend.hybridQueryWithRerank.mock.calls.map(call => call[2]);
        expect(limits[0]).toBe(4);
        expect(limits.at(-1)).toBeGreaterThan(20);
        expect(getQueryVectorMock).toHaveBeenCalledTimes(1);
        expect(backend.hybridQueryWithRerank.mock.calls.every(call => call[6] === backend.hybridQueryWithRerank.mock.calls[0][6])).toBe(true);
    });

    it.each([
        { deduplication_depth: 0 },
        { deduplication_depth: 10, skipContextDedup: true },
        { deduplication_depth: 10 },
    ])('stops when visibility is skipped or the results are exhausted: %j', async ({ skipContextDedup = false, ...settings }) => {
        const hits = [95, 96, 97, 98].map(i => makeEvent(i, { rerankApplied: true }));
        const backend = { hybridQueryWithRerank: vi.fn(async (_id, _text, limit) => ({ hashes: hits.slice(0, limit).map(event => event.event_id), metadata: hits.slice(0, limit) })) };
        vi.mocked(getBackend).mockResolvedValue(backend);
        const result = await retrieveEvents({
            searchText: 'the duel', chatLength: 100, liveCollectionIds: ['qdrant:col_a'], skipContextDedup,
            settings: { ...baseSettings, vector_backend: 'qdrant', eventbase_native_rerank: true, eventbase_retrieval_top_k: 2, eventbase_rerank_w_recency: 0, ...settings },
        });
        const filtering = settings.deduplication_depth > 0 && !skipContextDedup;
        expect(result.events).toHaveLength(filtering ? 0 : 2);
        expect(backend.hybridQueryWithRerank.mock.calls.map(call => call[2])).toEqual(filtering ? [4, 8] : [4]);
    });
});

describe('retrieveEvents: the similarity threshold', () => {
    const qdrantSettings = { ...baseSettings, vector_backend: 'qdrant', eventbase_native_rerank: true };
    const prefetchLimit = baseSettings.eventbase_retrieval_top_k * 2 * 4;
    let backend;

    const retrieve = (settings, liveCollectionIds = ['qdrant:vf_eventbase_x']) => retrieveEvents({
        searchText: 'the duel at the bridge',
        keywordQuery: 'the duel',
        chatLength: 100,
        settings,
        liveCollectionIds,
        additionalCandidates: [],
        skipLiveQuery: false,
    });

    beforeEach(() => {
        const reranked = [1, 2, 3].map(i => makeEvent(i, { rerankApplied: true }));
        backend = {
            hybridQueryWithRerank: vi.fn(async () => ({ hashes: [1, 2, 3], metadata: reranked })),
            queryCollection: vi.fn(async () => ({ hashes: [1, 2], metadata: [{ hash: 1, score: 0.6 }, { hash: 2, score: 0.2 }] })),
        };
        vi.mocked(getBackend).mockResolvedValue(backend);
    });

    afterEach(() => {
        vi.mocked(getBackend).mockResolvedValue(null);
    });

    it('reads re-ranked events\' similarity from a plain search as wide as the re-rank\'s, and drops those below it', async () => {
        const { events } = await retrieve({ ...qdrantSettings, eventbase_score_threshold: 0.3 });
        expect(events.map(event => event.event_id)).toEqual(['evt_1']);
        expect(backend.queryCollection.mock.calls.map(call => call[2])).toEqual([prefetchLimit, prefetchLimit]);
        expect(backend.hybridQueryWithRerank.mock.calls.map(call => call[5])).toEqual([{ prefetchLimit }, { prefetchLimit }]);
    });

    it('runs no plain search at threshold 0, where every re-ranked event stays', async () => {
        const { events } = await retrieve(qdrantSettings);
        expect(backend.queryCollection).not.toHaveBeenCalled();
        expect(events).toHaveLength(3);
    });

    it('falls back to the plain path when the similarity search fails, which still applies the threshold', async () => {
        backend.queryCollection.mockRejectedValue(new Error('Qdrant answered 500'));
        queryCollectionMock.mockResolvedValue({ hashes: [1, 2], metadata: [makeEvent(1, { score: 0.6 }), makeEvent(2, { score: 0.2 })] });
        const { events } = await retrieve({ ...qdrantSettings, eventbase_score_threshold: 0.3 });
        expect(events.map(event => event.event_id)).toEqual(['evt_1']);
    });

    it('sends Standard\'s query EventBase\'s threshold, never a score_threshold the settings carry', async () => {
        vi.mocked(getBackend).mockResolvedValue(null);
        queryCollectionMock.mockResolvedValue({ hashes: [], metadata: [] });
        await retrieve({ ...baseSettings, score_threshold: 0.25 }, ['standard:vf_eventbase_x']);
        expect(queryCollectionMock.mock.calls.map(call => call[3].score_threshold)).toEqual([0, 0]);
    });
});

describe('a search text over the embedding provider\'s piece size', () => {
    // About 1,200 tokens over llama.cpp's piece size of 500: three pieces or more.
    const longText = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}: ${'Wren carried the lamp up the tower stairs and watched the harbor. '.repeat(6)}`).join('\n');
    const settings = { ...baseSettings, embedding_provider: 'llamacpp' };
    // Every search finds evt_1 and evt_2; the piece holding paragraph 11 finds evt_1 closest.
    const answerEverySearch = () => queryCollectionMock.mockImplementation(async (_collectionId, queryText) => {
        const metadata = [makeEvent(1, { score: queryText.includes('Paragraph 11') ? 0.95 : 0.6 }), makeEvent(2, { score: 0.5 })];
        return { hashes: metadata.map(m => m.event_id), metadata };
    });

    it('searches it in pieces, each embedded once for every collection, and keeps each event once at its best score', async () => {
        answerEverySearch();

        const { events, debug } = await retrieveEvents({
            searchText: longText,
            keywordQuery: 'lamp',
            chatLength: 100,
            settings,
            liveCollectionIds: ['standard:vf_eventbase_a', 'standard:vf_eventbase_b'],
            additionalCandidates: [],
            skipLiveQuery: false,
        });

        const searchedTexts = [...new Set(queryCollectionMock.mock.calls.map(([, queryText]) => queryText))];
        expect(searchedTexts.length).toBeGreaterThanOrEqual(4);   // the keyword and three pieces or more
        for (const text of searchedTexts) expect(searchTokens(text)).toBeLessThanOrEqual(500);
        expect(getQueryVectorMock).toHaveBeenCalledTimes(searchedTexts.length);
        expect(queryCollectionMock).toHaveBeenCalledTimes(searchedTexts.length * 2);
        expect(events.filter(e => e.event_id === 'evt_1')).toHaveLength(1);
        expect(events.find(e => e.event_id === 'evt_1').score).toBe(0.95);
        expect(debug.dualQuery).toBe(true);
    });

    it('searches each archive in pieces, keeping each event once at its best score', async () => {
        answerEverySearch();

        const events = await searchArchiveEvents([{ registryKey: 'standard:vf_archiveevent_a', collectionId: 'vf_archiveevent_a' }], longText, 16, settings);

        expect(queryCollectionMock.mock.calls.length).toBeGreaterThanOrEqual(3);
        expect(events.map(e => e.event_id)).toEqual(['evt_1', 'evt_2']);
        expect(events[0]).toMatchObject({ score: 0.95, _hash: 'evt_1', _sortFrame: 'vf_archiveevent_a' });
    });

    it('searches an archive once with a text within the size', async () => {
        answerEverySearch();

        await searchArchiveEvents([{ registryKey: 'standard:vf_archiveevent_a', collectionId: 'vf_archiveevent_a' }], 'the lamp in the tower', 16, settings);

        expect(queryCollectionMock).toHaveBeenCalledTimes(1);
        expect(queryCollectionMock.mock.calls[0][1]).toBe('the lamp in the tower');
    });
});

describe('the archive search in its run', () => {
    const settings = { ...baseSettings, embedding_provider: 'llamacpp' };
    const archives = [
        { registryKey: 'standard:vf_archiveevent_down', collectionId: 'vf_archiveevent_down' },
        { registryKey: 'standard:vf_archiveevent_up', collectionId: 'vf_archiveevent_up' },
    ];

    it('embeds the text once for every archive, and goes on without an archive whose search fails', async () => {
        queryCollectionMock.mockImplementation(async (collectionId) => {
            if (collectionId === 'standard:vf_archiveevent_down') throw new Error('Qdrant answered 500');
            const metadata = [makeEvent(1)];
            return { hashes: metadata.map(m => m.event_id), metadata };
        });
        const run = searchRun();

        const events = await searchArchiveEvents(archives, 'the lamp in the tower', 16, settings, run);

        expect(getQueryVectorMock).toHaveBeenCalledTimes(1);
        expect(queryCollectionMock.mock.calls.map(call => call[4])).toEqual([vectorFor('the lamp in the tower'), vectorFor('the lamp in the tower')]);
        expect(events.map(event => event._sortFrame)).toEqual(['vf_archiveevent_up']);
        expect(run.isCurrent()).toBe(true);
    });

    it('searches no archive with a text that failed to embed, and the run goes on', async () => {
        getQueryVectorMock.mockRejectedValue(new Error("Query embedding via 'llamacpp' failed: 500"));
        const run = searchRun();

        const events = await searchArchiveEvents(archives, 'the lamp in the tower', 16, settings, run);

        expect(queryCollectionMock).not.toHaveBeenCalled();
        expect(events).toEqual([]);
        expect(run.isCurrent()).toBe(true);
        expect(run.finishedSteps().map(step => [step.label, step.outcome])).toEqual([['embedding the search text for the archives', 'failed']]);
    });
});
