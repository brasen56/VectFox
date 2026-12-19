/**
 * ============================================================================
 * LINE UP MESSAGE NUMBERS
 * ============================================================================
 * The AutoSync page's repair for a chat shorter than what EventBase read (numbering-gap-core.js says why): it keeps a
 * numbering gap on the last message EventBase read, saved in the chat file, so the next message counts on from the
 * tip. It changes no stored event, no window record and no tip, only the chat file and the auto-sync start point,
 * which moves with the messages it named. Removing the gaps puts the numbers back as they were.
 * ============================================================================
 */

import { getCurrentChatId, saveOpenChat } from '../../sillytavern/chat.js';
import { log } from '../../sillytavern/log.js';
import { storyMessages } from '../../shared/chat-messages.js';
import { NUMBERING_GAP_KEY, numberingGapOf } from '../../shared/chat-messages-core.js';
import { isVectorizeRunGoingOn } from './content-vectorizer.js';
import { isAutoSyncGoingOn, setAutoSyncStartPoint } from './eventbase-chat-sync.js';
import { isMessageKnown, sourceMessageHashes } from './eventbase-message-hash.js';
import { liveMessageReadCheckOf, loadEventWindows } from './eventbase-store.js';
import { getChatAutoSyncStatus } from './eventbase-workflow.js';
import { numberingGapsIn, planNumberingGap, planNumberingGapRemoval } from './numbering-gap-core.js';

/**
 * Whether EventBase read a message of the open chat into a collection: any of its hashes on the window record or in the
 * events loaded, those read from histories left out, whose messages are numbered in their own chats.
 * @param {string} registryKey
 * @returns {(message: object) => boolean}
 */
function readCheckOf(registryKey) {
    const isHashRead = liveMessageReadCheckOf(registryKey);
    return message => isMessageKnown(sourceMessageHashes(message), isHashRead);
}

/**
 * What lining up would do in the open chat, for the AutoSync page, from the status it drew (getChatAutoSyncStatus),
 * which loaded the collection's events.
 * @param {object} status - The AutoSync page's status
 * @returns {{plan: object, gaps: Array<{index: number, count: number}>, tip: number|null}|null} plan
 *   (planNumberingGap) and the gaps kept already; null with no collection in use
 */
export function numberingGapStateOf(status) {
    if (!status?.registryKey) return null;
    const messages = storyMessages();
    return {
        plan: planNumberingGap({
            messages, isRead: readCheckOf(status.registryKey), tip: status.vectorizationTip, marker: status.markerValue ?? null,
        }),
        gaps: numberingGapsIn(messages).map(({ index, count }) => ({ index, count })),
        tip: status.vectorizationTip ?? null,
    };
}

/**
 * The open chat's status, once nothing reads the chat and its collection's events are loaded: a change to its message
 * numbers while a run reads it would leave the run's windows numbered the old way.
 * @param {object} settings
 * @returns {Promise<object>} The status (getChatAutoSyncStatus)
 * @throws {Error} When a run reads the chat, the chat has no collection in use, its events can't be read, or the chat
 *   changed while they were
 */
async function statusToChange(settings) {
    const isReading = () => isAutoSyncGoingOn() || isVectorizeRunGoingOn();
    if (isReading()) throw new Error('EventBase is reading this chat. Try again once it is done.');
    const chatId = getCurrentChatId();
    const status = await getChatAutoSyncStatus(settings);
    if (!status.registryKey) throw new Error('This chat has no EventBase collection in use.');
    const loaded = await loadEventWindows(status.registryKey, settings);
    if (!loaded.isRead) throw new Error(`The collection's events could not be read, so what EventBase read is unknown: ${loaded.problem}`);
    if (getCurrentChatId() !== chatId) throw new Error('The open chat changed. Try again.');
    if (isReading()) throw new Error('EventBase started reading this chat. Try again once it is done.');
    return status;
}

