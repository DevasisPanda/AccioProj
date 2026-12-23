# Krikbuzz Live product design

[Home](README.md) · [Client state and data](apps/web/README.md) · [UI verification](docs/steps/08-client.md)

## Design intent

A fan should be able to glance at a phone on a crowded train, read the score and understand the last delivery before the next one arrives. Keep the match at the top, use restrained broadcast colours for outcomes and let the fan choose when to follow new activity. The score remains legible during bad connectivity. Changes of innings and cycle are visible in the feed.

**Priority order** is current score and freshness, recent balls, current task, then supplementary statistics. No marketing hero, onboarding wall, fake audience counter or decorative motion competing with the score. Public viewing and Ask work before sign-in.

## Screen map

The default entry opens the demo directly. The match title and connection indicator stay visible. Mobile uses one tab panel at a time. A scorecard disclosure opens batting and bowling detail without creating a fifth competing destination. Direct links should restore a chosen match and tab. An unknown match offers a way back to the demo.

### Mobile sketch · 375 × 812

Illustrative F1 state, with the last six actual deliveries in order. Treat these sketches as a guide to hierarchy and let text wrap to fit each viewport.

```text
┌───────────────────────────────────────┐
│ Krikbuzz Live                  Log in │
│ India v Australia        ● Live       │
│ IND  12/1            1.0 ov  CRR 12.00│
│ Innings 1      [View scorecard]       │
│ Last 6   Nb+2   1    B1    ·    W   2 │
├───────────────────────────────────────┤
│  Live      Predict      Chat     Ask  │
├───────────────────────────────────────┤
│ Over 1 complete              12 runs  │
│                                       │
│  0.6    2   C takes two off Z.        │
│                                       │
│  0.5    W   Z bowls A.                │
│             A  7 off 5                │
│                                       │
│  0.4    ·   No run for A.             │
│                                       │
│  0.3   B1   A bye adds one.           │
│                                       │
│           [Older deliveries]          │
└───────────────────────────────────────┘
```

Show the conventional delivery label 0.6 in the feed for the sixth legal delivery while the scoreboard has rolled to 1.0. For extras prefix the next legal ball label with the outcome and include sequence in the accessible description. An extra and the following legal ball can share a label.

### Desktop sketch · 1440 × 900

```text
┌──────────────────────────────────────────────────────────────────────┐
│ Krikbuzz Live          India v Australia          Live      Account  │
│ IND 12/1   1.0 ov   CRR 12.00      Last 6    Nb+2  1  B1  ·  W  2   │
├─────────────────────────────────────┬────────────────────────────────┤
│ Live feed            View scorecard │ Predict & Board   Chat    Ask  │
│ Over 1 complete • 12 runs           │ Over 2 is open                 │
│ 0.6    2     C takes two off Z.     │ [0–5]    [6–10]    [11+]       │
│ 0.5    W     Z bowls A.             │ [Submit prediction]            │
│ 0.4    ·     No run for A.          │ Your recent picks              │
│ 0.3    B1    A bye adds one.        │ Leaderboard                    │
│ …                                   │ Rank    Fan       Points       │
└─────────────────────────────────────┴────────────────────────────────┘
```

Use a centered content width around 1,200 px. At 360–430 px use 16 px gutters and four equal tabs. At 431–899 px keep the single column with flexible whitespace. At 900 px and above keep the feed on the left with a 58/42 split and a tabbed interaction panel on the right. At 320 px or enlarged text let secondary metrics wrap. Respect device safe areas and the on-screen keyboard. Never hide a focused input behind the sticky score or composer.

## Visual language

A dark navy score strip, neutral page, white reading surfaces, deep green actions, blue boundaries and a red wicket stamp. Use a compact system sans with tabular numbers. Outcome symbols and text carry meaning even in grayscale. Keep cards flat with fine dividers. Use a single shadow on overlays.

### Token handoff

Primitive values exist only in the token definitions. Semantic names describe purpose. Component tokens map those names to a specific use. The future Tailwind configuration should read the semantic aliases so one change updates all states.

| Primitive | Semantic purpose | Example component token |
| --- | --- | --- |
| Navy 950 `#102338` | score surface, primary ink | score background, feed heading |
| White `#FFFFFF` | surface and inverse text | panel fill, score digits |
| Mist 50 `#F3F6F8` | page background | shell canvas |
| Slate 600 `#475569` | secondary text on light surface | delivery time, metadata |
| Slate 200 `#D8E1E8` | decorative divider | feed separator |
| Green 800 `#086344` | action and confirmed live text on white | submit fill, confirmed state |
| Green 900 `#054C35` | action hover and press | submit hover |
| Mint 200 `#A7F3D0` | live indicator on navy | scoreboard status text |
| Blue 800 `#174994` | boundary and keyboard focus on light | four/six badge, outline |
| Red 800 `#A61D35` | wicket and error on white | dismissal badge, form error |
| Amber 900 `#7C4000` | delayed or offline status on pale backgrounds | retry banner text |

