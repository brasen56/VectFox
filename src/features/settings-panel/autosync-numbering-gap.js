/**
 * The AutoSync page's Message numbers block: Line up numbers, for a chat shorter than what EventBase read, and Remove
 * padding, for one lined up already (numbering-gap.js does both).
 */
import { getCurrentChatId } from '../../sillytavern/chat.js';
import { confirmPopup } from '../../sillytavern/popup.js';
import { lineUpMessageNumbers, numberingGapStateOf, removeNumberingGaps } from '../eventbase/index.js';

const BLOCK = '#VectFox_autosync_numbering';

/** "message 3", "messages 3 and 9", for the gaps kept. */
function messagesNamed(gaps) {
    const indexes = gaps.map(gap => gap.index);
    return indexes.length === 1 ? `message ${indexes[0]}` : `messages ${indexes.slice(0, -1).join(', ')} and ${indexes.at(-1)}`;
}

/** What the block says, from what lining up would do and the gaps kept already. */
function blockText({ plan, gaps, tip }) {
    const lines = [];
    if (gaps.length) {
        const places = gaps.reduce((sum, gap) => sum + gap.count, 0);
        lines.push(`${places} placeholder(s) after ${messagesNamed(gaps)} keep this chat's numbers lined up with its events.`);
    }
    if (!('reason' in plan)) {
        lines.push(`New messages are numbered from ${plan.lastReadIndex + 1}, but EventBase's events reach ${tip - 1}, so new events would read as older ones. Line up adds ${plan.count} placeholder(s) after message ${plan.anchorIndex}, the last one EventBase read.`);
    }
    return lines.join(' ');
}

/**
 * Draws the block from the AutoSync page's status: shown while there is something to line up or a gap to remove.
 * @param {object} status - getChatAutoSyncStatus's status
 * @param {boolean} isVectFoxOn - Off, the page read no events, so nothing says what EventBase read
 */
export function refreshNumberingGap(status, isVectFoxOn) {
    const $block = $(BLOCK);
    const state = isVectFoxOn ? numberingGapStateOf(status) : null;
    const canLineUp = Boolean(state) && !('reason' in state.plan);
    const hasGaps = Boolean(state?.gaps.length);
    $block.toggle(canLineUp || hasGaps);
    $block.data('chatId', canLineUp || hasGaps ? getCurrentChatId() : null);
    $block.data('state', state);
    if (!canLineUp && !hasGaps) return;
    $('#VectFox_autosync_numbering_text').text(blockText(state));
    $block.find('[data-numbering-line-up]').toggle(canLineUp);
    $block.find('[data-numbering-remove]').toggle(hasGaps);
}

/** The start point's line in a dialog, when lining up or removing moves it. */
function startPointLine(move) {
    return move ? [{ icon: 'fa-location-crosshairs', text: `The auto-sync start point moves from ${move.from} to ${move.to}, so it names the same message.` }] : [];
}

/** Asks before lining up, with what it adds and moves. */
function askLineUp({ plan, tip }) {
    return confirmPopup([
        { icon: 'fa-list-ol', text: `Adds ${plan.count} placeholder(s) after message ${plan.anchorIndex}, the last message EventBase read, so the next message is numbered ${tip}.` },
        ...startPointLine(plan.marker),
        { icon: 'fa-floppy-disk', text: 'Saved in the chat file. No stored event changes, and Remove padding takes the placeholders out again.' },
    ], { okButton: 'Line up' });
}

/** Asks before removing, with what moves back. */
function askRemove({ gaps }) {
    const places = gaps.reduce((sum, gap) => sum + gap.count, 0);
    return confirmPopup([
        { icon: 'fa-list-ol', text: `Takes out the ${places} placeholder(s) after ${messagesNamed(gaps)}, so the chat's numbers are as they were.` },
        { icon: 'fa-triangle-exclamation', text: 'Events read since lining up keep their numbers, so they would sit past the chat\'s end again.' },
    ], { okButton: 'Remove padding', isDestructive: true });
}

/** The toast for a start point lining up or removing could not move. */
function warnStartPointKept(startPoint) {
    if (startPoint?.problem) toastr.warning(`The auto-sync start point stayed at ${startPoint.from}. Set it to ${startPoint.to} to keep it on the same message: ${startPoint.problem}`, 'Message numbers');
}

/**
 * Binds the block's buttons once, when the settings panel mounts.
 * @param {object} settings
 * @param {(settings: object) => Promise<void>} redrawAutoSync - Draws the AutoSync page's status again
 */
export function bindNumberingGap(settings, redrawAutoSync) {
    $(BLOCK).on('click', '[data-numbering-line-up], [data-numbering-remove]', async function () {
        const $block = $(BLOCK);
        const isLineUp = this.hasAttribute('data-numbering-line-up');
        try {
            if ($block.data('chatId') !== getCurrentChatId()) throw new Error('The open chat changed. Try again once its status refreshes.');
            const state = $block.data('state');
            if (!(await (isLineUp ? askLineUp(state) : askRemove(state)))) return;
            if (isLineUp) {
                const result = await lineUpMessageNumbers(settings);
                if ('reason' in result) toastr.info('Nothing to line up: the numbers changed since the page was drawn.', 'Message numbers');
                else toastr.success(`${result.count} placeholder(s) added after message ${result.anchorIndex}. New messages count on from the end of EventBase's events.`, 'Message numbers');
                warnStartPointKept(result.startPoint);
            } else {
                const result = await removeNumberingGaps(settings);
                toastr.success(`${result.count} placeholder(s) taken out.`, 'Message numbers');
                warnStartPointKept(result.startPoint);
            }
        } catch (error) {
            toastr.warning(error.message, 'Message numbers');
        }
        await redrawAutoSync(settings);
    });
}
