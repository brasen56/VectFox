/**
 * ============================================================================
 * ARCHIVE CHATS: PRUNING
 * ============================================================================
 * The meta of an old chat taken out before EventBase reads it, so a backfill reads story only. prune-archive-chats.mjs
 * reads and writes the files; this module holds no I/O.
 *
 * What counts as meta is what the chats themselves mark: a tool-call display; a user message opening on an OOC tag
 * ("[OOC: QUERY] ..."), a bracketed tag ("[SESSION_WRITEBACK] ...") or a command ("!updatesheet ..."); and the AI
 * replies to one, when the tag's replies are always meta (a session resume's "state loaded", a writeback) or the reply
 * reads as meta (a bracketed tag, a sheet's heading, a bold label, an acknowledgement). A story reply to an
 * instruction ("[OOC: VIOLATION] ...") stays, and when it shares most of its words with the AI reply before the
 * instruction, that earlier reply is flagged, as one the story rewrote: flagged, not removed, for the user to check.
 *
 * An AI message that opens on an OOC note and goes on with the story ("[OOC: Acknowledged.] *** Mikhail ...") keeps
 * the story: the note is taken out when what follows carries a story time stamp and reads as story.
 *
 * Hidden messages that stay are shown again, as VectFox's chat-file reader leaves hidden messages out.
 * ============================================================================
 */

import { sceneSpanOf } from '../../src/features/eventbase/story-time-core.js';

/** The chat metadata key a pruned file or a review file carries, so a later run does not prune it again. */
export const PRUNE_MARK_KEY = 'vectfox_archive_prune';

/** The share of words an instruction's story reply has in common with the reply before it, to flag that one. */
export const REWRITE_SHARED_WORDS = 0.25;

const TOOL_CALLS = /^<details>\s*<summary>\s*Tool calls/i;
const OOC_OPENING = /^\[\s*OOC\b\s*:?\s*([^\]\n]*)/i;
const TAG_OPENING = /^\[([A-Z][A-Z_ ]{2,})\]/;
const COMMAND_OPENING = /^!(\w+)/;

/** Tags whose replies are meta whatever they read like: what a session's bookkeeping sends. */
const META_REPLY_TAGS = Object.freeze(['SESSION_RESUME', 'WRITEBACK', 'SESSION_WRITEBACK', 'COMPRESSION', 'SESSION_ZERO', 'NPC_CARD', 'LORE']);

