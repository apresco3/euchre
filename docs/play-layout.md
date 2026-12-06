# Euchre 3D-style Play layout

Reference reviewed: [A-Star's official Euchre 3D page](https://astarsoftware.com/apps/euchre-3d-ios)
and its [landscape gameplay screenshot](https://astarsoftware.com/images/euchre/0_APP_IPHONE_55_0.png).
The implementation uses original HTML/CSS faces and markers; no app artwork is copied.

## Behavior

- All visible hands group trump at the left: right bower, left bower, A/K/Q/10/9.
  Suit groups alternate: trump, opposite color, next (same color), opposite color. Every natural
  suit descends A/K/Q/J/10/9, with the left bower removed into trump.
- Before a call, natural suits are grouped spades, hearts, clubs, diamonds.
  Sorting never mutates API hands, changes legal actions, or changes bot play.
- Play is a viewport-filling game screen: green felt, a large fanned hand,
  compact team-colored player markers and individual trick counts, dealer badge,
  central played cards and compact controls. Desktop decisions stay in a right
  sidebar with independent scrolling.
- Submitting a Play table requests fullscreen during the user's click, before
  the API call. Fullscreen/Exit fullscreen controls and Escape support exit and
  reentry. Unsupported/declined requests retain the full-window layout.
- Phones and short landscape screens use a Decisions drawer from the right.
  On short landscape screens the human hand shifts right of the trick so they
  remain separate. Watch retains all four visible hands and its study layout.

## Evidence

- `node --test tests/cards.test.cjs`: **6 tests passed**. All four trump suits
  are checked across 24 reordered deck inputs apiece, with explicit independent
  expected right/left bower order, natural order, six-card pickups and hidden hands.
- Python suite: **278 passed**. The HTTP Play lifecycle additionally checks that
  individual trick counts sum to team trick counts. The new card script is
  covered by local asset serving checks.
- Computer verification checked a rendered diamonds hand in this order:
  **J♦, J♥, J♠, A♣, 10♣**. Both bowers were first and every suit remained grouped.
- At **1280×720**, the body measured exactly 1280×720, the prompt ended at y=708,
  and the 310-pixel decision sidebar stayed beside the table.
- At **390×844**, body dimensions matched the viewport, all five cards and
  controls were visible, and the Decisions drawer opened from the right.
- At **844×390**, body dimensions matched the viewport, controls ended at y=382,
  and the played cards and human hand occupied separate horizontal regions.
- The published app entered fullscreen from the Play setup; its Exit fullscreen
  control also worked. A six-card pickup rendered in this order:
  **J♠, 9♠, A♣, 10♣, J♥, J♦**. A human discard succeeded from the fanned hand.
  Playing J♠ then won the first trick and updated South's individual counter to 1.
- A table created before this release restored successfully after deployment,
  including its history and correct individual trick counts. Watch continued
  playing with four visible hands and decision estimates.
- The final public `cards.js`, `app.js` and `style.css` matched local bytes.
  A fresh anonymous production hand finished in 24 decisions with individual
  counts [1,2,0,2] and matching team totals [1,4].

Published at **https://euchre-room.vercel.app**. This is a display/layout change;
it does not change the validated search bot or claim stronger strategy.

## Wooden trump/score marker

The follow-up layout adds an original CSS wooden score keeper inspired by the
user's photo: partnership match points flank a four-suit dial whose pointer
tracks the called trump. Before a call it explicitly says Not called. It stays
on the felt independently of the decisions sidebar. Watch reserves a strip for
the marker so all four hands remain visible.

Trump faces now have a gold background/border and a TRUMP ribbon, in both hands
and played tricks. Effective-suit logic includes the left bower; its tooltip and
accessible name identify it as the left bower and trump. No hidden hand is revealed.

Checked Play layouts at 390×844, 844×390 and 1280×720, including a diamonds hand
with both J♦ and J♥ highlighted. In live Watch play the marker changed suits
across hands and its 1–2 point display exactly matched the sidebar after three
scored hands. Six sorting tests and six HTTP lifecycle tests passed. Public
JavaScript/CSS bytes matched the local workspace after deployment.

## Central bidding

The human auction controls now sit on the table: Pass, legal trump suits, and
Go alone. The layout references A-Star's official Euchre 3D screenshot at
https://astarsoftware.com/images/euchre/2_APP_IPHONE_55_2.png, with original CSS
and artwork. The dealer's second-round selector omits Pass and explains the
mandatory call.

Every new call or pass gets a central announcement identifying the player,
suit, and solo status. Play waits at least 1.4 seconds so the decision can be
read, even with animations off. Background tabs retain the announcement until
visible again; restored tables do not replay past bids.

Browser checks covered first-round passing, a solo spades call (seed 23), and
the forced-dealer three-suit selector and clubs call (seed 92). The selector and
wooden marker fit separately at 390×844, 844×390, and 1280×720. Play uses the
central announcements in place of the smaller seat bubbles.

## Card face and motion correction

Compact upcards use smaller indices and a separate central pip. Other face
indices and pips now scale with the card width, including two-digit ranks;
trump indices share a row below the ribbon to avoid colliding with the pip.

Played cards use a fixed viewport flight layer. Visible cards leave their actual
hand position; hidden hands supply the corresponding seat's position, never a
zero-sized display:none card rectangle. Remaining hand cards ease into their new
positions, the acting seat stays highlighted until landing, and a completed
trick collects without changing its responsive scale. Renders during a flight
wait until it finishes so they cannot replace the animated elements.

Verified ten-of-diamonds bidding and trump faces (seed 62), North flying down,
East flying left, South leaving its selected card, and West flying right in the
public app. Completed-trick collection continued to the winner and unlocked the
next move. Six card sorting tests and six HTTP tests passed.

The alternating suit order keeps the bowers in trump. If only one opposite-color
suit is present, it is placed between trump and next. Seven sorting tests cover
all four trump suits, both bowers, six-card pickups and the missing-suit case.
