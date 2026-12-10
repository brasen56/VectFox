/**
 * Story order, the order EventBase reads a chat in (§5.4 of InternalProject/Vectfox/plans/executed/vectfox-public-api.md): a
 * message the message sources answer for as a summary reads as the messages it stands for, each of them asked about in
 * turn, so summarizing messages and restoring them leave every message's place where it was. Only a message with text
 * takes a place, as EventBase's windows read text, and an archived message's placeholder, which keeps the place of a
 * message a summarizer moved out of the chat (isArchivedMessage). A message with a numbering gap (numberingGapOf) is
 * followed by its gap's placeholders. No host imports: chat-messages.js reads the open chat and asks the message
 * sources.
 */

/** The most summaries within summaries story order opens: a summary deeper than that is read as it is. */
export const MAX_SUMMARY_DEPTH = 64;

/** The field of a message's `extra` that holds its numbering gap (numberingGapOf). */
export const NUMBERING_GAP_KEY = 'vectfox_numbering_gap';

/** The most places one numbering gap holds: a bigger count is no gap VectFox wrote, so it reads as none. */
const MAX_NUMBERING_GAP = 1_000_000;

/**
 * Whether a message holds text, which is what takes a place in story order and in EventBase's windows.
 * @param {object} message
 * @returns {boolean}
 */
export function hasText(message) {
    return typeof message?.mes === 'string' && message.mes.trim().length > 0;
}

/**
 * Whether a message is an archived message's placeholder. A summarizer that moves the messages a summary stands for out
 * of the chat, to keep the chat file small, answers for the summary with a placeholder for each of them: `archived:
 * true` and the hashes VectFox gave for the message before it moved (`chat.placeholdersOf()` in the public API). A
 * placeholder takes the message's place in story order, so no message number moves, and is read when the message was,
 * by those hashes (eventbase-message-hash.js). It has no text to read, so EventBase sends no window holding one to its
 * model, and marks none read: put back, its message reads as ever.
 * @param {object} message
 * @returns {boolean}
 */
export function isArchivedMessage(message) {
    return message?.archived === true && Array.isArray(message.hashes) && message.hashes.length > 0
        && message.hashes.every(hash => (typeof hash === 'string' && hash.trim().length > 0) || Number.isSafeInteger(hash));
}

/**
 * Whether a message takes a place in story order: one with text, or an archived message's placeholder.
 * @param {object} message
 * @returns {boolean}
 */
function takesPlace(message) {
    return hasText(message) || isArchivedMessage(message);
}

/**
 * A message's numbering gap: places kept right after it, for messages EventBase read that the chat no longer holds, as
 * an InlineSummary Flatten or a longer copy of the chat leaves. Without them, the messages after it would count from
 * where the chat's text ends, among the events EventBase stored before, and every message number reads as story
 * order. Kept on the message's `extra` as `{ count, hashes }`: how many places, and the hashes the message was read
 * under, which each place is read under too, so the gap reads as read. Each place is an archived message's
 * placeholder, so no run reads a window of it. Lining up message numbers writes it (numbering-gap.js).
 * @param {object} message
 * @returns {{count: number, hashes: Array<string|number>}|null} Null for a message without one, or one that can't be right
 */
export function numberingGapOf(message) {
    const gap = message?.extra?.[NUMBERING_GAP_KEY];
    if (!gap || typeof gap !== 'object') return null;
    if (!Number.isSafeInteger(gap.count) || gap.count < 1 || gap.count > MAX_NUMBERING_GAP) return null;
    return isArchivedMessage({ archived: true, hashes: gap.hashes }) ? gap : null;
}

/**
 * A chat in story order. Each of its messages is asked about once, and a summary's messages in turn, down to
 * MAX_SUMMARY_DEPTH summaries deep. A summary deeper than that, or a message that is one of the summaries it is read
 * inside, is read as it is, and onProblem hears of it. Something in the chat that is not a message takes no place.
 * @param {object[]} chat - The chat's messages, oldest first
 * @param {object} reading
 * @param {object} reading.chatMetadata - The chat's metadata, handed to the message sources with each message
 * @param {((message: object, asked: {chatMetadata: object}) => ({owner: string, originals: object[]}|null))|null}
 *   reading.askSources - What the message sources answer for a message: null for an ordinary one, else the owner of the
 *   source that answered and the messages the summary stands for, none for a summary read as nothing. Null while no
 *   source is set
 * @param {(problem: {kind: 'loop'|'depth', owner: string}) => void} [reading.onProblem] - Hears of each summary read
 *   as it is: one holding a summary it is read inside (loop), or one too deep (depth), with the source that answered
 * @returns {{messages: object[], places: Array<{isSummary: boolean, start: number, end: number}>}} messages: the
 *   messages with text and the placeholders of archived messages, each message's numbering gap right after it, in
 *   story order; places: for each message of the chat,
 *   in order, whether a source answered for it as a summary, and the places in story order it fills, from start up to
 *   end
 */
export function storyOrderOf(chat, { chatMetadata, askSources, onProblem = () => {} }) {
    const messages = [];
    const asked = Object.freeze({ chatMetadata });

    /**
     * Gives a message read as itself its place, and its numbering gap's places right after it, each a new placeholder.
     * @param {object} message
     */
    const placeAsItself = (message) => {
        if (!takesPlace(message)) return;
        messages.push(message);
        const gap = numberingGapOf(message);
        for (let place = 0; place < (gap?.count ?? 0); place++) {
            messages.push({ archived: true, name: '', is_user: false, hashes: [...gap.hashes] });
        }
    };

    /**
     * Reads one message into story order: its own text, or a summary's messages in its place.
     * @param {object} message
     * @param {object[]} summariesAbove - The summaries it is read inside, the outermost first
     * @param {string|null} answeredBy - The owner of the source that answered it as one of a summary's messages
     * @returns {boolean} Whether a source answered for it as a summary
     */
    const read = (message, summariesAbove, answeredBy) => {
        if (!message || typeof message !== 'object') return false;
        if (summariesAbove.includes(message)) {
            onProblem({ kind: 'loop', owner: answeredBy });
            placeAsItself(message);
            return false;
        }
        const answer = askSources ? askSources(message, asked) : null;
        if (!answer) {
            placeAsItself(message);
            return false;
        }
        if (summariesAbove.length >= MAX_SUMMARY_DEPTH) {
            onProblem({ kind: 'depth', owner: answer.owner });
            placeAsItself(message);
            return true;
        }
        const summariesBelow = [...summariesAbove, message];
        for (const original of answer.originals) read(original, summariesBelow, answer.owner);
        return true;
    };

    const places = chat.map((message) => {
        const start = messages.length;
        const isSummary = read(message, [], null);
        return { isSummary, start, end: messages.length };
    });
    return { messages, places };
}