/** How a reply that reads as meta opens. */
const META_OPENINGS = Object.freeze([
    /^\[\s*OOC\b/i,
    /^\[[A-Z][A-Z_ ]{2,}\]/,
    /^#/,
    /^\*\*\[?[A-Z][A-Z0-9_ —–\-:&/()]{3,}(?:\]|\*\*)/,
    /^\*\*[A-Z][\w ]{0,40}:\*\*/,
    /^\*\(/,
    /^\*{0,2}(?:Canonical|Session) state\b/i,
    /^SUMMARY:/,
    /^(?:You(?:'re| are) (?:absolutely )?(?:right|correct)|Understood[.,!]|Acknowledged[.,!]|I need to stop\b)/i,
]);

const textOf = message => String(message?.mes ?? '').trimStart();

/** Whether a message is a tool-call display, which SillyTavern shows for a model's tool calls. */
const isToolCalls = message => TOOL_CALLS.test(textOf(message)) || Array.isArray(message?.extra?.tool_invocations);

/**
 * The tag a message opens on, upper case: an OOC tag's first word ("[OOC: Class Schedule]" is CLASS), a bracketed
 * tag's words joined by underscores, or a command with its "!". Null for a message that opens on none.
 * @param {object} message
 * @returns {string|null}
 */
export function openingTagOf(message) {
    const text = textOf(message);
    const ooc = OOC_OPENING.exec(text);
    if (ooc) return (/^[A-Za-z_]+/.exec(ooc[1].trim())?.[0] ?? 'OOC').toUpperCase();
    const tag = TAG_OPENING.exec(text);
    if (tag) return tag[1].trim().replace(/\s+/g, '_');
    const command = COMMAND_OPENING.exec(text);
    return command ? `!${command[1]}` : null;
}

const hasMetaReplies = tag => tag.startsWith('!') || META_REPLY_TAGS.some(name => tag === name || tag.startsWith(`${name}_`));

/**
 * Whether an AI reply reads as meta: a bracketed tag, a sheet's heading, a bold label, "state loaded", a summary, an
 * acknowledgement, or a query answered as one.
 * @param {string} text
 * @returns {boolean}
 */
export function readsAsMeta(text) {
    const opening = String(text ?? '').trimStart();
    return META_OPENINGS.some(pattern => pattern.test(opening)) || /QUERY MODE/.test(opening.slice(0, 80));
}

/** Where the bracket a text opens on closes, brackets within it counted; -1 when it does not. */
function closingBracketOf(text) {
    let depth = 0;
    for (let at = 0; at < text.length; at++) {
        if (text[at] === '[') depth++;
        else if (text[at] === ']' && --depth === 0) return at;
    }
    return -1;
}

const SEPARATOR_LINE = /^(?:-{3,}|\*{3,}|\* \* \*|_{3,})[ \t]*(?:\n|$)/;

/**
 * The story an AI message goes on with after an OOC note it opens on: the text past the note, and past a separator
 * line, when it carries a story time stamp (sceneSpanOf) and does not read as meta. Null when the message opens on no
 * OOC note, or what follows it is no story.
 * @param {string} text
 * @returns {string|null}
 */
export function storyAfterOocNote(text) {
    const opening = String(text ?? '').trimStart();
    if (!/^\[\s*OOC\b/i.test(opening)) return null;
    const close = closingBracketOf(opening);
    if (close < 0) return null;
    const rest = opening.slice(close + 1).trim().replace(SEPARATOR_LINE, '').trim();
    return rest && !readsAsMeta(rest) && sceneSpanOf([rest]) ? rest : null;
}

const wordsOf = text => new Set(String(text ?? '').toLowerCase().match(/[a-z']{4,}/g) ?? []);

/**
 * The share of words two texts have in common, of the words either has (4 letters or more).
 * @param {string} a
 * @param {string} b
 * @returns {number} From 0 to 1
 */
export function sharedWordShare(a, b) {
    const wordsA = wordsOf(a);
    const wordsB = wordsOf(b);
    let shared = 0;
    for (const word of wordsA) if (wordsB.has(word)) shared++;
    const either = wordsA.size + wordsB.size - shared;
    return either ? shared / either : 0;
}

/**
 * What pruning does with each message of a chat: which go and why, which keep only the story after an OOC note, and
 * which stay flagged as rewritten.
 * @param {object[]} messages - The chat in story order
 * @returns {{removals: Array<{reason: string, tag?: string}|null>, trims: Map<number, string>, rewrites:
 *   Array<{index: number, replyIndex: number, tag: string, share: number}>}} removals: by message, null for one that
 *   stays; trims: by message, the story it keeps (storyAfterOocNote); rewrites: earlier replies the story reply to an
 *   instruction may rewrite
 */
export function planPruning(messages) {
    const removals = messages.map(message => (isToolCalls(message) ? { reason: 'tool calls' } : null));
    const trims = new Map();
    const rewrites = [];
    const textAt = index => trims.get(index) ?? messages[index].mes;
    for (let k = 0; k < messages.length; k++) {
        if (removals[k] || trims.has(k)) continue;
        const message = messages[k];
        const tag = openingTagOf(message);
        if (!message.is_user) {
            if (!tag || tag.startsWith('!')) continue;
            const story = storyAfterOocNote(message.mes);
            if (story) trims.set(k, story);
            else removals[k] = { reason: 'AI meta', tag };
            continue;
        }
        if (!tag) continue;
        removals[k] = { reason: tag.startsWith('!') ? 'command' : 'OOC message', tag };
        let storyReply = null;
        for (let j = k + 1; j < messages.length && !messages[j].is_user; j++) {
            if (removals[j]) continue;
            const story = hasMetaReplies(tag) ? null : storyAfterOocNote(messages[j].mes);
            if (story) trims.set(j, story);
            else if (hasMetaReplies(tag) || readsAsMeta(messages[j].mes)) {
                removals[j] = { reason: 'meta reply', tag };
                continue;
            }
            storyReply ??= j;
        }
        if (storyReply === null) continue;
        let before = k - 1;
        while (before >= 0 && removals[before]) before--;
        if (before < 0 || messages[before].is_user) continue;
        const share = sharedWordShare(textAt(before), textAt(storyReply));
        if (share >= REWRITE_SHARED_WORDS) rewrites.push({ index: before, replyIndex: storyReply, tag, share });
    }
    return { removals, trims, rewrites };
}

/**
 * Where each part of a chat of `count` messages starts, with at most `size` messages a part, each part but the last
 * ending before a user message where one is in reach, so a message and its reply stay together.
 * @param {object[]} messages
 * @param {number|null} size - Null or 0: one part
 * @returns {number[]} Each part's first message, from 0
 */
export function partStartsOf(messages, size) {
    if (!size || messages.length <= size) return [0];
    const starts = [0];
    let start = 0;
    while (start + size < messages.length) {
        let end = start + size;
        let back = end;
        while (back > start + 1 && !messages[back].is_user) back--;
        if (back > start + 1) end = back;
        starts.push(end);
        start = end;
    }
    return starts;
}

/**
 * A chat pruned: the messages that stay, hidden ones shown again and OOC notes taken out; what was removed, trimmed
 * and flagged, each with the place in the pruned chat it sits at or by (part, and SillyTavern's message number within
 * it, from 0); and the parts.
 * @param {object[]} messages - The chat in story order
 * @param {{partSize?: number|null}} [options]
 * @returns {{parts: object[][], removed: object[], trimmed: object[], rewrites: object[], counts: object}}
 */
export function pruneChat(messages, { partSize = null } = {}) {
    const { removals, trims, rewrites } = planPruning(messages);
    const keptAt = new Map();
    const kept = [];
    let shownAgain = 0;
    messages.forEach((message, index) => {
        if (removals[index]) return;
        keptAt.set(index, kept.length);
        if (message.is_system === true) shownAgain++;
        const isChanged = message.is_system === true || trims.has(index);
        kept.push(isChanged ? { ...message, is_system: false, ...(trims.has(index) ? { mes: trims.get(index) } : {}) } : message);
    });
    const starts = partStartsOf(kept, partSize);
    const placeOf = (keptIndex) => {
        if (keptIndex >= kept.length) return { part: starts.length, id: kept.length - starts.at(-1), isAtEnd: true };
        const part = starts.findLastIndex(start => start <= keptIndex);
        return { part: part + 1, id: keptIndex - starts[part], isAtEnd: false };
    };

    const removed = [];
    let keptBefore = 0;
    messages.forEach((message, index) => {
        if (!removals[index]) {
            keptBefore++;
            return;
        }
        removed.push({ index, message, ...removals[index], before: placeOf(keptBefore) });
    });
    const counts = {
        messages: messages.length,
        kept: kept.length,
        removed: removed.length,
        byReason: removed.reduce((tally, { reason }) => ({ ...tally, [reason]: (tally[reason] ?? 0) + 1 }), {}),
        notesTrimmed: trims.size,
        shownAgain,
        rewritesFlagged: rewrites.length,
    };
    return {
        parts: starts.map((start, part) => kept.slice(start, starts[part + 1] ?? kept.length)),
        removed,
        trimmed: [...trims.keys()].map(index => ({ index, message: messages[index], at: placeOf(keptAt.get(index)) })),
        rewrites: rewrites.map(rewrite => ({
            ...rewrite,
            message: messages[rewrite.index],
            reply: messages[rewrite.replyIndex],
            at: placeOf(keptAt.get(rewrite.index)),
        })),
        counts,
    };
}

const placeWords = (place, partCount) => `${partCount > 1 ? `part ${place.part} ` : ''}#${place.id}`;

/**
 * The review chat: every removed message but the tool calls, every trimmed one as it was, and every flagged one, in
 * story order, each opening on a line that says why it is there and where it sits in the pruned chat, all shown. A copy to read in SillyTavern; the
 * pruned chat is what a backfill reads.
 * @param {ReturnType<typeof pruneChat>} pruned
 * @returns {object[]}
 */
export function reviewMessagesOf(pruned) {
    const partCount = pruned.parts.length;
    const entries = [
        ...pruned.removed.filter(({ reason }) => reason !== 'tool calls').map(({ index, message, reason, tag, before }) => ({
            index,
            message,
            note: `removed: ${reason}${tag ? ` [${tag}]` : ''} · ${before.isAtEnd ? 'it sat at the end' : `it sat before pruned ${placeWords(before, partCount)}`}`,
        })),
        ...pruned.trimmed.map(({ index, message, at }) => ({
            index,
            message,
            note: `trimmed: the OOC note it opened on was taken out, the story after it stays · pruned ${placeWords(at, partCount)}`,
        })),
        ...pruned.rewrites.map(({ index, message, tag, share, at }) => ({
            index,
            message,
            note: `check: the story reply after [${tag}] shares ${Math.round(share * 100)}% of its words with this one, which may be the version it rewrote · pruned ${placeWords(at, partCount)}`,
        })),
    ].sort((a, b) => a.index - b.index);
    return entries.map(({ message, note }) => ({ ...message, is_system: false, mes: `⟦${note}⟧\n\n${message.mes ?? ''}` }));
}
