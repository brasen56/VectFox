/**
 * ============================================================================
 * STORY ORDER OF A TURN
 * ============================================================================
 * What a turn's search needs to order events by the date they happened on, with the
 * Event order setting on Story date: each live collection's event list, read as a step
 * of the turn's run, and the story numbers made from it (story-time-core.js). StoryArc
 * reads the same lists, so a turn never lists a collection twice. A list that fails or
 * takes too long leaves that collection's events under their message numbers.
 * ============================================================================
 */

import { resolveAgenticQueryTimeoutMs, resolveEventBaseRetrievalTimeoutMs } from '../../shared/retrieval-budget.js';
import { RunEndedError } from '../../shared/timed-run.js';
import { log } from '../../sillytavern/log.js';
import { eventSearchSettings } from './eventbase-search.js';
import { listStoryEventsInRun } from './story-arc-retrieval.js';
import { STORY_ORDER_OUTCOME, isOrderedByStoryTime, sceneSpanOf, storyNumberingOf } from './story-time-core.js';

/** The share of the search's whole time a list may take, so one that hangs never costs the turn its memory. */
const LISTING_SHARE_OF_SEARCH_TIME = 2 / 3;

/**
 * A turn's story order, once its lists are read.
 * @typedef {object} StoryOrder
 * @property {(event: object) => object} place - An event under its story numbers, by its `_sortFrame`; as it is when its
 *   collection has none
 * @property {(event: object) => number|undefined} lengthOf - The length of the story an event is from, in those numbers
 * @property {{from: number, to: number}|null} sceneSpan - The story time the newest messages cover (sceneSpanOf); null
 *   while Skip visible events is off, or when they have no time stamp
 * @property {string} outcome - One of STORY_ORDER_OUTCOME, for the first collection
 */

/**
 * Starts reading what a turn's story order needs.
 *
 * @param {object} params - The retrieval params (see retrieveEvents)
 * @param {object} params.settings - VectFox settings
 * @param {string[]} [params.liveCollectionIds]
 * @param {boolean} [params.skipLiveQuery]
 * @param {string[]} [params.recentMessageTexts] - The messages Skip visible events leaves out
 * @param {import('../../shared/timed-run.js').TimedRun} params.run - The turn's run
 * @returns {{listingOf: (collectionId: string) => Promise<object[]|null>|undefined, ready: Promise<StoryOrder>}|null}
 *   null while events are ordered by message number
 */
export function startStoryOrder({ settings, liveCollectionIds, skipLiveQuery, recentMessageTexts = [], run }) {
    if (!isOrderedByStoryTime(settings) || skipLiveQuery || !liveCollectionIds?.length) return null;
    const timeLimitMs = Math.min(resolveAgenticQueryTimeoutMs(settings), resolveEventBaseRetrievalTimeoutMs(settings) * LISTING_SHARE_OF_SEARCH_TIME);
    const searchSettings = eventSearchSettings(settings);
    const listingById = new Map(liveCollectionIds.map(id => [id, listStoryEventsInRun(run, id, searchSettings, timeLimitMs)]));
    const ready = readStoryOrder(listingById, recentMessageTexts);
    // EXPECTED: a list rejects only with the end of the turn's run, which the run itself reports, and a turn that ends
    // early never reads its order.
    ready.catch((error) => {
        if (!(error instanceof RunEndedError)) log.warn('[EventBase] The story order could not be read:', error);
    });
    return { listingOf: id => listingById.get(id), ready };
}

/** @returns {Promise<StoryOrder>} */
async function readStoryOrder(listingById, recentMessageTexts) {
    const numberingById = new Map();
    const outcomes = [];
    for (const [id, listing] of listingById) {
        const events = await listing;
        const numbering = events ? storyNumberingOf(events) : null;
        if (numbering) numberingById.set(id, numbering);
        outcomes.push(numbering ? STORY_ORDER_OUTCOME.STORY_TIME : events ? STORY_ORDER_OUTCOME.NO_DATES : STORY_ORDER_OUTCOME.NOT_READ);
    }
    return {
        place: event => numberingById.get(event._sortFrame)?.place(event) ?? event,
        lengthOf: event => numberingById.get(event._sortFrame)?.length,
        sceneSpan: sceneSpanOf(recentMessageTexts),
        outcome: outcomes[0],
    };
}
