/**
 * ============================================================================
 * LINE UP MESSAGE NUMBERS, THE PURE PART
 * ============================================================================
 * A chat shorter than what EventBase read, after an InlineSummary Flatten or messages read in a longer copy of the
 * chat, numbers its new messages from where its text ends, among the events stored before. Every reader takes a
 * message number for story order: StoryArc links a new event only to events of lower numbers, and the newest events
 * are the highest. Lining up keeps a numbering gap (numberingGapOf) right after the last message EventBase read, so the
 * next message counts on from the tip, one past the last message any stored event read. This file works out where the
 * gap goes and what it moves; numbering-gap.js writes it. No host imports.
 * ============================================================================
 */

import { isArchivedMessage, numberingGapOf } from '../../shared/chat-messages-core.js';

/** Why there is nothing to line up. */
export const NUMBERING_GAP_REASON = Object.freeze({
    /** No tip is known: no stored event says how far EventBase read. */
    noTip: 'no-tip',
    /** No message of the chat is read, so nothing says where the read story ends in it. */
    nothingRead: 'nothing-read',
    /** The message after the last one read is already numbered at or past the tip. */
    linedUp: 'lined-up',
    /** The last message read is an archived message's placeholder, which holds no gap of its own. */
    archivedLast: 'archived-last',
});

/**
 * The places of a chat in story order that hold a numbering gap: each message read as itself that has one.
 * @param {object[]} messages - The chat in story order
 * @returns {Array<{index: number, message: object, count: number}>} Oldest first
 */
export function numberingGapsIn(messages) {
    const gaps = [];
    messages.forEach((message, index) => {
        const gap = numberingGapOf(message);
        if (gap) gaps.push({ index, message, count: gap.count });
    });
    return gaps;
}

/**
 * Where a numbering gap goes, and how many places it holds: right after the last message read, so the message after
 * it is numbered at the tip. When the last message read is the last place of a gap already there, that gap grows.
 * The auto-sync start point, past the last message read, moves with the messages it named.
 *
 * @param {object} chat
 * @param {object[]} chat.messages - The chat in story order, gaps already kept included
 * @param {(message: object) => boolean} chat.isRead - Whether EventBase read a message, by its hashes
 * @param {number|null|undefined} chat.tip - One past the last message any stored event read
 * @param {number|null} [chat.marker] - The auto-sync start point, a message number
 * @returns {{reason: string}|{anchor: object, anchorIndex: number, lastReadIndex: number, count: number,
 *   gapCount: number, marker: {from: number, to: number}|null}} reason (NUMBERING_GAP_REASON) when there is nothing to
 *   line up; else the message that holds the gap, its place, the last message read, the places added, the places its
 *   gap holds then, and the start point's move, null when it stays
 */
export function planNumberingGap({ messages, isRead, tip, marker = null }) {
    if (!Number.isSafeInteger(tip) || tip < 1) return { reason: NUMBERING_GAP_REASON.noTip };
    const lastReadIndex = messages.findLastIndex(message => isRead(message));
    if (lastReadIndex < 0) return { reason: NUMBERING_GAP_REASON.nothingRead };
    const count = tip - (lastReadIndex + 1);
    if (count < 1) return { reason: NUMBERING_GAP_REASON.linedUp };

    // A placeholder holds no gap. The last one read may be a gap's own last place, and that gap grows; any other is
    // an archived message's, whose summarizer keeps its places.
    let anchorIndex = lastReadIndex;
    while (anchorIndex >= 0 && isArchivedMessage(messages[anchorIndex])) anchorIndex--;
    const anchor = messages[anchorIndex];
    const heldGap = anchorIndex >= 0 ? numberingGapOf(anchor) : null;
    const isGapEnd = anchorIndex === lastReadIndex || (heldGap !== null && anchorIndex + heldGap.count === lastReadIndex);
    if (!isGapEnd) return { reason: NUMBERING_GAP_REASON.archivedLast };

    const isMarkerMoved = typeof marker === 'number' && marker > lastReadIndex;
    return {
        anchor,
        anchorIndex,
        lastReadIndex,
        count,
        gapCount: (heldGap?.count ?? 0) + count,
        marker: isMarkerMoved ? { from: marker, to: marker + count } : null,
    };
}

/**
 * Taking out every numbering gap: the places they free, and where the auto-sync start point goes, so it names the
 * same message as before, or the first one after a gap it pointed inside.
 * @param {object[]} messages - The chat in story order, gaps included
 * @param {number|null} [marker] - The auto-sync start point, a message number
 * @returns {{gaps: Array<{index: number, message: object, count: number}>, count: number,
 *   marker: {from: number, to: number}|null}}
 */
export function planNumberingGapRemoval(messages, marker = null) {
    const gaps = numberingGapsIn(messages);
    const count = gaps.reduce((sum, gap) => sum + gap.count, 0);
    if (typeof marker !== 'number') return { gaps, count, marker: null };
    const freedBefore = gaps.reduce((sum, { index, count: places }) => {
        if (marker > index + places) return sum + places;
        if (marker > index) return sum + marker - (index + 1);
        return sum;
    }, 0);
    return { gaps, count, marker: freedBefore > 0 ? { from: marker, to: marker - freedBefore } : null };
}
