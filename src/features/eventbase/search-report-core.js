/**
 * ============================================================================
 * SEARCH REPORT
 * ============================================================================
 * What became of each event a turn's search found, and of each search Agent Mode's
 * planner wrote, and the words the Query Tester shows for both. It reads what the
 * search already decided and changes none of it.
 *
 * Pure: no host imports.
 * ============================================================================
 */

import { parseEmbedText } from './eventbase-schema.js';
import { STORY_ORDER_OUTCOME } from './story-time-core.js';

/** What became of an event a search found. */
export const EVENT_OUTCOME = Object.freeze({
    /** Sent on a seat of the normal search's. */
    SENT: 'sent',
    /** Sent on a seat the planner's searches added. */
    ADDED_BY_PLANNER: 'added-by-planner',
    /** A marked copy, whose original the search went on with in its place. */
    REPLACED_BY_ORIGINAL: 'replaced-by-original',
    BELOW_IMPORTANCE: 'below-importance',
    /** The same cast and type as a better event from nearby messages. */
    REPEATS_ANOTHER: 'repeats-another',
    /** Its messages are still in the prompt. */
    IN_CONTEXT: 'in-context',
    /** It ranked below Events per reply. */
    BELOW_THE_CUT: 'below-the-cut',
    /** Only a planner's search found it, and the added seats were full. */
    NO_PLANNER_SEAT: 'no-planner-seat',
});

/** Which searches answered a turn. */
export const SEARCH_PATH = Object.freeze({
    NORMAL: 'normal',
    NORMAL_AND_PLANNER: 'normal-and-planner',
    STORY_ARC_BLOCK: 'story-arc-block',
});

/** What became of Agent Mode's planner on a turn. */
export const PLANNER_STATE = Object.freeze({
    OFF: 'off',
    RAN: 'ran',
    /** It wrote no search, or its setup cannot run, which its own warning says. */
    NOTHING_TO_ADD: 'nothing-to-add',
    FAILED: 'failed',
    /** StoryArc mode is on and the chat has its links, so StoryArc answers. */
    LEFT_TO_STORY_ARC: 'left-to-story-arc',
});

const identityOf = event => event.event_id ?? event._hash;

/**
 * @typedef {object} EventFate
 * @property {object} event
 * @property {string} outcome - One of EVENT_OUTCOME
 * @property {object|null} other - The event it repeats, or was replaced by
 */

/**
 * The fate of every event the normal search found, the sent ones first, in their order.
 *
 * @param {object} stages - Each stage's own decision
 * @param {object[]} stages.sentEvents
 * @param {object[]} stages.trimmedEvents
 * @param {object[]} stages.inContextEvents
 * @param {{event: object, repeated: object}[]} stages.repeats
 * @param {object[]} stages.unimportantEvents
 * @param {{copy: object, original: object}[]} stages.replaced
 * @returns {EventFate[]}
 */
export function searchedEventFates({ sentEvents, trimmedEvents, inContextEvents, repeats, unimportantEvents, replaced }) {
    const fates = outcome => event => ({ event, outcome, other: null });
    return [
        ...sentEvents.map(fates(EVENT_OUTCOME.SENT)),
        ...trimmedEvents.map(fates(EVENT_OUTCOME.BELOW_THE_CUT)),
        ...repeats.map(({ event, repeated }) => ({ event, outcome: EVENT_OUTCOME.REPEATS_ANOTHER, other: repeated })),
        ...inContextEvents.map(fates(EVENT_OUTCOME.IN_CONTEXT)),
        ...unimportantEvents.map(fates(EVENT_OUTCOME.BELOW_IMPORTANCE)),
        ...replaced.map(({ copy, original }) => ({ event: copy, outcome: EVENT_OUTCOME.REPLACED_BY_ORIGINAL, other: original })),
    ];
}

