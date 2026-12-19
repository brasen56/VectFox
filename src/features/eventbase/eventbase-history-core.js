/** History message numbers belong to their old chat, never to the open chat. */
export function isHistoryEvent(event) {
    return Boolean(event?.history_id);
}

/** The live-chat positions a collection proves, excluding every history's own numbering. */
export function liveEventPositions(events) {
    return events.filter(event => !isHistoryEvent(event) && typeof event.source_window_end === 'number')
        .map(event => ({ end: event.source_window_end, createdAt: event.created_at }));
}