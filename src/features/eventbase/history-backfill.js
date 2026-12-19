import { buildRegistryKey } from '../../shared/collection-ids.js';
import { isArchivedMessage } from '../../shared/chat-messages-core.js';
import { getTokenCountAsync } from '../../sillytavern/tokenizers.js';
import { log } from '../../sillytavern/log.js';
import { readOpenRouterModelPrice } from '../llm-provider/index.js';
import { cleanText } from '../text-cleaning/index.js';
import { deleteVectorItems } from '../vector-backend/index.js';
import { announceEventsRemoved } from './eventbase-announcements.js';
import { buildExtractionPrompt } from './eventbase-schema.js';
import { sourceMessageHashes } from './eventbase-message-hash.js';
import { clearWindowCache, countUnreadMessages, isWindowAlreadyExtracted, loadEventWindows, readEventBaseProgress, readStoredEvents, writeEventBaseProgress } from './eventbase-store.js';
import { chatWindowsOf, windowStepOf } from './eventbase-window-grid-core.js';
import { writeStoredFields } from './eventbase-write-turns.js';
import { historiesOf, historyRemovalPlan, withoutHistoryWindows } from './history-backfill-core.js';
import { isOrderedByStoryTime } from './story-time-core.js';
import { readStoryLanguage } from './story-language.js';
import { estimateStoryLinkPass, isThreadStart } from './story-arc-links-core.js';
import { readLinkModelPrice } from './story-arc-links.js';

/** Fail closed: a hashes-only backend cannot safely distinguish live events from history. */
async function readableEvents(collectionId, settings) {
    const events = await readStoredEvents(collectionId, settings);
    if (events.some(event => !Number.isFinite(event._hash) || !(event.eventbase === true || Array.isArray(event.source_message_hashes)))) {
        throw new Error('Readable event payloads are required to manage history.');
    }
    return events;
}

export async function readCollectionHistories(collectionId, settings) {
    const events = await readableEvents(collectionId, settings);
    return historiesOf(events, readEventBaseProgress(buildRegistryKey(collectionId, settings)));
}

/** Drop incoming links before deleting; never preserve removed windows as ordinary event deletion does. */
export async function removeCollectionHistory(collectionId, historyId, settings) {
    const registryKey = buildRegistryKey(collectionId, settings);
    const events = await readableEvents(collectionId, settings);
    const { removed, linkMoves } = historyRemovalPlan(events, historyId);
    const progress = readEventBaseProgress(registryKey);
    for (const { event, links } of linkMoves) await writeStoredFields(collectionId, event._hash, { story_links: links }, settings);
    if (removed.length) await deleteVectorItems(collectionId, removed.map(event => event._hash), settings);
    const remaining = await readableEvents(collectionId, settings);
    if (remaining.some(event => event.history_id === historyId)) throw new Error('The database still holds events of this history. Remove again to retry.');
    const keptProgress = withoutHistoryWindows(progress, historyId, events);
    clearWindowCache(registryKey);
    writeEventBaseProgress(registryKey, { ...keptProgress, isTrimmed: progress.isTrimmed });
    await loadEventWindows(registryKey, settings);
    if (removed.length) announceEventsRemoved(collectionId, removed.map(event => event.event_id));
    return removed.length;
}

