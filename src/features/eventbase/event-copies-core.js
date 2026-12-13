/**
 * ============================================================================
 * EVENT COPIES
 * ============================================================================
 * The same moment can be stored twice, as two events read from one stretch of chat. An event can carry a mark that it
 * is a copy, `continuity.duplicate_of`, which names the event it repeats. A search that finds a marked copy gives the
 * event it repeats in its place, so one moment takes one seat. Only an active mark counts: a mark that was undone stays
 * stored, with another status. Nothing stored changes.
 *
 * Pure: no host imports.
 * ============================================================================
 */

/** The version of the `continuity` field this file reads. */
const CONTINUITY_VERSION = 1;

/** What a search puts on a hit beside the event's own stored fields, which the event sent in a copy's place takes over. */
const SEARCH_FIELDS = Object.freeze([
    'score', 'originalScore', 'vectorScore', 'textScore', 'bm25Score', 'fusionScore', 'formulaScore', 'fusionMethod',
    'hybridSearch', 'nativeSparse', 'rerankApplied', '_rerankApplied', '_finalScore', '_sortFrame',
]);

/**
 * The ID of the event a marked copy repeats.
 *
 * @param {object} event
 * @returns {string|null} null for an event with no active mark
 */
export function repeatedEventIdOf(event) {
    const { continuity } = event;
    if (continuity?.v !== CONTINUITY_VERSION || continuity.duplicate_of?.status !== 'active') return null;
    const repeatedId = continuity.duplicate_of.event_id;
    return typeof repeatedId === 'string' && repeatedId !== event.event_id ? repeatedId : null;
}

/**
 * The events with each marked copy replaced by the event it repeats, in the copy's place and with its scores. A copy
 * stays when that event is not at hand, or may not take a seat itself. An event can then be in the list twice, once for
 * its own hit and once for its copy's, which the caller merges by identity.
 *
 * @param {object[]} events
 * @param {Map<string, object>} eventById - The events copies can repeat, by event ID
 * @param {(event: object) => boolean} canTakeSeat - Whether a retrieval's filters allow the event
 * @returns {{events: object[], replaced: {copy: object, original: object}[]}}
 */
export function withOriginalsInPlaceOfCopies(events, eventById, canTakeSeat) {
    const replaced = [];
    const withOriginals = events.map((event) => {
        const original = eventById.get(repeatedEventIdOf(event));
        if (!original || !canTakeSeat(original)) return event;
        replaced.push({ copy: event, original });
        const found = { ...original };
        for (const field of SEARCH_FIELDS) {
            if (event[field] === undefined) delete found[field];
            else found[field] = event[field];
        }
        return found;
    });
    return { events: withOriginals, replaced };
}
