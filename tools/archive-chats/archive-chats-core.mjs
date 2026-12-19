/**
 * ============================================================================
 * ARCHIVE CHATS: RULES
 * ============================================================================
 * Old SillyTavern chat files, made ready for an EventBase backfill: each copy read in story order, every
 * InlineSummary summary read as the messages it stands for, and copies of one chat merged into one list of
 * messages, each message once. merge-archive-chats.mjs reads and writes the files; this module holds no I/O.
 *
 * Story order is VectFox's own (storyOrderOf in src/shared/chat-messages-core.js), asked through an
 * InlineSummary source that reads the file's own metadata, as InlineSummary's vectfox-message-source.js answers
 * in the open chat. A message's identity is the hash EventBase records for it (hashSourceMessage), so the merge
 * and the check against a collection compare what EventBase compares.
 * ============================================================================
 */

import { isArchivedMessage, storyOrderOf } from '../../src/shared/chat-messages-core.js';
import { hashSourceMessage, sourceMessageHashes } from '../../src/features/eventbase/eventbase-message-hash.js';
import { sceneSpanOf } from '../../src/features/eventbase/story-time-core.js';

/** Where InlineSummary keeps a summary's data on its message, and the parts of it this reads. */
const ILS_DATA_KEY = 'ILS_Data';
const ILS_EMBEDDED_KEY = 'OriginalMessages';
const ILS_REF_KEY = 'Ref';
/** The chat metadata store InlineSummary keeps originals in, by a summary's Ref. */
export const ILS_STORE_KEY = 'ILS_Originals';

/** The chat metadata key a merged file carries, so a later run does not take it for one more copy. */
export const MERGE_MARK_KEY = 'vectfox_archive_merge';

const DAY_MS = 24 * 60 * 60 * 1000;
/** The largest gap between two copies matched message by message; a bigger one with no shared anchor is a conflict. */
const LCS_CELL_LIMIT = 4_000_000;
/** How much of a message a report shows. */
const PREVIEW_LENGTH = 90;

// ── Reading a chat file ────────────────────────────────────────────────────────────────────────────────

/**
 * A chat file's header and messages, as SillyTavern wrote them: a .jsonl, its first line the header when it holds
 * chat_metadata or names, or a .json array or export object. Messages keep every field, as InlineSummary's data
 * sits in their `extra`.
 * @param {string} text
 * @param {string} extension - jsonl or json
 * @returns {{header: object|null, messages: object[]}}
 * @throws {SyntaxError} When a line or the file does not parse
 */
export function parseChatText(text, extension) {
    if (extension === 'json') {
        const data = JSON.parse(text);
        if (Array.isArray(data)) return { header: null, messages: data };
        const messages = data.chat ?? data.messages;
        if (!Array.isArray(messages)) throw new SyntaxError('The .json file holds no list of messages.');
        const { chat: _chat, messages: _messages, ...header } = data;
        return { header, messages };
    }
    const lines = text.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
    const first = lines[0];
    const isHeader = Boolean(first && (first.chat_metadata || first.user_name || first.character_name) && first.mes === undefined);
    return { header: isHeader ? first : null, messages: isHeader ? lines.slice(1) : lines };
}

// ── InlineSummary ──────────────────────────────────────────────────────────────────────────────────────

const summaryDataOf = message => message?.extra?.[ILS_DATA_KEY] ?? message?.[ILS_DATA_KEY] ?? null;

/**
 * The messages an InlineSummary summary stands for, as InlineSummary's own message source answers: those embedded in
 * the summary first, then those its Ref names in the chat metadata. Null for an ordinary message, and for a summary
 * whose originals are gone, as Flatten leaves it, which reads as its own text.
 * @param {object} message
 * @param {{chatMetadata?: object}} asked
 * @returns {object[]|null}
 */
export function inlineSummaryOriginalsOf(message, { chatMetadata } = {}) {
    const data = summaryDataOf(message);
    if (!data) return null;
    const embedded = data[ILS_EMBEDDED_KEY];
    if (Array.isArray(embedded) && embedded.length > 0) return embedded;
    if (typeof data[ILS_REF_KEY] === 'string') {
        const stored = chatMetadata?.[ILS_STORE_KEY]?.[data[ILS_REF_KEY]];
        if (Array.isArray(stored) && stored.length > 0) return stored;
    }
    return null;
}

/**
 * The story time a message's own time stamp gives, read as VectFox reads a scene's (sceneSpanOf: a date with a time of
 * day), the earliest when it has several.
 * @param {object} message
 * @returns {number|null} UTC milliseconds
 */