/** The exact unread windows plus indicative model costs; no extraction happens before confirmation. */
export async function describeHistoryBackfill({ chats, collection, settings, windowSize }) {
    if (!isOrderedByStoryTime(settings)) throw new Error('Choose Event order → Story date before reading this chat’s history.');
    const loaded = await loadEventWindows(collection.registryKey, settings);
    if (!loaded.isRead) throw new Error('Could not read the collection’s windows; history was not started.');
    const stored = await readableEvents(collection.collectionId, settings);
    const step = windowStepOf(windowSize, settings.eventbase_window_overlap);
    let messageCount = 0;
    let alreadyRead = 0;
    let windowCount = 0;
    let inputTokens = 0;
    let tokensKnown = true;
    for (const chat of chats) {
        messageCount += chat.messages.length;
        alreadyRead += chat.messages.length - countUnreadMessages(chat.messages.map(sourceMessageHashes), collection.registryKey);
        const windows = chatWindowsOf({ messageCount: chat.messages.length, windowSize, step, includePartialTail: true })
            .filter(({ start, end }) => !isWindowAlreadyExtracted(chat.messages.slice(start, end + 1).map(sourceMessageHashes), collection.registryKey));
        if (chat.messages.some(isArchivedMessage)) throw new Error(`${chat.historyFile} holds archived placeholders. Restore their messages before importing history.`);
        windowCount += windows.length;
        try {
            const language = readStoryLanguage(chat.messages, settings);
            const prompt = buildExtractionPrompt('', settings.eventbase_max_events_per_window || 3, settings.eventbase_custom_prompt || '', language.promptMode);
            const promptTokens = await getTokenCountAsync(prompt);
            for (const { start, end } of windows) {
                const text = chat.messages.slice(start, end + 1).map(message => `${message.name || ''}: ${cleanText(message.mes || '')}`).join('\n\n');
                inputTokens += promptTokens + await getTokenCountAsync(text);
            }
        } catch (error) {
            tokensKnown = false;
            log.warn('[EventBase] Could not estimate history input tokens:', error);
        }
    }
    const [price, linkPrice] = await Promise.all([
        (settings.chat_provider || 'openrouter') === 'openrouter' ? readOpenRouterModelPrice(settings.chat_model) : null,
        readLinkModelPrice(settings),
    ]);
    const maxEvents = windowCount * (settings.eventbase_max_events_per_window || 3);
    const threadStarts = stored.filter(isThreadStart).length;
    const historyIds = new Set(chats.map(chat => chat.historyId));
    const pendingHistory = stored.filter(event => historyIds.has(event.history_id) && !Array.isArray(event.story_links)).length;
    const links = estimateStoryLinkPass(maxEvents + pendingHistory + threadStarts, linkPrice, 3);
    const calls = Number(settings.generation_rate_limit_calls) || 0;
    const interval = Number(settings.generation_rate_limit_interval) || 60;
    const linkMinutes = calls > 1 ? Math.max(links.minutes, Math.ceil(links.eventCount / (calls - 1) * interval / 60)) : calls === 1 ? null : links.minutes;
    const money = value => value == null ? 'Unavailable for this model' : `about $${value.toFixed(2)}`;
    return [
        { text: 'Read these files as history into:', name: collection.name },
        { text: 'Collection ID', name: collection.collectionId },
        { text: 'Chats / messages / unread windows (one extraction call each)', name: `${chats.length} / ${messageCount} / ${windowCount}` },
        ...chats.map(chat => ({ text: `${chat.historyFile} (${chat.filenames.length} file(s), ${chat.messages.length} messages)`, name: chat.historyId })),
        ...(chats.some(chat => !Number.isFinite(chat.firstTime)) ? [{ text: 'Some chats have no readable story timestamp. They are read last, in filename order; check their order before continuing.' }] : []),
        { text: `Reads whole chats at the collection’s window size (${windowSize}); Start from and End at do not limit history.` },
        { text: 'Messages already held (skipped when the whole window is read)', name: String(alreadyRead) },
        { text: 'Estimated extraction input cost; output, reasoning and embeddings are extra', name: money(price && tokensKnown ? inputTokens * price.input : null) },
        { text: settings.story_arc_mode_enabled && settings.vector_backend === 'qdrant'
            ? 'After extraction, StoryArc links undecided events of these histories, then decides existing thread starts again, on this progress panel. Existing non-empty links stay. Other undecided events wait for Regenerate links.'
            : 'StoryArc is off or unavailable on this backend. No links run automatically; after enabling StoryArc, use Regenerate links, then Decide thread starts again.' },
        { text: `StoryArc pass estimate, up to ${maxEvents} new events plus ${pendingHistory} pending history events and ${threadStarts} thread starts:`, name: `${money(links.costUsd)}; ${linkMinutes == null ? 'background links cannot run at a one-call rate limit' : `about ${linkMinutes} minutes at the current rate limit`}` },
        { text: 'Export the collection and its links first. Do not play, auto-sync, change chats or change settings during the run. Stop keeps saved events; choosing the files again resumes by message hashes.' },
        { text: 'Remove a history in the Database Browser to undo it. Start over keeps history.' },
    ];
}