/**
 * Moves the auto-sync start point, when a change of message numbers moves the message it names.
 * @param {string} registryKey
 * @param {{from: number, to: number}|null} move
 * @param {object} settings
 * @returns {{from: number, to: number, problem?: string}|null}
 */
function moveStartPoint(registryKey, move, settings) {
    if (!move) return null;
    try {
        setAutoSyncStartPoint(registryKey, move.to, settings);
        return move;
    } catch (error) {
        log.warn(`[EventBase] The auto-sync start point stayed at ${move.from}, where ${move.to} names the same message now:`, error);
        return { ...move, problem: String(error?.message ?? error) };
    }
}

/**
 * Line up message numbers: keeps a numbering gap right after the last message EventBase read, so the next message is
 * numbered at the tip, and saves the chat. Nothing changes when there is nothing to line up.
 * @param {object} settings
 * @returns {Promise<{reason: string}|{count: number, gapCount: number, anchorIndex: number,
 *   startPoint: {from: number, to: number, problem?: string}|null}>}
 * @throws {Error} As statusToChange, and when the chat does not keep the gap
 */
export async function lineUpMessageNumbers(settings) {
    const status = await statusToChange(settings);
    const messages = storyMessages();
    const plan = planNumberingGap({
        messages, isRead: readCheckOf(status.registryKey), tip: status.vectorizationTip, marker: status.markerValue ?? null,
    });
    if ('reason' in plan) return plan;

    const { anchor } = plan;
    const heldGap = numberingGapOf(anchor);
    const hashes = heldGap ? [...heldGap.hashes] : sourceMessageHashes(anchor);
    if (!anchor.extra || typeof anchor.extra !== 'object') anchor.extra = {};
    anchor.extra[NUMBERING_GAP_KEY] = { count: plan.gapCount, hashes };
    // A message source may answer with copies of its messages, and a gap on a copy is kept nowhere.
    if (storyMessages().length !== messages.length + plan.count) {
        if (heldGap) anchor.extra[NUMBERING_GAP_KEY] = heldGap;
        else delete anchor.extra[NUMBERING_GAP_KEY];
        throw new Error(`Message ${plan.anchorIndex}, the last one EventBase read, comes from a summarizer that does not keep changes to it.`);
    }
    await saveOpenChat();
    const startPoint = moveStartPoint(status.registryKey, plan.marker, settings);
    log.lifecycle(`[EventBase] Lined up message numbers: ${plan.count} place(s) after message ${plan.anchorIndex} (gap ${plan.gapCount}), so the next message is ${status.vectorizationTip}; start point ${startPoint ? `${startPoint.from} → ${startPoint.to}` : 'kept'}`);
    return { count: plan.count, gapCount: plan.gapCount, anchorIndex: plan.anchorIndex, startPoint };
}

/**
 * Takes out every numbering gap of the open chat and saves it: the message numbers are as they were before lining up.
 * @param {object} settings
 * @returns {Promise<{count: number, gapCount: number, startPoint: {from: number, to: number, problem?: string}|null}>}
 *   count: the places freed; gapCount: the gaps taken out
 * @throws {Error} As statusToChange
 */
export async function removeNumberingGaps(settings) {
    const status = await statusToChange(settings);
    const removal = planNumberingGapRemoval(storyMessages(), status.markerValue ?? null);
    if (!removal.gaps.length) return { count: 0, gapCount: 0, startPoint: null };
    for (const { message } of removal.gaps) delete message.extra[NUMBERING_GAP_KEY];
    await saveOpenChat();
    const startPoint = moveStartPoint(status.registryKey, removal.marker, settings);
    log.lifecycle(`[EventBase] Removed ${removal.gaps.length} numbering gap(s), ${removal.count} place(s); start point ${startPoint ? `${startPoint.from} → ${startPoint.to}` : 'kept'}`);
    return { count: removal.count, gapCount: removal.gaps.length, startPoint };
}