function storyTimeOfMessage(message) {
    return sceneSpanOf([message.mes])?.from ?? null;
}

/**
 * One copy of a chat in story order, as EventBase would read it: each summary as its originals, a summary within a
 * summary too. A summary whose originals are gone through a dangling Ref stays as its own text and is marked so; one
 * InlineSummary's Flatten turned into a plain message carries no mark, and reads as any message.
 * @param {{header: object|null, messages: object[]}} chat
 * @param {string} file - The copy's name, kept on each of its messages
 * @returns {{records: Array<{message: object, key: string, file: string, time: number|null,
 *   isSummaryWithoutOriginals: boolean}>,
 *   summaryCount: number, summaryWithoutOriginalsCount: number, hiddenCount: number, placeholderCount: number,
 *   problemCount: number}} records: the messages with text, in story order; summaryCount: summaries read as their
 *   originals; hiddenCount: messages SillyTavern hides (is_system), kept as story order keeps them; placeholderCount:
 *   archived-message placeholders left out, having no text; problemCount: summaries story order read as they are
 */
export function readCopy({ header, messages }, file) {
    let summaryCount = 0;
    let problemCount = 0;
    const askSources = (message, asked) => {
        const originals = inlineSummaryOriginalsOf(message, asked);
        if (!originals) return null;
        summaryCount++;
        return { owner: 'InlineSummary', originals };
    };
    const { messages: ordered } = storyOrderOf(messages, {
        chatMetadata: header?.chat_metadata ?? {},
        askSources,
        onProblem: () => { problemCount++; },
    });
    const withText = ordered.filter(message => !isArchivedMessage(message));
    const records = withText.map(message => ({
        message,
        key: String(hashSourceMessage(message)),
        file,
        time: storyTimeOfMessage(message),
        isSummaryWithoutOriginals: summaryDataOf(message) !== null,
    }));
    return {
        records,
        summaryCount,
        summaryWithoutOriginalsCount: records.filter(record => record.isSummaryWithoutOriginals).length,
        hiddenCount: records.filter(record => record.message.is_system === true).length,
        placeholderCount: ordered.length - withText.length,
        problemCount,
    };
}

// ── Lining up two copies ───────────────────────────────────────────────────────────────────────────────

/** The longest run of pairs whose second index grows, from pairs ordered by their first. */
function longestIncreasingRun(pairs) {
    const tails = [];
    const tailAt = [];
    const before = new Array(pairs.length);
    pairs.forEach(([, j], k) => {
        let low = 0;
        let high = tails.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (tails[middle] < j) low = middle + 1;
            else high = middle;
        }
        tails[low] = j;
        tailAt[low] = k;
        before[k] = low > 0 ? tailAt[low - 1] : -1;
    });
    const run = [];
    for (let k = tailAt[tails.length - 1] ?? -1; k >= 0; k = before[k]) run.push(pairs[k]);
    return run.reverse();
}

/** Pairs of the keys found once in each range, in an order both ranges agree on. */
function uniqueAnchors(a, b, aLow, aHigh, bLow, bHigh) {
    const countA = new Map();
    const countB = new Map();
    const placeB = new Map();
    for (let i = aLow; i < aHigh; i++) countA.set(a[i], (countA.get(a[i]) ?? 0) + 1);
    for (let j = bLow; j < bHigh; j++) {
        countB.set(b[j], (countB.get(b[j]) ?? 0) + 1);
        placeB.set(b[j], j);
    }
    const pairs = [];
    for (let i = aLow; i < aHigh; i++) {
        if (countA.get(a[i]) === 1 && countB.get(a[i]) === 1) pairs.push([i, placeB.get(a[i])]);
    }
    return longestIncreasingRun(pairs);
}

/** The longest common run of two small ranges, as index pairs. */
function commonRunPairs(a, b, aLow, aHigh, bLow, bHigh) {
    const n = aHigh - aLow;
    const m = bHigh - bLow;
    const width = m + 1;
    const table = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            table[i * width + j] = a[aLow + i] === b[bLow + j]
                ? table[(i + 1) * width + j + 1] + 1
                : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
        }
    }
    const pairs = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[aLow + i] === b[bLow + j]) {
            pairs.push([aLow + i, bLow + j]);
            i++;
            j++;
        } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i++;
        else j++;
    }
    return pairs;
}

