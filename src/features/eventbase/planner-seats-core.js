/**
 * ============================================================================
 * PLANNER SEATS
 * ============================================================================
 * The seats Agent Mode's planner adds beside the pre-search's, which loses none of its
 * own. A query's best hits are often events the pre-search already seated, so its seats
 * go to events the pre-search did not seat: ones it never found, and ones it found and
 * then cut, which a search for that one subject can place much higher.
 * ============================================================================
 */

import { AGENTIC_SEATS_DEFAULT, AGENTIC_SEATS_MAX, AGENTIC_SEATS_MIN } from '../../shared/constants.js';

const identityOf = event => event.event_id ?? event._hash;

/**
 * How many seats the planner's searches may add: the AgentMode page's Events added.
 *
 * @param {object} [settings] - VectFox settings
 * @returns {number}
 */
export function resolveAgenticSeats(settings) {
    const seats = Math.round(Number(settings?.agentic_retrieval_seats));
    return Number.isFinite(seats) && seats > 0 ? Math.max(AGENTIC_SEATS_MIN, Math.min(AGENTIC_SEATS_MAX, seats)) : AGENTIC_SEATS_DEFAULT;
}

/**
 * The events the planner's searches add. The queries take turns, in their order, each
 * seating its best hit that has no seat yet. A hit that may not take a seat, or that
 * repeats a seated event, costs its query nothing, and the query moves on.
 *
 * @param {object} params
 * @param {object[][]} params.hitLists - Each query's hits, closest first
 * @param {object[]} params.seatedEvents - The events the pre-search kept
 * @param {number} params.seatCount - The most seats to add (resolveAgenticSeats)
 * @param {(event: object) => string} params.refusalOf - Why a retrieval's filters refuse the event, '' when they allow it
 * @param {(candidate: object, seated: object) => boolean} params.isDuplicate - Whether a candidate repeats a seated event
 * @returns {{addedEvents: object[], passedOver: {event: object, refusal: string, repeated: object|null}[]}} the added
 *   events, in the order they were seated, and the hits a turn passed over, each with why: a filter's refusal, or the
 *   seated event it repeats. A hit in neither, and not seated by the pre-search, found no seat left
 */
export function seatPlannerHits({ hitLists, seatedEvents, seatCount, refusalOf, isDuplicate }) {
    const seen = new Set(seatedEvents.map(identityOf));
    const seated = [...seatedEvents];
    const addedEvents = [];
    const passedOver = [];
    const nextHitOfList = hitLists.map(() => 0);
    let didAnyQuerySeat = true;
    while (addedEvents.length < seatCount && didAnyQuerySeat) {
        didAnyQuerySeat = false;
        for (let listPlace = 0; listPlace < hitLists.length && addedEvents.length < seatCount; listPlace++) {
            while (nextHitOfList[listPlace] < hitLists[listPlace].length) {
                const hit = hitLists[listPlace][nextHitOfList[listPlace]++];
                if (seen.has(identityOf(hit))) continue;
                seen.add(identityOf(hit));
                const refusal = refusalOf(hit);
                const repeated = refusal ? null : seated.find(other => isDuplicate(hit, other)) ?? null;
                if (refusal || repeated) {
                    passedOver.push({ event: hit, refusal, repeated });
                    continue;
                }
                seated.push(hit);
                addedEvents.push(hit);
                didAnyQuerySeat = true;
                break;
            }
        }
    }
    return { addedEvents, passedOver };
}
