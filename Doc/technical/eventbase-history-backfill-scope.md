# EventBase history backfill: scope

Status, 2026-12-19: Phases 1–3 implemented; Phase 4 remains optional. The offline tools prepare the files (`npm run merge-archive-chats` and `npm run prune-archive-chats`, in `tools/archive-chats/`). It covers `port/upstream-4.1.13`.

## The short version

A chat's story can be older than its VectFox collection: the chats that came before were never read, and StoryArc can't follow a thread back past them. A history backfill reads old chat files into the chat's **collection in use**, marked as history, so StoryArc links them into the same threads.

Vectorize Content can already read a chat file, but into an archive collection of its own. StoryArc reads the collection in use alone (D18 of the multi-collection plan), so those events never reach a thread. Putting them in the collection in use is the smaller change. Linking across collections would touch every recipe.

The catch is that a lot of EventBase takes an event's message number as its place in the chat it is reading now. A history event's numbers come from another chat, so each of those readers has to know a history event when it meets one. That is Phase 1, and it has to land before anything writes history into a real collection.

| Phase | What | Size |
|---|---|---|
| 1 | Every reader that compares message numbers knows a history event | M |
| 2 | The backfill run: old chat files into the collection in use, each event marked with its chat; and removing a history again | M |
| 3 | StoryArc: link the history, then decide the thread starts again | S |
| 4 (optional) | Polish: per-history counts in the Database Browser, a warning for meta left in a file | S |

## What was measured

All on one real roleplay chat. Its text stays out of this page.

**The old files**, after the offline tools:

