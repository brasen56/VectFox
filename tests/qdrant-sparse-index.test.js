/**
 * Qdrant points and sparse vectors (src/features/vector-backend/qdrant.js, src/features/collections/collection-export.js).
 *
 * An empty sparse vector can wedge Qdrant's sparse index, so its scroll and hybrid reads fail with a server panic: a
 * text with no terms is stored with no sparse vector, on the live insert as on an import. And a collection whose hybrid
 * read says it has no usable sparse index is remembered for the session: its hybrid queries are not sent again, and each
 * search goes straight to the fallback the failed request would have reached. A transient failure, like a 504, does not
 * count.
 *
 * Only `fetch` is mocked below the backend: the backend, the sparse encoder and the stored-chunk helpers are the real
 * code. Each test uses its own collection, as the session's record is module-wide.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../script.js', () => ({ getRequestHeaders: vi.fn(() => ({})) }));
vi.mock('../../../../extensions.js', () => ({ extension_settings: {} }));
vi.mock('../../../../textgen-settings.js', () => ({ textgen_types: {}, textgenerationwebui_settings: { server_urls: {} } }));
vi.mock('../../../../openai.js', () => ({ oai_settings: {} }));
vi.mock('../../../../secrets.js', () => ({ secret_state: {} }));
vi.mock('../src/shared/similharity-plugin.js', () => ({ checkPluginAvailable: vi.fn(async () => true), resetPluginAvailableCache: vi.fn() }));
vi.mock('../src/features/embedding/providers.js', () => ({ getModelField: vi.fn(() => null), getModelFromSettings: vi.fn(() => 'test-model'), embeddingProfileRequestFields: vi.fn(async () => ({})) }));
vi.mock('../src/sillytavern/settings.js', () => ({ extension_settings: { vectfox: {} }, saveSettingsDebounced: vi.fn() }));
// The real sparse encoder runs on this tokenize: a text's words, so a text with no words has no terms.
vi.mock('../src/features/keyword-search/index.js', () => ({
    CJK_TOKENIZER_MODES: { intl: 'intl', jieba: 'jieba', jieba_tw: 'jieba_tw' },
    setCjkTokenizerMode: vi.fn(),
    ensureJiebaTokenizerLoaded: vi.fn(async () => true),
    ensureJiebaTwLoaded: vi.fn(async () => true),
    tokenize: vi.fn(text => String(text).toLowerCase().split(/\s+/).filter(Boolean)),
    languageModeLabel: vi.fn(mode => mode),
}));

const { QdrantBackend } = await import('../src/features/vector-backend/qdrant.js');

const SETTINGS = { cjk_tokenizer_mode: 'intl', embedding_provider: 'openai' };
/** What Qdrant says when a collection has no `text_sparse` slot. */
const NO_SPARSE_SLOT = 'Wrong input: Not existing vector name error: text_sparse';
/** What Qdrant says when a sparse index panics on a read. */
const SPARSE_PANIC = 'Service internal error: task panicked: OffsetZero';

const backend = new QdrantBackend();
/** The answer each route gives, by the route's last part; a route with none throws. */
let routes = {};

const ok = body => ({ ok: true, status: 200, statusText: 'OK', json: async () => body, text: async () => JSON.stringify(body) });
const failed = (status, text) => ({ ok: false, status, statusText: 'Error', json: async () => ({}), text: async () => text });
const sent = route => fetch.mock.calls.filter(([url]) => String(url).endsWith(`/chunks/${route}`));
const collectionId = name => `vf_eventbase_qdrant_${name}_67d28099-167f-4c07-a7cb-1b62e44f43d0`;

beforeEach(() => {
    routes = {
        'collection-metadata': () => ok({ payload: {} }),
        query: () => ok({ results: [] }),
        insert: () => ok({ success: true }),
    };
    vi.stubGlobal('fetch', vi.fn(async url => {
        const route = String(url).split('/chunks/')[1];
        if (!routes[route]) throw new Error(`unexpected request ${url}`);
        return routes[route]();
    }));
});