function alignRange(a, b, aLow, aHigh, bLow, bHigh, out) {
    while (aLow < aHigh && bLow < bHigh && a[aLow] === b[bLow]) out.push([aLow++, bLow++]);
    const tail = [];
    while (aHigh > aLow && bHigh > bLow && a[aHigh - 1] === b[bHigh - 1]) tail.push([--aHigh, --bHigh]);
    if (aLow < aHigh && bLow < bHigh) {
        const anchors = uniqueAnchors(a, b, aLow, aHigh, bLow, bHigh);
        if (anchors.length) {
            let i0 = aLow;
            let j0 = bLow;
            for (const [i, j] of anchors) {
                alignRange(a, b, i0, i, j0, j, out);
                out.push([i, j]);
                i0 = i + 1;
                j0 = j + 1;
            }
            alignRange(a, b, i0, aHigh, j0, bHigh, out);
        } else if ((aHigh - aLow) * (bHigh - bLow) <= LCS_CELL_LIMIT) {
            out.push(...commonRunPairs(a, b, aLow, aHigh, bLow, bHigh));
        }
    }
    for (let k = tail.length - 1; k >= 0; k--) out.push(tail[k]);
}

/**
 * The messages two copies share, as index pairs in order: the same message, in the same order, in both. A patience
 * match (messages found once in each copy anchor the rest), filled in message by message between anchors.
 * @param {string[]} a - One copy's message keys
 * @param {string[]} b - The other's
 * @returns {Array<[number, number]>}
 */
export function alignCopies(a, b) {
    const out = [];
    alignRange(a, b, 0, a.length, 0, b.length, out);
    return out;
}

// ── Merging copies ─────────────────────────────────────────────────────────────────────────────────────

const previewOf = record => `${record.message.name || '?'}: ${String(record.message.mes ?? '').replace(/\s+/g, ' ').trim()}`
    .slice(0, PREVIEW_LENGTH);

function describeSide(records) {
    if (!records.length) return null;
    return {
        count: records.length,
        files: [...new Set(records.flatMap(record => record.files ?? [record.file]))],
        first: previewOf(records[0]),
        last: previewOf(records.at(-1)),
        summariesWithoutOriginals: records.filter(record => record.isSummaryWithoutOriginals).length,
    };
}

/** The latest story time among some messages, null when none carries one. */
const latestTimeOf = records => records.reduce((latest, { time }) => (time !== null && (latest === null || time > latest) ? time : latest), null);

/**
 * Of two versions of one stretch of the story, the one to keep: the one with more messages, as a summary stands for
 * many; on a tie, the second.
 */
const fullerOf = (first, second) => (first.length > second.length ? first : second);

/**
 * What one place where the list and a copy hold different messages becomes. When both carry story time stamps and one
 * side goes on later than the other ends, that side's messages up to the other's end are its version of the same
 * stretch, and the rest is story the other lacks: the stretch is kept once (fullerOf, the version the story went on
 * from on a tie), then the rest. That is how two copies with a Flatten between them join, the later one opening on
 * the summary of what the earlier holds message by message. Otherwise, with no time stamps or one end for both, they
 * are two versions of one stretch, as an edit or a swipe leaves: the one with more messages is kept, the list's on a
 * tie. Messages left out go in the report.
 * @param {object[]} ours - The list's messages there
 * @param {object[]} theirs - The copy's
 * @returns {{records: object[], decision: object}}
 */
function settleGap(ours, theirs) {
    const oursEnd = latestTimeOf(ours);
    const theirsEnd = latestTimeOf(theirs);
    if (oursEnd !== null && theirsEnd !== null && oursEnd !== theirsEnd) {
        const [earlier, later] = oursEnd < theirsEnd ? [ours, theirs] : [theirs, ours];
        const earlierEnd = Math.min(oursEnd, theirsEnd);
        const split = later.findIndex(({ time }) => time !== null && time > earlierEnd);
        const laterVersion = later.slice(0, split);
        const kept = fullerOf(earlier, laterVersion);
        const left = kept === earlier ? laterVersion : earlier;
        return {
            records: [...kept, ...later.slice(split)],
            decision: {
                kind: laterVersion.length ? 'continued' : 'joined',
                reason: laterVersion.length
                    ? 'one side goes on later in story time; the stretch both cover kept once, the version with more messages'
                    : 'the two sides cover different stretches of story time; both kept, earlier first',
                kept: describeSide([...kept, ...later.slice(split)]),
                leftOut: describeSide(left),
            },
        };
    }
    const kept = theirs.length > ours.length ? theirs : ours;
    return {
        records: kept,
        decision: {
            kind: 'versions',
            reason: oursEnd === null || theirsEnd === null
                ? 'two versions of one place, without story times to order them; the one with more messages kept'
                : 'two versions of one stretch of story time; the one with more messages kept',
            kept: describeSide(kept),
            leftOut: describeSide(kept === ours ? theirs : ours),
        },
    };
}