- 19 files from an old laptop: 14 session chats, each with its own UUID (branches share their parent's). None is the current chat's UUID.
- They run back to back in story time, from 1999-12-10 to 2000-04-30. Each session starts at the minute the one before ended.
- 8,359 messages once InlineSummary summaries are opened and copies merged. 7,225 once the meta is pruned: session resumes, writebacks, OOC queries, tool-call displays and the like. The user then checked the review files by hand.
- 436 story messages were hidden in SillyTavern. The prune shows them again, because Vectorize Content's chat-file reader leaves hidden messages out (`hasWords` in `content-vectorizer-core.js`).
- Every AI message carries a story time stamp. The user put back the few the model had left off.

**The collection in use:**

- 6,715 events, in story time from 2000-05-10 to September 2000, plus 5 misdated outliers. So the history comes before every event: nothing interleaves.
- Window size 40, read up to message 9,568.
- StoryArc links: 6,383 events linked, 243 decided with no link (thread starts), 89 undecided.
- Event order is already Story date (`eventbase_timeline_source = story_time`), and recency is story time.
- Generation rate limit: 3 calls per 30 seconds. Extraction and StoryArc's link calls share it (`generation-rate-limiter.js`), and link calls leave the last slot free, so they get 2. The saved `eventbase_extract_rate_limit_*` settings (8 a second) are not read on this branch.

**What a run would take here:**

- 191 extraction calls: 177 full windows of 40 messages with an overlap of 1, and each chat's shorter last window. At most 20 events a window, so up to about 3,800 events. About 30 minutes at the current limit.
- StoryArc: one call per event, so up to about 3,800 history events plus the 243 thread starts to decide again. At the last link pass's rate ($2.55 for 6,626 links on GPT-6 Luna), that is about $1.60. At 2 link calls per 30 seconds it is about 17 hours. The last link pass ran at 7 calls per 20 seconds with no trouble, which gives links 6: about 4 hours, and about 10 minutes of extraction.

## Checked in the code

- **`chat_uuid`** is stamped on every event (`runEventBaseIngestion`) but never filters a search. History events would not vanish from retrieval. Forking rewrites it to the branch's UUID (`toBranchChunk`), so it **can't** be the history's mark. History needs fields of its own.
- **New payload fields reach Qdrant as they are.** `insertEvents` spreads the whole event into the point's metadata.
- **Extraction sees only its window's messages.** No stored event goes into the prompt, so a history window can't pick up what happens later in the story.
- **A run reads full windows only** (`chatWindowsOf`). Fine for a live chat, which grows into the next window, but it leaves a file's last messages unread. Phase 2 reads them.
- **The window record is by message content** (fingerprints of message hashes), not by number. A history run that stops can resume, and a file read twice skips the windows it already read, as long as the tip doesn't fast-forward it.
- **Story order already places history right.** `storyNumberingOf` orders events by `DateTime`. History is read after everything else, so an undated history event takes its date from its history neighbours in read order. That holds as long as nothing else is read during the run, so don't play while it runs.

## Phase 1: every reader knows a history event

Implemented with `history_id` and `history_file`, preserving history on Start over. The confirmation counts the history
that stays. Start over requires readable event payloads and stops without deleting when a backend supplies hashes only.
Auto-sync's marker scan and a fork's inherited tip also ignore history positions; a fork still inherits history hashes.
Native re-ranking leaves visible-context filtering to JavaScript so a server-side live-message range cannot hide history.
The ingestion API accepts `historyId` and `historyFile`, stamps provenance on events and replacement windows, skips the
live-tip fallback and never raises the live tip for a history run. Phase 2 now supplies the history-upload UI and
requires Story date before exposing a backfill run.

A history event carries `history_id` (see "Decisions needed"), and its message numbers count within its own old chat. Each of these compares numbers today:

| Reader | File | What goes wrong | Change |
|---|---|---|---|
| The tip probe | `eventbase-store.js`: `_readEventPositions`, `_tipOfPositions` | A history chat longer than the tip raises the tip, so auto-sync, Sync chat and lining up message numbers all read wrong | Leave history events out |
| The tip a run sets | `eventbase-workflow.js`: `_finalizeBatch` → `setVectorizationTip` | The same, from the run itself | A history run sets no tip |
| Window replacement | `eventbase-window-replacement-core.js`: `findReplacedEvents` | Reading a live window again replaces events with the same first and last number that share a message hash, which a short repeated reply ("I nod.") can match across chats. A live read could delete history, and a history read could delete live events | Replace only events of the same source: live with live, one history with itself |
| Read again | `eventbase-read-again-core.js`: `describeStretch` | Counts history events in the stretch's windows, and the run may replace them | Leave history out of the count, as replacement does |
| Compact collection | `eventbase-compaction-core.js` | Keeps each window's newest extraction by window number. A history read today counts as the newest extraction of the live window with the same numbers, and the live events there go as repeats | The same as replacement |
| Start over | `eventbase-store.js`: `emptyEventBaseCollection` | Deletes the history, which the open chat can't read again | Keep history events; the confirm says how many stay (see "Decisions needed") |
| Forking a branch | `eventbase-fork-core.js`: `selectChunksBeforeSplit`, `toBranchChunk` | Copies history events whose own numbers fall below the split, an arbitrary slice | Copy every history event (history comes before any branch point) and keep its history fields |
| Visible messages, by number | `eventbase-retrieval.js`: `removeEventsVisibleInContext` | Without story order, a history event numbered near the chat's end is taken for one the AI can still see | Never leave out a history event this way. With story order it goes by time already |

Replacement, read again and compaction all key a window by `windowSpanOf` (`eventbase-window-replacement-core.js`), its first and last message. Putting `history_id` into that key settles all three in one place: a history window is then never the same window as a live one, or as another history's.

The backfill also refuses to run unless Event order is Story date. Without it, every reader that orders events by number would put the history in the middle of the story. That one check covers index-based recency, StoryArc's earlier-event rule and the order of an injected block.

Every change here is in a pure `-core` file, or has one beside it, so each gets a unit test with history and live events mixed.

## Phase 2: the backfill run

Implemented: choose **A chat file → This chat’s history** in Vectorize Content, then pick or drop several files.
Vectorize and Resume both confirm and resume by message hashes; neither resets the collection's live progress.
The run reads whole uploaded chats (the Start/End controls do not limit history), using the collection's window size.
The confirmation names each chat and its first file, counts messages and unread windows, shows an indicative extraction
input cost where available, and estimates the future StoryArc pass at the current generation rate limit. Output,
reasoning and embedding costs are additional. Chats with no readable story timestamp run last in filename order,
with a warning. Archived placeholders must be restored before importing; summary sources receive each file's metadata.

The Database Browser lists histories beneath each EventBase collection on the current backend, independently of
StoryArc being enabled. **Remove** confirms the history's file, ID and event count, drops incoming links before
deleting, verifies deletion, and forgets that history's window records so it can be imported again. Payloads must be
readable; hashes-only listings fail closed. Window ownership (`eventbaseProgress.historyWindows`) also covers empty
and failed windows and survives collection export/import; other histories and the live tip/auto-sync marker stay.
The listing combines event provenance with window ownership, so a history with no saved events still has a Remove
action. `eventbaseProgress.historyFiles` keeps its first source filename for confirmation and collection export/import.

Short final windows are enabled for both history and own-collection file reads, not live-chat or auto-sync reads.
History runs defer background linking to Phase 3's visible steps below. With StoryArc off, no links run automatically;
after enabling it, use Regenerate links' undecided mode, then Decide thread starts again. Export first and do not play
or auto-sync during a run or removal. There is no cross-tab lock preventing another tab or extension from writing concurrently.

**Where:** Vectorize Content, source **A chat file**, with a new choice of where to read it:

- **Its own collection:** today's behaviour, unchanged.
- **This chat's history:** the collection in use.

With history chosen, several files can be picked at once.

**Reading the files:**

- Files are grouped by chat (`chat_metadata.integrity`; a file without one uses a SHA-1 of its text, as today).
- A chat's files are read in name order as one chat, so `… part 01 of 05`, `… part 02 of 05` and so on join up. Their message numbers count on from part to part.
- Chats are read oldest first, by their first story time stamp.
- Hidden messages are read too. A history file has no prompt to keep small, and the prune shows them again anyway.
- Each chat's last messages are read as a shorter last window. Today a tail shorter than a window waits for more messages (`chatWindowsOf` in `eventbase-window-grid-core.js`), and a file never gets more. At window size 40 that would leave 308 of the 7,225 messages here unread, the end of every session. Today's own-collection file read has the same gap.
  - Without that change, two ways around it: join the files into one, in story order, so only the very last tail is short (up to 39 messages). Or read with a smaller window, which leaves less at each end but costs more calls and cuts the story finer than the rest of the collection. Joining has to be plain joining in order: `merge-archive-chats --one-group` lines copies up and dropped 1,609 messages of these files. A joined file is also one history, so Remove takes it all at once.
- Summaries are opened with the file's own metadata, through the same message sources as the open chat: `storyOrderOf` with the file's `chat_metadata`. InlineSummary's hook already reads the metadata it is handed.

**Each event is marked** with `history_id` (the old chat's UUID) and `history_file` (its first file's name). `chat_uuid` is the old chat's as well. Numbers start at 0 in each old chat. The window size is the collection's.

**Before anything runs, a red confirm shows:**

- the collection in use
- the chats, messages and windows (each window is one call on the EventBase model)
- messages the collection already holds, which are skipped (by message hash, as Catch up counts them)
- the price, where VectFox can read it
- what StoryArc will do afterwards, with its cost and the time at the current rate limit

**The run** is `runEventBaseIngestion` once per old chat, into the collection in use, with `skipTipFallback` and no tip. Stop keeps what is done, and a second run skips the windows already read, by fingerprint.

**Removing a history:** the Database Browser lists each history in a collection (its file, chat and event count) with **Remove**. That deletes the events with that `history_id` and drops links that pointed to them, as reading a stretch again does (`linksMovedToReplacements` with no replacement). It is the undo for a bad backfill, without Start over.

## Phase 3: StoryArc

Implemented: after all selected chats finish extraction, StoryArc (when enabled on Qdrant) links the selected histories'
undecided events, including events saved by an earlier stopped run, then reconsiders all already-decided thread starts.
Both steps use the same progress panel and Stop control. The confirmation includes pending history events in its
estimate. Existing non-empty links stay untouched; unrelated undecided events are left to Regenerate links.
The thread-start list is captured before linking, so a newly decided history start is not decided twice in one run.
Incomplete extraction leaves linking for Resume. Stopped or failed linking keeps saved decisions; choosing the same
files again resumes undecided history and reconsiders the remaining starts. Starts still decided with no link can be
reconsidered again on a retry. The standalone **Decide thread starts again** button shows its count, model and cost
before running, requires Story date, and leaves linked and undecided events untouched.

Links only point back in time. The history gets linked, but the events after it were decided before it existed, so a thread that began in the history would start again at the first event VectFox read. After the run, two steps on the same progress panel, as reading a stretch again has (`linkEventsReadAgain`):

1. **Link the history's events.** They are undecided, and their candidates are the earlier events by story order.
2. **Decide the thread starts again:** the events decided with no link (243 here). A thread that already runs through several events only needs its first event linked back, and the walk reaches the history from there. Events that already have links keep them.

The StoryArc page gets the second step as a button too, **Decide thread starts again**, for histories added before this phase.

## Phase 4 (optional)

- The Database Browser counts history events apart from the chat's own.
- The confirm warns when a file still has messages that open on an OOC tag, or tool-call displays. That needs the prune's tag rules moved from `tools/archive-chats/prune-core.mjs` into `src`.

## Before a real run

1. Export the collection and its StoryArc links in the Database Browser.
2. Raise the generation rate limit for the run, to 7 calls per 20 seconds as for the last link pass (about 4 hours of linking), or expect about 17 hours at 3 per 30.
3. Don't play in the chat while it runs.
4. Check Event order is Story date (it is here).

## Not in scope

- Reading history into its own collection and linking across collections: StoryArc reads one collection (D18).
- Pruning meta inside VectFox. The offline tools do it, and the user checks the result by hand.
- History that overlaps the chat's own story. Exact repeats are skipped by message hash, but a rewritten copy of a stretch would be read twice. Here nothing overlaps.
- The `merged` branch's provenance work (`source_chat_id`, the "story so far" declaration). It isn't on this branch. If it is ported, history events should count as from a known source.

## Decisions needed

1. **Field names.** `history_id` and `history_file` are proposed. "Archive" is already taken twice in VectFox (archive collections, archived-message placeholders), which is why this says "history".
2. **Start over.** Keep the history by default and say so in the confirm (proposed), or delete it with everything else.
3. **Thread starts.** Decide all of them again (proposed, about 10 cents here), or only those within some weeks of the history's end.
4. **Where it lives.** Vectorize Content's file source (proposed), or a page of its own on the StoryArc page.
5. **The 89 undecided events.** Link them in the same pass, as Regenerate links' undecided mode would, or leave them to that button.
