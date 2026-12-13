/**
 * ============================================================================
 * EVENT COPIES, READ
 * ============================================================================
 * Finds the events that marked copies repeat (event-copies-core.js), for a search that found the copy: among what the
 * search already holds, else by one read each of the point EventBase stores the event under. A read that fails, or takes
 * too long, leaves the copy in its place, so a turn never loses an event by it.
 * ============================================================================
 */

import { getChunk } from '../vector-backend/index.js';
import { repeatedEventIdOf, withOriginalsInPlaceOfCopies } from './event-copies-core.js';
import { eventPointHash } from './event-point-hash.js';
import { vectorDatabaseOf } from './eventbase-search.js';
import { ON_STEP_FAILURE, STEP_KINDS } from '../../shared/timed-run.js';
import { log } from '../../sillytavern/log.js';

/** The most a read of one event may hold a turn, as the copy can stand in for it. */
const REPEATED_EVENT_READ_LIMIT_MS = 2000;

/**
 * A search's events with each marked copy replaced by the event it repeats. A copy from a chat file locked here is only
 * replaced by an event the search holds: its archive is not read again.
 *
 * @param {object} params
 * @param {object[]} params.events - The search's events, each with its collection in `_sortFrame`
 * @param {object[]} [params.knownEvents] - More events at hand that a copy can repeat
 * @param {string[]} params.collectionKeys - The live collections' registry keys
 * @param {(event: object) => boolean} params.canTakeSeat - Whether the retrieval's filters allow the event
 * @param {object} params.settings - VectFox settings
 * @param {import('../../shared/timed-run.js').TimedRun} params.run - The search's run, whose steps the reads are
 * @returns {Promise<{events: object[], replaced: {copy: object, original: object}[]}>}
 */
export async function replaceEventCopies({ events, knownEvents = [], collectionKeys, canTakeSeat, settings, run }) {
    const eventById = new Map([...knownEvents, ...events].filter(event => event.event_id).map(event => [event.event_id, event]));
    const collectionOfMissingId = new Map();
    for (const event of events) {
        const repeatedId = repeatedEventIdOf(event);
        if (repeatedId && !eventById.has(repeatedId) && collectionKeys.includes(event._sortFrame)) collectionOfMissingId.set(repeatedId, event._sortFrame);
    }
    const readEvents = await Promise.all([...collectionOfMissingId].map(([eventId, collectionKey]) => run.step({
        kind: STEP_KINDS.databaseSearch,
        label: 'reading the event a copy repeats',
        detail: vectorDatabaseOf(collectionKey, settings),
        timeLimitMs: REPEATED_EVENT_READ_LIMIT_MS,
        onFailure: (error) => {
            log.warn(`[EventBase] Could not read event ${eventId}, so its copy is used:`, error);
            return ON_STEP_FAILURE.continueRun;
        },
        fallback: null,
    }, signal => _readEvent(collectionKey, eventId, settings, signal))));
    for (const event of readEvents) if (event) eventById.set(event.event_id, event);
    return withOriginalsInPlaceOfCopies(events, eventById, canTakeSeat);
}

/** One stored event, in the shape of a query hit, or null when no stored event has the ID. */
async function _readEvent(collectionKey, eventId, settings, signal) {
    const hash = eventPointHash(eventId);
    const stored = await getChunk(collectionKey, hash, settings, { signal });
    if (stored?.metadata?.event_id !== eventId) return null;
    return { ...stored.metadata, text: stored.text ?? stored.metadata.text, _hash: hash };
}
