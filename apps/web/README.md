# Browser state and implementation guide

[Visual design](../../DESIGN.md) · [Wire models](../../packages/contracts/README.md) · [Replay](../../docs/realtime.md)

## Single owner for match state

Keep one active socket and one match store per selected match in a tab. UI panels subscribe to the store and never open independent match sockets. Cancel stale HTTP requests, timers and callbacks on match switch, logout where private, or unmount. Use a connection generation ID to ignore frames from an obsolete connection.

| State | Key | Invariant |
| --- | --- | --- |
| Match header | match ID, cycle, innings, throughSeq | Same committed prefix as cursor |
| Delivery feed | match ID and seq | Ordered ascending internally. Render newest first. A patch never creates a duplicate. |
| Prediction slot | match, cycle, innings, over | Server-provided. A pick is bound to this tuple until confirmed or discarded. |
| Personal history | user and prediction ID | Private, cleared at logout. 0 points differs from pending and void. |
| Board | match, cycle, throughSeq | Replace only when current and at least as recent. |
| Chat | match and message ID | Chronological. Approved responses and echoes merge. |
| Summaries | match, cycle, innings | Late updates cannot change the current score. |
| Session | current tab | Expiring bearer and public self profile only. No service worker caching. |
| Questions | current view and request ID | Tie answers to original question. No guessed answer on transport errors. |

## Entry and reconnect

1. On a first visit without a saved score, fetch H04 and initialize from one snapshot containing head H, recent rows and score through H. Then join W01 with since H. The server fills any gap between HTTP and socket registration. Use H05 with an older cursor to retrieve more history on demand and merge rows by seq without regressing the score.
2. On reconnect or returning with a valid cached score, **keep the saved cursor**. Fetch metadata as needed but do not overwrite the cursor with the latest head. Reconnect using the last applied seq including when the cycle has changed. Save score and cursor atomically in IndexedDB.
3. For a ball equal to last + 1, append, replace public score and slot with that event's values, update last and schedule a transactional cache write. Ignore earlier duplicates. On a higher jump, freeze the score and reconnect from last so W01 supplies the missing historical scoreboards. H05 can independently reconcile the delivery list. Its plain Ball rows cannot advance a cached score without a corresponding verified snapshot.
4. An event from a new cycle resets the active board, slot selection and current-innings display. Preserve historical rows with clear cycle separators. Distinguish a normal innings change from an entirely new match cycle. Reconcile private history and summaries.
5. Apply commentary by seq even when the score has advanced. Keep a bounded pending patch map. On synced, reconcile recent stored rows including visible older rows with missing lines, chat, board, summaries and private picks. Merge late HTTP responses using IDs, visible cycle and a request-generation check. Never replace fresher WS data with a stale response.
6. Show Live only when synced.throughSeq agrees with the contiguous cursor. Retry transient failures at 500 ms, 1 s, 2 s and a 5 s cap with jitter. Reset after a successful sync. Offline suspends retries until connectivity returns. On 1008 reload metadata once and expose a real invalid-match error if unresolved.

## Action handling

- H02/H03 can return the signed-in profile for display. Keep session state in memory with a same-tab sessionStorage copy. Clear it and sensitive cached views on logout, expiry or 401. Anonymous reading and Ask must survive that transition. Do not put a bearer in URLs.
- H06 captures the displayed slot plus bucket and sends its cycle as an optional guard header. After a lost response query X02 before offering another attempt. On a 409 refresh both slot and history, and distinguish previously accepted from newly locked.
- H08 never adds a local draft to the approved list. On 429 use Retry-After against a monotonic countdown deadline and announce once. On 422 show a safe reason. On ambiguous network failure check recent messages and require a deliberate retry.
- H09 renders only returned plain text. Prevent competing readbacks on a new question. Preserve the draft on failure. H10 success may arrive before the matching WS event. Use the same delivery merge or wait for WS, never increment the score locally.

## Progressive enhancements

**Offline.** Version the manifest, icons and minimal static shell cache. Use IndexedDB for the public scoreboard, recent deliveries, matching cursor, format version and saved time. Exclude authentication, private history, chat drafts, API mutations and push credentials. On a cold offline open with no saved state display an honest empty screen. On a warm reopen show the saved score with its age. Clear incompatible records safely on schema changes. Never enqueue offline predictions or chat.

**Push.** Check capability and secure context. Provide an opt-in control, denial state and unsubscribe. Register the service worker, obtain the browser subscription and send it via X04. X05 removes the account binding. On logout clear any account-specific subscription as appropriate. Deduplicate wicket notifications by match/seq and open a fixed same-origin match URL. Never create a push event from replayed WS frames.

**Voice.** Feature-detect recognition and optional synthesis. Start only on explicit action. Provide listening, cancel, denied, unsupported and no-speech states. Put the final transcript in the editable question box and require Send. Use H09 unchanged. Read back the exact answer only on request, with a stop control. Explain any browser speech processing before activation. Text remains available throughout.

## Verification reminders

Test F8 with a real network interruption and a fresh browser context for first-load states. Include reconnect during subscription, a duplicate approval echo, a comment patch preceding the row, two account sessions, a 401 during prediction, a 429 countdown and a modal losing its original prediction slot. Verify memory stays bounded in a long-running tab by windowing rendered rows, retaining the cursor and refetching older history on demand.