Use the spacing sequence 4, 8, 12, 16, 24 and 32 px. Map 8 to inline gaps, 12 to compact rows, 16 to panels and 24 to section breaks. Radius 8 for controls, 12 for panels and full for outcome tokens. Set body text around 16/24 px, secondary text 14/20, headings 20/26 and score 36/40 mobile or 48/52 desktop. Implement text in relative units. Reserve digit widths and a stable first commentary line to limit layout movement. Do not clip long translations, names or magnified text.

### Interaction states

| Element | Rest and active behaviour | Waiting or unavailable | Failure and recovery |
| --- | --- | --- | --- |
| Score strip | Score, wickets, overs, CRR, innings, last six, disclosure. During chase include target, need and required rate. | Skeleton at first load. Preserve last score and label freshness on loss. | Retry button and last update time. Never show stale data as live. |
| Delivery row | Outcome, label, main line, dismissal detail. Use `4`, `6` and `W` plus distinct shapes and words. | Show factual outcome immediately and a restrained placeholder for pending commentary. | Missing line keeps the factual outcome. Late patch replaces the placeholder in place. |
| Tab | Selected underline and readable label. Hover uses a subtle surface. | Unread count when inactive. Never auto-switch on new events. | Preserve selection, focus and scroll across retry. |
| Bucket | Three large radio choices with selected outline and check. Label the innings and over explicitly. | Disable submit until selection. While pending keep that exact tuple visible. | 409 refreshes slot/history. Clear a stale selection and explain closure. |
| Primary action | High-contrast label, darker hover and pressed states | Reserve width, show pending text, prevent repeated submits | Inline error linked to the control, safe retry only |
| Chat composer | Plain text, length counter, send button and clear keyboard action | Countdown on 429. Hold the draft during reconnect. | 422 shows safe moderation reason. Keep editable draft, never auto-resend. |
| Ask | Suggest top scorer, best bowler or extras. Show previous question and concise result. | Busy indicator tied to the submitted question | Distinguish factual refusal from transport failure. Retry the latter. |
| Account drawer | Labelled login/signup modes, password reveal with accessible label | Pending mode preserves form, password manager support | Generic login failure, duplicate email guidance, Escape restores focus |

## Flows to prototype and verify

1. **Watch.** Load at F1 seq 6, open scorecard and check the batter and bowler breakdown. A wicket arrives. Returning to the feed keeps the reader's scroll position. A person reading older balls sees a “2 new balls” control to return to the top.
2. **Predict.** Open Predict as a guest and select 6–10 for over 2. Offer sign-in. After login re-read the open slot. Preserve the selection only for the identical tuple. Require an explicit submit. On acceptance show saved bucket, pending status and history. Announce points once after settlement. Label a void as “Over never started”.
3. **Chat.** Display approved messages chronologically. Only auto-scroll near the end. Provide a jump-to-latest button otherwise. Empty copy can say “Be the first to comment on this match.” Keep drafts local and do not display an unapproved message in the public list.
4. **Ask.** One tap fills a suggestion. Send through H09. Show the response with its question, short scope label and optional read-aloud control. Never present an unsupported answer as a live prediction.
5. **Recover.** Transition from Live to Reconnecting to Syncing missed balls to Live. Offline restart shows “Offline snapshot · last updated [time]”. Retain pending action context but require confirmation for time-sensitive writes after reconnect.
6. **Manage.** A signed-in admin sees “Simulate next ball”. While processing, disable repeated clicks. A fan never sees the control. A 403 clears stale privileges and shows a message. Push and microphone prompts occur only after a deliberate user action.

## Accessibility acceptance

- Provide a skip link, named header, nav, main, sections, proper headings, semantic score tables with captions and row/column headers. Expand abbreviations for assistive technology.
- Use a tablist with tabs, controlled panels, selected state and roving focus. Arrow keys, Home and End move within tabs. Enter or Space activates. Radio choices work by keyboard. Restore focus after modal dismissal, trap it only inside the open modal and support Escape.
- Use a visible focus outline with contrasting offset on both light and dark backgrounds. Aim for 44 × 44 px touch targets. Verify normal text contrast at least 4.5:1 and large text or meaningful control boundaries at least 3:1.
- Use a single polite live region for new balls and a separate assertive wicket announcement. Avoid announcing a wicket twice, replay storms or AI patches as new balls. Offer a quiet mode. Announce reconnect completion as one summary.
- Support reduced motion. Restrict transitions to short colour changes or fades. Replace shimmer with static placeholders when requested. Do not animate the score by counting through fabricated values.
- At 375 × 812 and 1440 × 900 verify no page overflow, clipping or blocked controls. Repeat at 360, 390 and 430 px, zoomed text, long names, IME composition and an open phone keyboard. Record actual keyboard and screen-reader observations alongside automated checks.
