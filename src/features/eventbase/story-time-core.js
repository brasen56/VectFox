/**
 * ============================================================================
 * STORY TIME
 * ============================================================================
 * An event's message numbers say where it sat in the chat when it was read. They stop
 * being story order once a chat is flattened, rebuilt or read again: new scenes take
 * numbers old ones hold. With the Event order setting on Story date, every reader that
 * orders events reads them under numbers made here instead, from the date each event
 * happened on. They mean what message numbers mean, a place and a distance in the story,
 * so StoryArc's links, windows and scene gaps, the recency score and the order of an
 * injected block all work as they do in a chat whose numbers are right.
 *
 * Nothing stored changes: the numbers are on copies, made anew from each listing, and
 * withStoredNumbers gives the stored ones back to whoever names an event's messages.
 *
 * Pure: no host imports.
 * ============================================================================
 */

import { packTimelineSortKey } from './eventbase-schema.js';
import { timelineValueOf } from './story-arc-links-core.js';

/** What orders a chat's events: the eventbase_timeline_source setting. */
export const TIMELINE_SOURCE = Object.freeze({ MESSAGE: 'message', STORY_TIME: 'story_time' });

/** How a turn's events were ordered with the setting on Story date, as the turn's debug says. */
export const STORY_ORDER_OUTCOME = Object.freeze({ STORY_TIME: 'story-time', NO_DATES: 'no-dates', NOT_READ: 'not-read' });

/**
 * Whether events are ordered by the date they happened on, not by message number.
 * @param {object} settings - VectFox settings
 * @returns {boolean}
 */
export function isOrderedByStoryTime(settings) {
    return settings?.eventbase_timeline_source === TIMELINE_SOURCE.STORY_TIME;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const YEAR_MS = 365 * DAY_MS;
/** Dated events read on each side of one that say which year the story was in there. */
const YEAR_WITNESS_COUNT = 10;
/** How far a date may fall from the events read around it, once its year is put right, to count as a slip of the year. */
const YEAR_SLIP_DAYS = 7;

/** The fields that hold an event's place in the chat, which the story's numbers stand in for. */
const NUMBER_FIELDS = Object.freeze(['source_window_start', 'source_window_end', 'window_event_order', 'timeline_sort_key']);

// ---------------------------------------------------------------------------- Dates

/** A stored DateTime, ISO 8601 from toISOString, or as a user's edit may leave it: without seconds, a time or the Z. */
const STORED_DATE = /^(?:[+-]\d{6}|\d{4})-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?)?$/;

/**
 * When an event happened, as its DateTime says.
 * @param {object} event
 * @returns {number|null} UTC milliseconds; null without a readable date
 */
export function eventTimeOf(event) {
    const text = String(event?.DateTime ?? '').trim();
    if (!STORED_DATE.test(text)) return null;
    // Without the Z, a date with a time would be read in the browser's own time zone.
    const time = Date.parse(text.includes('T') && !text.endsWith('Z') ? `${text}Z` : text);
    return Number.isNaN(time) ? null : time;
}

