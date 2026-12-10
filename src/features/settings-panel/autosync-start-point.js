/** Manual auto-sync positioning for the collection in use, including chats shortened by InlineSummary Flatten. */
import { getCurrentChatId } from '../../sillytavern/chat.js';
import { storyMessages } from '../../shared/chat-messages.js';
import { setAutoSyncStartPoint } from '../eventbase/index.js';

/** Draw the current marker separately from the collection's historical vectorization tip. */
export function refreshAutoSyncStartPoint(status) {
    const $controls = $('#VectFox_autosync_start_controls');
    const canSet = Boolean(status.registryKey) && typeof status.chatMessageCount === 'number';
    $controls.toggle(canSet);
    $controls.data('registryKey', canSet ? status.registryKey : null);
    $controls.data('chatId', canSet ? getCurrentChatId() : null);
    if (!canSet) return;
    const marker = status.markerValue;
    $('#VectFox_autosync_start_point').attr('max', status.chatMessageCount)
        .val(typeof marker === 'number' && marker <= status.chatMessageCount ? marker : status.chatMessageCount);
    $('#VectFox_autosync_start_hint').text(typeof marker === 'number'
        ? `Saved start point: ${marker} · Chat: ${status.chatMessageCount} messages`
        : `No start point saved · Chat: ${status.chatMessageCount} messages`);
}

/** Bind once when the settings panel mounts. Setting a point saves only; the next auto-sync does the reading. */
export function bindAutoSyncStartPoint(settings, redrawAutoSync) {
    $('#VectFox_autosync_start_controls').on('click', '[data-autosync-set-start], [data-autosync-use-end]', async function () {
        const $controls = $('#VectFox_autosync_start_controls');
        try {
            if ($controls.data('chatId') !== getCurrentChatId()) {
                throw new Error('The open chat changed. Set the start point again after its status refreshes.');
            }
            const start = this.hasAttribute('data-autosync-use-end') ? storyMessages().length : $('#VectFox_autosync_start_point').val();
            const marker = setAutoSyncStartPoint($controls.data('registryKey'), start, settings);
            toastr.success(`Auto-sync will check from message index ${marker}. Existing events are kept.`, 'Start point saved');
            await redrawAutoSync(settings);
        } catch (error) {
            toastr.warning(error.message, 'Auto-sync start point');
        }
    });
}