describe('a text with no terms', () => {
    it('is inserted with no sparse vector, while a text with terms keeps its own', async () => {
        await backend.insertVectorItems(collectionId('insert'), [
            { hash: 1, text: 'The gate stood open.', vector: [0.1, 0.2], metadata: {} },
            { hash: 2, text: '', vector: [0.3, 0.4], metadata: {} },
        ], SETTINGS);

        const [, request] = sent('insert')[0];
        const [withTerms, withoutTerms] = JSON.parse(request.body).items;
        expect(withTerms.sparseVector.indices.length).toBeGreaterThan(0);
        expect(withoutTerms).not.toHaveProperty('sparseVector');
        expect(withoutTerms.vector).toEqual([0.3, 0.4]);
    });
});

describe('a collection with no usable sparse index', () => {
    it('is told once by its failed re-rank, and its hybrid query is not sent after it', async () => {
        const id = collectionId('no_slot');
        routes['hybrid-query-rerank'] = () => failed(400, NO_SPARSE_SLOT);
        routes['hybrid-query'] = () => failed(400, NO_SPARSE_SLOT);

        await expect(backend.hybridQueryWithRerank(id, 'where is the gate', 5, { ...SETTINGS }, {}, {}, [0.1, 0.2]))
            .rejects.toThrow('was not sent: it has no usable sparse index');
        expect(sent('hybrid-query-rerank')).toHaveLength(1);
        expect(sent('hybrid-query')).toHaveLength(0);

        // The next search sends neither, and fails the same way, so the caller's fallback runs as before.
        await expect(backend.hybridQueryWithRerank(id, 'who keeps the lamp', 5, { ...SETTINGS }, {}, {}, [0.1, 0.2]))
            .rejects.toThrow('was not sent');
        await expect(backend.hybridQuery(id, 'who keeps the lamp', 5, { ...SETTINGS }, {}, [0.1, 0.2]))
            .rejects.toThrow('was not sent');
        expect(sent('hybrid-query-rerank')).toHaveLength(1);
        expect(sent('hybrid-query')).toHaveLength(0);
        expect(sent('query')).toHaveLength(0);
    });

    it('is told by a hybrid query that panics, and the next hybrid query sends nothing', async () => {
        const id = collectionId('panic');
        routes['hybrid-query'] = () => failed(500, SPARSE_PANIC);

        await expect(backend.hybridQuery(id, 'where is the gate', 5, { ...SETTINGS }, {}, [0.1, 0.2]))
            .rejects.toThrow('Hybrid query failed');
        expect(sent('hybrid-query')).toHaveLength(1);

        fetch.mockClear();
        await expect(backend.hybridQuery(id, 'where is the gate', 5, { ...SETTINGS }, {}, [0.1, 0.2]))
            .rejects.toThrow('was not sent');
        expect(fetch).not.toHaveBeenCalled();
    });

    it('is told by a search of several collections in one shared collection', async () => {
        const settings = { ...SETTINGS, qdrant_multitenancy: true };
        routes['hybrid-query'] = () => failed(400, NO_SPARSE_SLOT);
        const ids = [collectionId('tenant_a'), collectionId('tenant_b')];

        await expect(backend.hybridQueryCollections(ids, 'where is the gate', 5, settings, [0.1, 0.2]))
            .rejects.toThrow('Hybrid query of 2 collections');
        fetch.mockClear();
        await expect(backend.hybridQueryCollections(ids, 'where is the gate', 5, settings, [0.1, 0.2]))
            .rejects.toThrow('was not sent');
        expect(fetch).not.toHaveBeenCalled();
    });
});

describe('a transient failure', () => {
    it('leaves hybrid search on: the next search sends its requests again', async () => {
        const id = collectionId('timeout');
        routes['hybrid-query-rerank'] = () => failed(504, 'Gateway Timeout');
        routes['hybrid-query'] = () => failed(504, 'Gateway Timeout');

        await expect(backend.hybridQueryWithRerank(id, 'where is the gate', 5, { ...SETTINGS }, {}, {}, [0.1, 0.2]))
            .rejects.toThrow('Hybrid query failed');
        await expect(backend.hybridQueryWithRerank(id, 'where is the gate', 5, { ...SETTINGS }, {}, {}, [0.1, 0.2]))
            .rejects.toThrow('Hybrid query failed');
        expect(sent('hybrid-query-rerank')).toHaveLength(2);
        expect(sent('hybrid-query')).toHaveLength(2);
    });
});