/** The DateTime an event is ordered by: its own, put right or filled in by the story's numbers when they did either. */
export function storyTimeOf(event) {
    return event?._storyTime ?? eventTimeOf(event);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(?<month>jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
const DAY = '(?<day>\\d{1,2})(?:st|nd|rd|th)?';
const WEEKDAY = '(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\\.?,?\\s+)?';
const CLOCK = '(?<hour>\\d{1,2}):(?<minute>\\d{2})(?::\\d{2})?(?:\\s*(?<half>[ap])\\.?m\\b\\.?)?';
const DATES = [
    '(?<year>\\d{4})-(?<monthNumber>\\d{2})-(?<day>\\d{2})',
    '(?<year>\\d{4})\\s*年\\s*(?<monthNumber>\\d{1,2})\\s*月\\s*(?<day>\\d{1,2})\\s*日',
    `${MONTH}\\s+${DAY},?\\s+(?<year>\\d{4})`,
    `${DAY}\\s+(?:of\\s+)?${MONTH},?\\s+(?<year>\\d{4})`,
];
/** A date with a time beside it, on either side, as a message's own time stamp has. */
const CLOCKED_DATES = DATES.flatMap(date => [
    new RegExp(`(?<!\\d)${CLOCK}\\s*[,·|–—-]?\\s*(?:on\\s+)?${WEEKDAY}${date}(?!\\d)`, 'giu'),
    new RegExp(`(?<!\\d)${date}(?:T|\\s*(?:[,·|–—-]|at)?\\s*)${CLOCK}`, 'giu'),
]);

/** A clocked date's UTC milliseconds; null when its parts name no real moment. */
function timeOfMatch({ year, month, monthNumber, day, hour, minute, half }) {
    const monthIndex = month ? MONTHS.indexOf(month.toLowerCase()) : Number(monthNumber) - 1;
    let hours = Number(hour);
    if (half) {
        if (hours < 1 || hours > 12) return null;
        hours = (hours % 12) + (half.toLowerCase() === 'p' ? 12 : 0);
    }
    if (monthIndex < 0 || monthIndex > 11 || hours > 23 || Number(minute) > 59) return null;
    const date = new Date(0);
    date.setUTCFullYear(Number(year), monthIndex, Number(day));
    date.setUTCHours(hours, Number(minute));
    // A day its month does not have rolls over into the next one.
    return date.getUTCMonth() === monthIndex && date.getUTCDate() === Number(day) ? date.getTime() : null;
}

/**
 * The stretch of story time the newest messages cover, from the time stamps written in them. Only a date with a time
 * of day counts, since a date alone is often one the characters talk about.
 *
 * @param {string[]} messageTexts - The messages the AI still reads
 * @returns {{from: number, to: number}|null} null when none has a time stamp this can read
 */
export function sceneSpanOf(messageTexts) {
    const times = messageTexts.flatMap(text => CLOCKED_DATES.flatMap(pattern => [...String(text ?? '').matchAll(pattern)].map(match => timeOfMatch(match.groups))))
        .filter(time => time !== null);
    return times.length ? { from: Math.min(...times), to: Math.max(...times) } : null;
}

// ---------------------------------------------------------------------------- The story's numbers

/** What tells one event from another: its event_id, or its point's hash for an event without one. */
const identityOf = event => event.event_id ?? event._hash;

/** The window an event was read from, one read apart from another read of the same messages. */
const readWindowOf = event => JSON.stringify([event.history_id ?? null, event.source_window_start, event.source_window_end, event.created_at]);

/** An event's place within its window: as stored, or for an older event as its event_id ends with. */
function orderInWindowOf(event) {
    if (typeof event.window_event_order === 'number') return event.window_event_order;
    return Number(/_(\d+)_[a-z0-9]+$/i.exec(String(event.event_id ?? ''))?.[1] ?? 0);
}

/** Events in the order they were read: by when their window's read began, then by their place in the chat. */
function inReadOrder(events) {
    return [...events].sort((a, b) => ((a.created_at ?? 0) - (b.created_at ?? 0))
        || ((a.source_window_start ?? 0) - (b.source_window_start ?? 0))
        || (orderInWindowOf(a) - orderInWindowOf(b)));
}

const middleOf = times => [...times].sort((a, b) => a - b)[times.length >> 1];

/**
 * A date whose year slipped, put right. The events read before and after it agree on when the story was, it lies over a
 * year off both, and in their year its day and month fit them. A scene from another time keeps its date, as its day and
 * month have no reason to fit, and so does the first scene after a jump in time, whose neighbours disagree.
 *
 * @param {number} time
 * @param {number[]} before - The times of the dated events read just before it
 * @param {number[]} after - And just after
 * @returns {number}
 */
function withYearPutRight(time, before, after) {
    if (!before.length || !after.length) return time;
    const witnesses = [middleOf(before), middleOf(after)];
    const isFar = other => Math.abs(time - other) > YEAR_MS;
    if (Math.abs(witnesses[0] - witnesses[1]) > YEAR_MS || !witnesses.every(isFar)) return time;
    const storyYear = new Date(witnesses[0]).getUTCFullYear();
    for (const year of [storyYear, storyYear - 1, storyYear + 1]) {
        const moved = new Date(time);
        moved.setUTCFullYear(year);
        if (witnesses.some(witness => Math.abs(moved.getTime() - witness) <= YEAR_SLIP_DAYS * DAY_MS)) return moved.getTime();
    }
    return time;
}

/**
 * When each event happened. A slip of the year is put right, and an event with no readable date takes the date of the
 * one read just before it, or just after it when only that one is from its window.
 *
 * @param {object[]} readEvents - In read order, at least one of them dated
 * @returns {number[]} one time for each event
 */
function storyTimesOf(readEvents) {
    const dated = readEvents.map((event, place) => ({ place, time: eventTimeOf(event) })).filter(({ time }) => time !== null);
    const times = new Array(readEvents.length).fill(null);
    const timesAround = (from, to) => dated.slice(Math.max(0, from), to).map(({ time }) => time);
    dated.forEach(({ place, time }, i) => {
        times[place] = withYearPutRight(time, timesAround(i - YEAR_WITNESS_COUNT, i), timesAround(i + 1, i + 1 + YEAR_WITNESS_COUNT));
    });
    let before = -1;
    let next = 0;
    return times.map((time, place) => {
        if (time !== null) {
            before = place;
            return time;
        }
        while (next < dated.length && dated[next].place < place) next++;
        const after = dated[next]?.place ?? -1;
        const isInWindow = other => other >= 0 && readWindowOf(readEvents[other]) === readWindowOf(readEvents[place]);
        const isAfterCloser = after >= 0 && (before < 0 || (isInWindow(after) && !isInWindow(before)));
        return times[isAfterCloser ? after : before] ?? null;
    });
}

/** The messages a window holds, 1 for an event that says none. */
const windowSizeOf = event => Math.max(1, (event.source_window_end ?? 0) - (event.source_window_start ?? 0) + 1) || 1;

/**
 * Where the events of a source none of whose events has a date go in the story, as the time they sort at and their rank
 * among events of that time (0 for a dated event): a history after the dated histories, just before the chat's own
 * story when that has dates; the chat's own events after every dated event, and after an undated history. The time is
 * only where they sort: their `_storyTime` stays null, as nothing dates them.
 *
 * @param {string|null} historyId - The undated source: its history_id, or null for the chat's own events
 * @param {Map<string|null, number[]>} datedTimesBySource - The times of each source that has dates, at least one
 * @returns {{time: number, rank: number}}
 */
function placeOfUndatedSource(historyId, datedTimesBySource) {
    let earliestOwn = Infinity;
    let latestHistory = -Infinity;
    let latest = -Infinity;
    for (const [source, times] of datedTimesBySource) {
        for (const time of times) {
            if (time === null) continue;
            latest = Math.max(latest, time);
            if (source === null) earliestOwn = Math.min(earliestOwn, time);
            else latestHistory = Math.max(latestHistory, time);
        }
    }
    if (historyId === null) return { time: latest, rank: 2 };
    return Number.isFinite(earliestOwn) ? { time: earliestOwn, rank: -1 } : { time: latestHistory, rank: 1 };
}

/**
 * A chat's numbers in story order. Events are put in order of their dates, the ones of one moment in the order they were
 * read. Each stretch of them from one window takes one number, as a window's events share theirs, and the numbers grow by
 * the messages the window holds. A window whose events lie apart in the story, as another read of the same scenes falls
 * between them, shares its messages out among its stretches. So an event never counts as earlier than one it follows.
 * The chat's own events and each history take their undated events' dates from their own neighbours; a source with no
 * date at all goes where placeOfUndatedSource puts it.
 *
 * @param {object[]} events - Every event of the collection
 * @returns {{length: number, place: (event: object) => object}|null} `length` is the story's, in these numbers, as a
 *   chat's length is in message numbers. `place` gives an event under its story numbers, with `_storyTime`, null for an
 *   event of a source with no date; one stored since goes last, as a new scene does. Null when no event has a date, so
 *   message numbers stay
 */
export function storyNumberingOf(events) {
    if (!events.some(event => eventTimeOf(event) !== null)) return null;
    const readEvents = inReadOrder(events);
    // A history's extraction may be resumed out of order. Its own message positions, not
    // the time it was imported beside the live chat, identify its neighbouring dates.
    const groups = new Map();
    for (const event of readEvents) {
        const key = event.history_id ?? null;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(event);
    }
    const timeByEvent = new Map();
    const tieOrder = new Map();
    const datedTimesBySource = new Map();
    const undatedSources = [];
    for (const [historyId, group] of groups) {
        if (historyId !== null) group.sort((a, b) => ((a.source_window_start ?? 0) - (b.source_window_start ?? 0))
            || (orderInWindowOf(a) - orderInWindowOf(b)) || ((a.created_at ?? 0) - (b.created_at ?? 0)));
        const groupTimes = storyTimesOf(group);
        group.forEach((event, index) => timeByEvent.set(event, groupTimes[index]));
        if (groupTimes.every(time => time === null)) undatedSources.push(historyId);
        else datedTimesBySource.set(historyId, groupTimes);
    }
    const undatedPlaceBySource = new Map(undatedSources.map(historyId => [historyId, placeOfUndatedSource(historyId, datedTimesBySource)]));
    // Replace each history's read-order slots with its message-order events. This
    // keeps ties across sources stable without a non-transitive pairwise comparator.
    const nextInGroup = new Map();
    readEvents.forEach((event, place) => {
        const key = event.history_id ?? null;
        const index = nextInGroup.get(key) ?? 0;
        tieOrder.set(groups.get(key)[index], place);
        nextInGroup.set(key, index + 1);
    });
    const order = readEvents.map((event) => {
        const time = timeByEvent.get(event);
        const undated = undatedPlaceBySource.get(event.history_id ?? null);
        return { event, time, sortTime: undated?.time ?? time, rank: undated?.rank ?? 0, window: readWindowOf(event) };
    }).sort((a, b) => (a.sortTime - b.sortTime) || (a.rank - b.rank) || (tieOrder.get(a.event) - tieOrder.get(b.event)));

    const stretches = [];
    const stretchCountOf = new Map();
    for (const item of order) {
        if (stretches.at(-1)?.window !== item.window) {
            stretches.push({ window: item.window, items: [] });
            stretchCountOf.set(item.window, (stretchCountOf.get(item.window) ?? 0) + 1);
        }
        stretches.at(-1).items.push(item);
    }

    const numbersByIdentity = new Map();
    let start = 0;
    for (const { window, items } of stretches) {
        const size = Math.max(1, Math.round(windowSizeOf(items[0].event) / stretchCountOf.get(window)));
        items.forEach(({ event, time }, i) => numbersByIdentity.set(identityOf(event), numbersAt(start, size, i, time)));
        start += size;
    }
    const length = start;

    const place = (event) => {
        if (isUnderStoryNumbers(event)) return event;
        const numbers = numbersByIdentity.get(identityOf(event)) ?? numbersAt(length, windowSizeOf(event), orderInWindowOf(event), eventTimeOf(event));
        return { ...event, ...numbers, _storedNumbers: Object.fromEntries(NUMBER_FIELDS.map(field => [field, event[field]])) };
    };
    return { length, place };
}

/** The fields an event reads under at one place of the story. */
function numbersAt(start, size, orderInStretch, time) {
    return {
        source_window_start: start,
        source_window_end: start + size - 1,
        window_event_order: orderInStretch,
        timeline_sort_key: packTimelineSortKey(start, orderInStretch),
        _storyTime: time,
    };
}

/**
 * A collection's events under the numbers the Event order setting asks for.
 * @param {object[]} events - Every event of the collection, as stored
 * @param {object} settings - VectFox settings
 * @returns {object[]} the same list by message number, or when no event has a date
 */
export function inChosenNumbers(events, settings) {
    const numbering = isOrderedByStoryTime(settings) ? storyNumberingOf(events) : null;
    return numbering ? events.map(numbering.place) : events;
}

/** Whether an event is read under its story numbers. */
export const isUnderStoryNumbers = event => event._storedNumbers !== undefined;

/**
 * An event with the message numbers it is stored under, for whoever names its messages.
 * @param {object} event - As stored, or under its story numbers
 * @returns {object}
 */
export function withStoredNumbers(event) {
    if (!isUnderStoryNumbers(event)) return event;
    const { _storedNumbers: stored, _storyTime, ...rest } = event;
    const result = { ...rest, ...stored };
    for (const field of NUMBER_FIELDS) if (stored[field] === undefined) delete result[field];
    return result;
}

/**
 * An event's places, for a reader that keeps one over time. The story's numbers are made anew from each listing, so
 * what lasts is the stored message number, and the date with when the event was read.
 *
 * @param {object} event - As stored, or under its story numbers
 * @returns {{sortKey: number, storyTime: {time: number, readAt: number}|null}} storyTime only under its story numbers,
 *   and only with a date: an event of a source with none keeps the message number alone
 */
export function placesOfEvent(event) {
    const stored = withStoredNumbers(event);
    const isDated = isUnderStoryNumbers(event) && typeof event._storyTime === 'number';
    return {
        sortKey: timelineValueOf(stored),
        storyTime: isDated ? { time: event._storyTime, readAt: event.created_at ?? 0 } : null,
    };
}

/**
 * Where two orders disagree: how often the next window by message number takes the story back by more than a day.
 * Flashbacks and slips do it now and then; a chat whose numbers were mixed up does it all the time.
 *
 * @param {object[]} events - Every event of the collection, as stored
 * @returns {{stepCount: number, backwardCount: number, isOutOfOrder: boolean}}
 */
export function compareMessageAndStoryOrder(events) {
    const timesByStart = new Map();
    for (const event of events) {
        const time = eventTimeOf(event);
        if (time === null || typeof event.source_window_start !== 'number') continue;
        if (!timesByStart.has(event.source_window_start)) timesByStart.set(event.source_window_start, []);
        timesByStart.get(event.source_window_start).push(time);
    }
    const windowTimes = [...timesByStart].sort(([a], [b]) => a - b).map(([, times]) => middleOf(times));
    const stepCount = Math.max(0, windowTimes.length - 1);
    const backwardCount = windowTimes.filter((time, i) => i > 0 && windowTimes[i - 1] - time > DAY_MS).length;
    return { stepCount, backwardCount, isOutOfOrder: backwardCount >= 10 && backwardCount >= stepCount * 0.05 };
}