/**
 * Copies of one chat merged into one list, each message once, in story order. The copy with the most messages leads;
 * each other copy adds the messages it holds that the list does not, where they sit in it. A place where both hold
 * different messages is settled by settleGap, and reported with what was kept and what was left out, so the user can
 * check it.
 * @param {Array<{file: string, records: object[]}>} copies - readCopy's records, by copy
 * @returns {{records: object[], baseFile: string, addedCount: number, decisions: object[], leftOutCount: number}}
 *   records: each with `files`, the copies that hold it; decisions: each place settled, at its place in the list
 */
export function mergeCopies(copies) {
    const ordered = [...copies].sort((x, y) => y.records.length - x.records.length);
    const [base, ...others] = ordered;
    let merged = base.records.map(record => ({ ...record, files: [record.file] }));
    let addedCount = 0;
    const decisions = [];

    for (const copy of others) {
        const pairs = alignCopies(merged.map(record => record.key), copy.records.map(record => record.key));
        const next = [];
        let i0 = 0;
        let j0 = 0;
        const placeGap = (i, j) => {
            const ours = merged.slice(i0, i);
            const theirs = copy.records.slice(j0, j).map(record => ({ ...record, files: [record.file] }));
            if (!theirs.length) {
                next.push(...ours);
            } else if (!ours.length) {
                next.push(...theirs);
                addedCount += theirs.length;
            } else {
                const { records, decision } = settleGap(ours, theirs);
                decisions.push({ at: next.length, copy: copy.file, ...decision });
                next.push(...records);
            }
        };
        for (const [i, j] of pairs) {
            placeGap(i, j);
            next.push({ ...merged[i], files: [...merged[i].files, copy.file] });
            i0 = i + 1;
            j0 = j + 1;
        }
        placeGap(merged.length, copy.records.length);
        merged = next;
    }
    const leftOutCount = decisions.reduce((sum, decision) => sum + (decision.leftOut?.count ?? 0), 0);
    return { records: merged, baseFile: base.file, addedCount, decisions, leftOutCount };
}

// ── What the merged list holds ─────────────────────────────────────────────────────────────────────────

const isoOf = time => (time === null ? null : new Date(time).toISOString());

/**
 * The story time stamps the messages carry, read as VectFox reads a scene's (sceneSpanOf: a date with a time of day):
 * how many carry one, the span, the longest run without one, where the events would get no date of their own, and the
 * steps back in time of over a day, which flashbacks make now and then and a wrong merge makes often.
 * @param {object[]} records
 * @returns {object}
 */
export function storyTimesOf(records) {
    const times = records.map(record => record.time ?? storyTimeOfMessage(record.message));
    const dated = times.filter(time => time !== null);
    let longestUndated = { start: null, length: 0 };
    let runStart = null;
    times.forEach((time, place) => {
        if (time === null) {
            runStart ??= place;
            const length = place - runStart + 1;
            if (length > longestUndated.length) longestUndated = { start: runStart, length };
        } else {
            runStart = null;
        }
    });
    const stepsBack = [];
    let previous = null;
    times.forEach((time, place) => {
        if (time === null) return;
        if (previous !== null && time < previous.time - DAY_MS) stepsBack.push({ at: place, from: isoOf(previous.time), to: isoOf(time) });
        previous = { time, place };
    });
    return {
        messageCount: records.length,
        datedCount: dated.length,
        datedAiCount: records.filter((record, place) => times[place] !== null && !record.message.is_user).length,
        aiCount: records.filter(record => !record.message.is_user).length,
        first: isoOf(dated[0] ?? null),
        last: isoOf(dated.at(-1) ?? null),
        earliest: isoOf(dated.length ? dated.reduce((low, time) => Math.min(low, time)) : null),
        latest: isoOf(dated.length ? dated.reduce((high, time) => Math.max(high, time)) : null),
        longestUndatedRun: longestUndated,
        stepsBackOverADay: { count: stepsBack.length, firstFew: stepsBack.slice(0, 5) },
    };
}