/**
 * The fates once the planner's searches took their seats: an event the normal search cut and a planner's search seated
 * is sent, and each event only a planner's search found joins the list.
 *
 * @param {object} params
 * @param {EventFate[]} params.fates - From searchedEventFates
 * @param {object[]} params.addedEvents - From seatPlannerHits
 * @param {{event: object, refusal: string, repeated: object|null}[]} params.passedOver - From seatPlannerHits
 * @param {object[][]} params.hitLists
 * @param {{copy: object, original: object}[]} params.replaced - The planner's hits that were marked copies
 * @returns {EventFate[]}
 */
export function withPlannerFates({ fates, addedEvents, passedOver, hitLists, replaced }) {
    const addedIds = new Set(addedEvents.map(identityOf));
    const passedOverById = new Map(passedOver.map(item => [identityOf(item.event), item]));
    const known = new Set(fates.map(fate => identityOf(fate.event)));
    const searched = fates.map(fate => (fate.outcome !== EVENT_OUTCOME.SENT && addedIds.has(identityOf(fate.event))
        ? { ...fate, outcome: EVENT_OUTCOME.ADDED_BY_PLANNER, other: null }
        : fate));
    const onlyPlanned = [];
    const addOnce = (fate) => {
        const id = identityOf(fate.event);
        if (known.has(id)) return;
        known.add(id);
        onlyPlanned.push(fate);
    };
    for (const event of addedEvents) addOnce({ event, outcome: EVENT_OUTCOME.ADDED_BY_PLANNER, other: null });
    for (const event of hitLists.flat()) {
        const item = passedOverById.get(identityOf(event));
        addOnce({
            event,
            outcome: item?.refusal || (item ? EVENT_OUTCOME.REPEATS_ANOTHER : EVENT_OUTCOME.NO_PLANNER_SEAT),
            other: item?.repeated ?? null,
        });
    }
    for (const { copy, original } of replaced) addOnce({ event: copy, outcome: EVENT_OUTCOME.REPLACED_BY_ORIGINAL, other: original });
    return [...searched, ...onlyPlanned];
}

/**
 * What a turn's search reports, from its debug fields.
 *
 * @param {object} [debug] - From retrieveEventsForTurn
 * @returns {{path: string, plannerState: string, plannerSearches: object[], eventFates: EventFate[], storyOrder: string}}
 *   path is one of SEARCH_PATH, plannerState one of PLANNER_STATE, plannerSearches from plannerSearchReports, storyOrder
 *   one of STORY_ORDER_OUTCOME, or '' by message number
 */
export function searchReportOf(debug) {
    return {
        path: debug?.searchPath ?? SEARCH_PATH.NORMAL,
        plannerState: debug?.planner?.state ?? PLANNER_STATE.OFF,
        plannerSearches: debug?.planner?.searches ?? [],
        eventFates: debug?.eventFates ?? [],
        storyOrder: debug?.storyOrder ?? '',
    };
}

/**
 * How each of the planner's searches did. One search runs in each collection, and its hits are counted together.
 *
 * @param {{queryText: string, hits: object[]}[]} searches - One per search and collection, in the planner's order
 * @param {object[]} sentEvents - Every event the turn sends
 * @param {object[]} addedEvents - Those on the planner's seats
 * @returns {{queryText: string, hitCount: number, addedCount: number, isClosestSent: boolean}[]}
 */
export function plannerSearchReports(searches, sentEvents, addedEvents) {
    const sentIds = new Set(sentEvents.map(identityOf));
    const addedIds = new Set(addedEvents.map(identityOf));
    return [...new Set(searches.map(search => search.queryText))].map((queryText) => {
        const hitLists = searches.filter(search => search.queryText === queryText).map(search => search.hits);
        const hitIds = new Set(hitLists.flat().map(identityOf));
        return {
            queryText,
            hitCount: hitIds.size,
            addedCount: [...hitIds].filter(id => addedIds.has(id)).length,
            isClosestSent: hitLists.some(hits => hits.length > 0 && sentIds.has(identityOf(hits[0]))),
        };
    });
}

/** How long an event's summary may be in a line of the report. */
const SUMMARY_LENGTH = 160;

