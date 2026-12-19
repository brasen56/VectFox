import { sceneSpanOf } from './story-time-core.js';
import { linksMovedToReplacements } from './eventbase-window-replacement-core.js';

/** Join parts without deduplicating or renumbering them, then read chats oldest first. */
export function groupHistoryFiles(files) {
    const chats = new Map();
    for (const file of [...files].sort((a, b) => a.filename.localeCompare(b.filename, 'en'))) {
        let chat = chats.get(file.archiveUUID);
        if (!chat) {
            chat = { historyId: file.archiveUUID, historyFile: file.filename, filenames: [], messages: [] };
            chats.set(file.archiveUUID, chat);
        }
        chat.filenames.push(file.filename);
        chat.messages.push(...file.messages);
    }
    const firstTime = chat => {
        for (const message of chat.messages) {
            const span = sceneSpanOf([message.mes, message.reasoning || message.extra?.reasoning]);
            if (span) return span.from;
        }
        return Infinity;
    };
    return [...chats.values()].map(chat => ({ ...chat, firstTime: firstTime(chat) }))
        .sort((a, b) => a.firstTime - b.firstTime || a.historyFile.localeCompare(b.historyFile, 'en'));
}

/** History rows include owned empty/failed windows and use provenance, not a fork's chat_uuid. */
export function historiesOf(events, progress = {}) {
    const histories = new Map();
    for (const event of events) {
        if (!event.history_id) continue;
        let row = histories.get(event.history_id);
        if (!row) {
            row = { historyId: event.history_id, historyFile: event.history_file || '', eventCount: 0 };
            histories.set(event.history_id, row);
        }
        row.eventCount++;
    }
    for (const historyId of Object.keys(progress.historyWindows ?? {})) {
        if (!histories.has(historyId)) histories.set(historyId, { historyId, historyFile: '', eventCount: 0 });
    }
    for (const row of histories.values()) row.historyFile ||= progress.historyFiles?.[row.historyId] || '';
    return [...histories.values()];
}

export function historyRemovalPlan(events, historyId) {
    if (!historyId) throw new Error('A history ID is required.');
    const removed = events.filter(event => event.history_id === historyId);
    return { removed, linkMoves: linksMovedToReplacements(events, new Map(removed.map(event => [event.event_id, null]))) };
}

/** Remove only this history's read records; shared hashes remain read through surviving events/windows. */
export function withoutHistoryWindows(progress, historyId, events) {
    const histories = { ...progress.historyWindows };
    const removed = new Set(Object.hasOwn(histories, historyId) ? histories[historyId] : []);
    for (const event of events) {
        if (event.history_id === historyId && event.source_message_hashes?.length) {
            removed.add(event.source_message_hashes.map(String).sort().join(','));
        }
    }
    delete histories[historyId];
    const files = { ...progress.historyFiles };
    delete files[historyId];
    // A shared fingerprint can still belong to another imported chat.
    for (const windows of Object.values(histories)) for (const window of windows) removed.delete(window);
    return {
        historyWindows: Object.keys(histories).length ? histories : undefined,
        historyFiles: Object.keys(files).length ? files : undefined,
        extractedWindows: (progress.extractedWindows ?? []).filter(window => !removed.has(window)),
        unfinishedWindows: (progress.unfinishedWindows ?? []).filter(window => !removed.has(window)),
    };
}