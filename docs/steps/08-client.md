# Step 08 · Mobile product, accessibility and enhancements

[Previous](07-ai.md) · [Board](../tasks.md) · [Next](09-release.md)

**Entry** · verified core routes, events and model policy. Read [visual design](../../DESIGN.md), [browser state](../../apps/web/README.md), [wire catalogue](../../packages/contracts/README.md), [push worker](../../apps/worker/README.md) and [F8](../../tests/fixtures/README.md).

The shell owner integrates feature exports in one place. Feature writers own their view and browser tests. Reserve shared route, service worker and deployment files before changes. Use the real demo for integration and a controlled local match for repeatable screenshots.

## 08A · Client and store

Implement typed requests, user session helpers and a single socket lifecycle per active match. Separate a fresh visit from a return with saved state. Reconcile commentary, board, chat, summaries and private picks. Keep the committed score and cursor together.

**Check** F5 and F8 in the client reducer and browser. Duplicate, reordered and stale-generation events cannot double-count or skip balls. Verify a switch of match ID removes timers, subscriptions and previous data.

## 08B · Responsive shell

Build the token layers, width rules, landmarks, tab behaviour, accessible drawer, keyboard focus management and error boundary. Include explicit loading, retry, empty and stale states. Integrate feature panels without reinitializing the socket when tabs change.

**Check** inspect 375 × 812 and 1440 × 900 first. Navigate without a mouse. Confirm stable score placement, named tabs, visible focus, no horizontal scroll, and no reliance on colour alone.

## 08C · Score, scorecard and feed

Implement the sticky score, last six outcomes, chase information, scorecard disclosure and reverse-chronological feed. Distinguish 4, 6, wicket and extras. Merge AI lines in place and insert scoped summaries. Keep a reader's place on new activity.

**Check** F1 prefixes and a chase. A delayed commentary patch updates only its own row. The first wide displays runs without a legal ball. A wicket is announced once. A new cycle is visibly separated.

## 08D · Account and admin

Connect the drawer to H02 and H03. Restore same-tab session, clear sensitive state on logout or expiry, and display the admin control only for the current admin. Wire one deliberate H10 action.

**Check** server 401 and 403, wrong password, duplicate signup, login while an over closes and keyboard dismissal. A manual ball with both HTTP success and WS event increments the score just once.

## 08E · Predictions and board

Bind the selected bucket to a specific offered slot. Implement explicit confirmation, pending state, X02 history, live ranking and distinct 409 states. Show points with a separate void label.

**Check** a previously selected slot closing mid-login cannot silently submit to another over. Confirm F4 order, settlement, reconnect and cycle reset. Guests can view the board.

## 08F · Chat

Show X01 and realtime approved messages with stable IDs, an accessible composer, character count and manual jump to latest. Respect 429 cooldown, explain a 422 and retain an editable draft after errors.

**Check** HTTP and WS echo merge once. No rejected content appears. A person reading older messages is not forced to the bottom. Keyboard and screen-reader users can identify remaining wait and retry.

## 08G · Ask

Implement the three suggestion chips, typed question input, in-flight response, answer history, refusal and retryable network state. Keep each response attached to the question actually sent.

**Check** ask the F1 leader and unsupported weather questions. Compare rendered output to H09. Verify focus, long answer wrapping and empty-state guidance.

## 08H · Offline scorecard

Plan the actual manifest, icons, versioned service worker and public snapshot storage. Keep private data out of caches. Test closed-tab offline reopen and recovery with the exact cursor.

**Check** F8 with storage inspection. A first visit without a saved score has an empty offline state. Offline actions cannot be queued and applied to a later over.

## 08I · Push

Reserve the server push routes, optional database migration, worker job, service worker and opt-in UI. Handle VAPID configuration, denial, subscription renewal, logout, deep link and unsubscribe.

**Check** supported device receives a fresh wicket notification. Historical replay produces no new push job. Verify expiry, revocation, wrong-owner protection and safe destination validation.

## 08J · Voice

Feature-detect speech input and optional readback. Request activation only by user gesture. Show transcript, edit, cancel and send. Submit to H09 as ordinary text.

**Check** use a supported browser with actual input, then denied and unavailable cases. A blocked microphone cannot prevent typing. Readback uses only the returned answer and can be stopped.

## 08K · Integrated browser review

- Exercise all four tabs on phone and the desktop side panel. Verify loading, no data, malformed server response, outage, slow provider and repeated reconnects.
- Record keyboard paths, manual screen-reader results, focus return, reduced motion, long-name overflow and device screenshots. Inspect console errors and actual network requests.
- Repeat live bonus checks separately from automated capability mocks. Name the real device and environment. Record missing capability evidence as unverified.

## Exit

Run `python verification.py --step 08` and retain UI-1, UI-2, UI-3 and BONUS-1 through BONUS-3 results. Give release QA the exact tested widths, browser versions, limitations and links to sanitized evidence.