/**
 * Scans a collection export for the message hashes its events carry (source_message_hashes), a piece at a time, so
 * a file of hundreds of MB never has to parse whole. Push the file's text in pieces, in order.
 * @returns {{push: (piece: string) => void, hashes: Set<string>}}
 */
export function createExportHashScanner() {
    const hashes = new Set();
    const field = '"source_message_hashes"';
    const pattern = /"source_message_hashes"\s*:\s*\[([^\]]*)\]/g;
    let carry = '';
    return {
        hashes,
        push(piece) {
            const text = carry + piece;
            pattern.lastIndex = 0;
            let end = 0;
            for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
                for (const value of match[1].split(',')) {
                    const hash = value.trim().replace(/^"|"$/g, '');
                    if (hash) hashes.add(hash);
                }
                end = pattern.lastIndex;
            }
            // Keep what may hold a field cut in two: one begun and not closed, or the start of its name.
            const open = text.lastIndexOf(field);
            carry = open >= end ? text.slice(open) : text.slice(Math.max(end, text.length - field.length));
        },
    };
}

/**
 * Which merged messages a collection's events already read, by any hash EventBase accepts for them
 * (sourceMessageHashes), with the runs of them.
 * @param {object[]} records
 * @param {Set<string>} collectionHashes - createExportHashScanner's hashes
 * @returns {{readCount: number, runs: Array<{start: number, end: number}>, runCount: number}} runs: the first 10,
 *   each from start up to end; runCount: how many there are
 */
export function readByCollection(records, collectionHashes) {
    const runs = [];
    let readCount = 0;
    records.forEach((record, place) => {
        if (!sourceMessageHashes(record.message).some(hash => collectionHashes.has(hash))) return;
        readCount++;
        const last = runs.at(-1);
        if (last && last.end === place) last.end = place + 1;
        else runs.push({ start: place, end: place + 1 });
    });
    return { readCount, runs: runs.slice(0, 10), runCount: runs.length };
}

/** The fewest messages two chats must share to be one chat under two IDs, and the share of the smaller one. */
const SHARED_STRETCH_MIN = 10;
const SHARED_STRETCH_SHARE = 0.05;

/**
 * Pairs of merged chats that share a stretch of messages, as one chat under two IDs does. Separate sessions of one
 * story share a few messages, a template such as a bare "[OOC: WRITEBACK]" or a greeting, which do not count.
 * @param {Array<{name: string, records: object[]}>} groups
 * @returns {Array<{a: string, b: string, shared: number}>} only pairs that share at least SHARED_STRETCH_MIN messages
 *   and SHARED_STRETCH_SHARE of the smaller chat
 */
export function sharedBetweenGroups(groups) {
    const keySets = groups.map(group => new Set(group.records.map(record => record.key)));
    const shared = [];
    for (let x = 0; x < groups.length; x++) {
        for (let y = x + 1; y < groups.length; y++) {
            let count = 0;
            for (const key of keySets[x]) if (keySets[y].has(key)) count++;
            const smaller = Math.min(keySets[x].size, keySets[y].size);
            if (count >= Math.max(SHARED_STRETCH_MIN, smaller * SHARED_STRETCH_SHARE)) shared.push({ a: groups[x].name, b: groups[y].name, shared: count });
        }
    }
    return shared;
}

/**
 * The merged chat as a SillyTavern .jsonl: the leading copy's header, its InlineSummary store left out as every
 * summary now stands as its messages, and a mark naming the copies; then each message on its own line.
 * @param {object|null} header - The leading copy's
 * @param {object[]} records - mergeCopies' records
 * @param {{files: string[], mergedAt: string}} mark
 * @returns {string}
 */
export function mergedChatText(header, records, { files, mergedAt }) {
    const { [ILS_STORE_KEY]: _store, ...chatMetadata } = header?.chat_metadata ?? {};
    return chatFileText({ ...(header ?? {}), chat_metadata: chatMetadata }, records.map(record => record.message), {
        key: MERGE_MARK_KEY, value: { files, merged_at: mergedAt, message_count: records.length },
    });
}

/**
 * A SillyTavern .jsonl: the header, with a mark in its chat metadata, then each message on its own line.
 * @param {object|null} header
 * @param {object[]} messages
 * @param {{key: string, value: object}} mark
 * @returns {string}
 */
export function chatFileText(header, messages, { key, value }) {
    const outHeader = { ...(header ?? {}), chat_metadata: { ...(header?.chat_metadata ?? {}), [key]: value } };
    return `${[outHeader, ...messages].map(line => JSON.stringify(line)).join('\n')}\n`;
}