/** Why an event was not sent, in the user's words. `other` is the event it repeats, or was replaced by. */
const CUT_REASON = Object.freeze({
    [EVENT_OUTCOME.BELOW_THE_CUT]: () => 'Ranked too low',
    [EVENT_OUTCOME.NO_PLANNER_SEAT]: () => 'Found by the planner, no room left',
    [EVENT_OUTCOME.REPEATS_ANOTHER]: other => `Too close to "${summaryOf(other)}"`,
    [EVENT_OUTCOME.REPLACED_BY_ORIGINAL]: other => `A copy of "${summaryOf(other)}", used in its place`,
    [EVENT_OUTCOME.IN_CONTEXT]: () => 'Its messages are still in the prompt',
    [EVENT_OUTCOME.BELOW_IMPORTANCE]: () => 'Below Minimum importance',
});

/** What the planner did on a turn the normal search answered alone. */
const PLANNER_NOTE = Object.freeze({
    [PLANNER_STATE.OFF]: 'Agent Mode is off.',
    [PLANNER_STATE.NOTHING_TO_ADD]: 'Agent Mode\'s planner gave no searches.',
    [PLANNER_STATE.FAILED]: 'Agent Mode\'s planner failed.',
    [PLANNER_STATE.LEFT_TO_STORY_ARC]: 'Agent Mode\'s planner did not run, as StoryArc has this chat\'s links.',
});

function summaryOf(event) {
    const text = String(event.summary || parseEmbedText(String(event.text ?? '')).summary || event.text || '').replace(/\s+/g, ' ').trim();
    return text.length > SUMMARY_LENGTH ? `${text.slice(0, SUMMARY_LENGTH).trimEnd()}…` : text;
}

/** An event's story time as the report prints it: to the minute, '' when it has none. */
const storyTimeOf = event => String(event.DateTime ?? '').replace('T', ' ').replace(/:\d{2}(\.\d+)?Z?$/, '');

/** What ordered a turn's events, when the Event order setting is on Story date. */
const ORDER_NOTE = Object.freeze({
    [STORY_ORDER_OUTCOME.STORY_TIME]: ' Ordered by story date.',
    [STORY_ORDER_OUTCOME.NO_DATES]: ' No event has a date, so they are ordered by message number.',
    [STORY_ORDER_OUTCOME.NOT_READ]: ' The event list could not be read in time, so they are ordered by message number.',
});

function pathTextOf({ path, plannerState, eventFates }) {
    if (path === SEARCH_PATH.STORY_ARC_BLOCK) return 'StoryArc answered with its own events, in place of the normal search\'s.';
    if (path === SEARCH_PATH.NORMAL) return `The normal search answered. ${PLANNER_NOTE[plannerState]}`;
    const countOf = outcome => eventFates.filter(fate => fate.outcome === outcome).length;
    return `Events sent: ${countOf(EVENT_OUTCOME.SENT)} from the normal search, ${countOf(EVENT_OUTCOME.ADDED_BY_PLANNER)} from Agent Mode's planner.`;
}

/**
 * A search report in words, for the Query Tester.
 *
 * @param {ReturnType<typeof searchReportOf>|undefined} searchReport - None when nothing was searched, or the run ended
 * @returns {{pathText: string, plannerLines: string[], cutLines: string[]}} which searches answered; a line for each of
 *   the planner's searches; and one for each event found and not sent, with why
 */
export function describeSearchReport(searchReport) {
    if (!searchReport) return { pathText: '', plannerLines: [], cutLines: [] };
    return {
        pathText: `${pathTextOf(searchReport)}${ORDER_NOTE[searchReport.storyOrder] ?? ''}`,
        plannerLines: searchReport.plannerSearches.map(({ queryText, hitCount, addedCount, isClosestSent }) =>
            `${queryText} · ${hitCount} found, ${addedCount} added, ${hitCount === 0 ? 'no closest event' : `closest event ${isClosestSent ? 'sent' : 'not sent'}`}`),
        cutLines: searchReport.eventFates
            .filter(({ outcome }) => outcome in CUT_REASON)
            .map(({ event, outcome, other }) => [CUT_REASON[outcome](other), storyTimeOf(event), event.event_type, summaryOf(event)].filter(Boolean).join(' · ')),
    };
}
