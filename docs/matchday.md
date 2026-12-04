# Matchday — the second game

A second game type, played alongside Last Man Standing on the same fixtures, rounds and calendar.
For every match in a gameweek a player predicts the winner: **win +3, loss 0, and a draw +1 for predicting the away team** (0 for the home team). The result is
a league table of points.

**Status: phases 1–3 built, 2026-11-22 — playable on the web end to end** (§10). Not yet: the
admin game column, Matchday emails other than the pick reminder (§9.1, built 2026-11-26). The app
is built (2026-11-23) and not yet released.

**OPEN TO EVERY ORGANISER SINCE 2026-12-01, STILL CALLED A BETA.** `MATCHDAY_PREVIEW_ORGANISER_IDS`
in `services/gameType.js` is `null`, so the create wizard asks "Which game?" of everyone and
`create-competition` accepts `matchday` from anyone. The web learns which games a user may create
from `user.can_create_games` on `get-user-dashboard`. The gate is kept, not deleted: a list of ids
narrows it again if the beta has to be pulled back. Until 2026-12-01 only organiser 50 could create
one. "Matchday" is a working name; see §11.

This doc is the contract. When a new scenario turns up ("what does a postponed match score?",
"what does the app show a Matchday player?"), answer it here first, then change the code to
match. It also sets the presentation rules, because the real risk of a second game is a player
not knowing which game they are in or what to do next, not the server work.

---

## 1. The rules

| Rule | Decision |
|---|---|
| What a player does | For each fixture in the round, predicts the home team or the away team to win. A draw cannot be predicted |
| Scoring | Predicted team wins **+3**, predicted team loses **0**. A draw is **+1** on the away team and **0** on the home team — §1.4 |
| Skipping | Allowed. An unpredicted fixture scores **0**. There is no penalty for skipping, unlike LMS's missed pick |
| Scoring changed | **3 / 1 / 0 since 2026-11-23.** It was 3 / 1 / −1 (kept on 2026-11-22, changed the next day). Nothing ever takes points away: no score is negative and a total only goes up. The draw went to the away team only on **2026-12-03** (§1.4) |
| Floor | **None since 3 / 1 / 0.** A total is the sum of its points. Under 3 / 1 / −1 it was floored at 0 after each round — §1.1 |
| Lock | **One lock for the whole gameweek**, at `round.lock_time`, the same as LMS. Predictions can be changed until then |
| Joining | **Exactly the LMS rule**: open until round 1 locks, then closed. See §6 |
| Ending | **A number of rounds**, set by the organiser from a fixed list: **3, 4 or 5**, default 4 (`ENDING_CHOICES`; 2026-12-01, was 2, 3 or 4 from 2026-11-29, and 4, 6 or 8 from 2026-11-22). Most points after the last round wins. Points targets were withdrawn — §1.3 |
| Tie-break | Total, then **most wins**, then **most predictions made**. Still level → the win is shared |
| Fixtures and results | **Fixture service only**, always. There is no organiser-managed Matchday |
| Pricing | The same as LMS: one player is one place |

### 1.1 The floor, while there was one (3 / 1 / −1, until 2026-11-23)

Under 3 / 1 / 0 there is nothing to floor and `services/matchdayTable.js` simply adds up. This is
kept for the reasoning, should a negative score ever return. Three readings were possible, and
only one holds up:

- **Per fixture**, in kickoff order. Results arrive in pushes (Friday night, then Saturday), so the
  total would depend on which push carried which result. Rejected.
- **On the displayed total only.** A raw −5 shows as 0, and the player then needs five points
  before their total moves. That is invisible debt. Rejected.
- **Per round** (chosen). The floor is applied once, when the round settles. Mid-round, the table
  shows `max(0, settled total + points so far this round)` as provisional. Every order of pushes
  gives the same answer.

### 1.2 Skipping is not a tactic

Under 3 / 1 / 0 a prediction can only gain: a lost match scores the same as a blank one. So
skipping never helps, and "most predictions made" as the second tie-break rewards the players who
fill in the whole coupon. (Under 3 / 1 / −1 the argument was that even a heavy underdog — 15% win,
20% draw, 65% loss — came out at 0.45 + 0.20 − 0.65 = 0.)

A consequence of 3 / 1 / 0, noted 2026-11-23 and left as it is: level on points and on wins means
level on draws too, so the player with more predictions made is the one with more **lost**
predictions. The tie-break still rewards filling in the coupon, which is what it is for. (Since
§1.4 that holds for away draws; a home draw scores like a loss.)

### 1.3 Why the ending is a number of rounds (2026-11-22)

"First to N points" was offered at first and withdrawn the same day. Simulated (ten matches a
round, twelve players, a mix of favourite-pickers and coin-flippers, 0–3 skips a round), one
player's round scores a median of about 11:

| Target | Rounds, median | 90% of games |
|---|---|---|
| First to 10 | 1 | 1 |
| First to 20 | 1 | 1–2 |
| First to 40 | 3 | 2–3 |
| First to 80 | 5 | 4–6 |
| First to 100 | 7 | 6–7 |

So the targets on offer (10, 20, 40) ended the game in the first weekend or two, and a target long
enough to matter is a number nobody can picture. A race also has no length anyone can tell players
in advance, and a runaway leader ends it early for everyone. A number of rounds is a date in the
diary, cannot be gamed, and matches LMS, which usually lasts about six rounds. Over six rounds the
top two finish level on points in about 1 game in 20, which the tie-break settles.

**Shortened to 2, 3 or 4 rounds, default 3 (2026-11-29)**, so an organiser can try Matchday
without committing to most of a season: a short game at the least, a month at the most. Over
fewer rounds the top finishes level more often; the tie-break still applies and a shared win is
allowed. Games set up before keep their length — the list is checked only when an ending is set.

**Then 3, 4 or 5, default 4 (2026-12-01)**, at the launch to every organiser: two rounds was
too short to be worth setting up.

The two test competitions made before this (275, 281) keep `end_rule = 'points'`, and the
completion check still ends them; nothing new can choose it.

---

### 1.4 A draw scores only for the away team (2026-12-03)

Until 2026-12-03 a draw gave +1 to everyone who predicted the match, whichever side. That moved
nobody against anybody else: a draw decided nothing. Andreas's own competition (286) showed it,
with all three players level on points, wins and predictions after two rounds.

Now a draw is **+1 on the away team, 0 on the home team**. A draw is a decent result away from
home and the home side needed to win, so the point goes to those who predicted the away team. It keeps two buttons (no
draw to predict) and makes the close matches a choice: on typical odds a strong home favourite
(70 / 18 / 12) is still worth backing (2.10 against 0.54 expected), but in an even match
(38 / 28 / 34) the away team is worth more (1.30 against 1.14).

Applied to every competition, without a version per competition: the only one with settled
predictions was 286 (Andreas's), re-scored the same day — 18 drawn predictions, 6 of them on the
home team set to 0. The rule is `POINTS_SQL` in `services/matchdayScoring.js`. Short form
everywhere it is stated: `Win +3 · Away draw +1 · Lose 0`.

The table's **D** column still counts every drawn match predicted (it is read from the result,
§4.2), so a total is no longer 3 × W + D. The Round Over email's "draws" are the scoring ones and
say "away draws".

## 2. Vocabulary — the two games never share words

A player should know which game a sentence is about from the words alone: on a dashboard card,
in an email subject, in a push notification. So the words in one column **never appear on the
other game's screens or emails**.

**No betting words, in either game** (2026-11-22): never "back", "backed" or "backing" a team.
It reads as gambling. A chosen team is "predicted"; the cards ask "Who wins?".

| | Last Man Standing | Matchday |
|---|---|---|
| The choice | pick | prediction; "predict the winner" |
| The action | Make your pick | Make your predictions |
| Where you stand | still in / out, lives | points, position |
| What a result does | survived / eliminated | +3 / +1 / 0 |
| The board | standings | the table |
| How it ends | last one standing | most points after N rounds |

LMS copy that says "pick" stays as it is. New Matchday copy is checked against this table.

One exception: an email covering competitions of both games (§9.1) has a game-neutral subject,
and each game's section inside it still uses only that game's words.

---

## 3. Keeping the games apart

### 3.1 `competition.game_type`, fixed at creation

`game_type` is `'lms'` or `'matchday'`, `NOT NULL DEFAULT 'lms'`, so every existing competition is
LMS with no migration of meaning. Like `fixture_service`, it is **fixed at creation**:
`update-competition` ignores it, and the settings screen does not offer it. Changing the game
under players who joined for the other one is not a setting; it is a new competition.

### 3.2 Branch once, at the top

A route, page or service decides which game it is serving **at its entry point**, and then runs
code written for that game only. No `if (gameType === ...)` sprinkled through the 1,600-line
`/game/[id]/page.tsx` or the 500-line results push.

### 3.3 Guards name the game they allow

Every LMS-only path filters on **`game_type = 'lms'`**, never on `game_type <> 'matchday'`. A
third game is then kept out of LMS emails, bots, the app and the elimination rules **by
default**, instead of leaking in until someone remembers. The SQL fragment lives in one place,
`services/gameType.js` (`isLmsSql(alias)`), and is composed like `notArchivedSql()`. Never write
it by hand.

### 3.4 Predictions get their own table, not `pick`

`pick` is read in roughly forty places, all of which assume **one pick per player per round**,
plus lives and elimination: the no-pick penalty, allowed teams, reminders, statistics, unpicked
players, bots. Ten Matchday rows per player per round in `pick` would need a guard on every one
of those queries, forever, and the first one missed breaks LMS. In a separate table, LMS code
cannot see Matchday data at all.

---

## 4. Data

### 4.1 `competition`

| Column | Type | Notes |
|---|---|---|
| `game_type` | varchar, not null, default `'lms'` | `CHECK (game_type IN ('lms','matchday'))` |
| `end_rule` | varchar, null | `'rounds'`. `'points'` survives on two old test rows only (§1.3). Null for LMS |
| `end_value` | integer, null | The number of rounds: 3, 4 or 5 (2, 3 or 4 from 2026-11-29; 4, 6 or 8 before) |

`competition_end_rule_check`: an LMS row carries neither value, a Matchday row must carry both
(`end_value > 0`). `create-competition` and `update-competition` also hold them to the fixed
lists in `ENDING_CHOICES` (`services/matchdayScoring.js`, mirrored in `lmslocal-web/src/lib/games.ts`).
A competition created before the lists existed keeps its ending; settings only sends the ending
when it changes, so its other saves still work.

`end_rule` / `end_value` are to be editable **until round 1 locks**, the same window as joining,
and fixed after: players joined knowing how it ends. **Not built yet** — `update-competition`
does not take them. It arrives with the settings screen that offers it, in phase 3.

The LMS columns (`lives_per_player`, `no_team_twice`, `competition_user.lives_remaining`,
`teams_reset_round`, `re_buys`) are left at their defaults and **never read** for Matchday.
`competition_user.status` stays `'active'` for every Matchday player: nobody is eliminated.

### 4.2 `prediction`

| Column | Type | Notes |
|---|---|---|
| `id` | serial | |
| `competition_id` | integer, not null | |
| `round_id` | integer, not null | |
| `fixture_id` | integer, **null** | Null only between a reconcile clearing it and re-pointing it — §4.3 |
| `user_id` | integer, not null | |
| `team` | varchar, not null | Team short code, the same values as `fixture.result` |
| `points` | integer, null | Null until the fixture is settled; then 3, 1 or 0 (a loss, or the hand fix of a postponed match, §5.4). −1 until 2026-11-23: migration `2026-11-23-matchday-scoring-3-1-0.sql` rewrote the 29 old rows to 0 and narrowed the CHECK (**applied** 2026-11-23) |
| `created_at` / `updated_at` | timestamptz | |

`UNIQUE (user_id, fixture_id)`. A changed prediction is an update, not a second row.

**Totals are derived, never stored.** The stored `allowed_teams` copy is the lesson
(`docs/allowed-teams.md`): it drifted from what it was copied from. `points` on a row is the record
of what happened, like `pick.outcome`; the running total is their sum (no floor since 3 / 1 / 0,
§1.1), computed in **one** service, `services/matchdayTable.js`, from one grouped query
(players × rounds, which is small). The dashboard, the table, the completion check and the emails
all read it from there.

### 4.3 Landmine: the calendar reconcile deletes fixtures

A block-started competition has a provisional round 1. When its block is pushed,
`pushFixturesToCompetition` **deletes the round's fixtures and re-inserts them**
(`services/fixtureService.js`, the `reconciled` branch), then re-points `pick.fixture_id` by team.
Predictions need the same treatment in the same place: clear `prediction.fixture_id` before the
delete, and re-point by `team` after the insert. A prediction whose team is no longer playing
keeps `fixture_id` null and scores 0 — the same as an orphaned pick, which that branch already
leaves to the operator.

Give `prediction.fixture_id` a foreign key to `fixture` (`NO ACTION`). Then any path that deletes
fixtures without dealing with predictions **fails loudly** rather than leaving orphans. The same
applies to `reset-competition` and `delete-competition`, which both `DELETE FROM fixture` and
must delete the competition's predictions first.

---

## 5. Results

### 5.1 The operator's workflow does not change

Confirm results → Push all, exactly as now. Matchday competitions are fixture-service
competitions, so they appear in `/admin/get-push-targets` with no change. The report on each row
reads "40 predictions settled, leader on 34" instead of "3 eliminated".

### 5.2 The push dispatches at step 3

`routes/admin/push-results-to-competition.js` splits cleanly:

- **Steps 1–2** (write `fixture.result` from the staged scores) are game-agnostic and run for
  every competition, unchanged.
- **Step 3** (from "PROCESS THIS COMPETITION'S RESULTS") is LMS: lives, `out`, the no-pick
  penalty, last player standing. For Matchday it is replaced, after the same lock check and the
  same `processed` claim, by `settleMatchday(client, competitionId, roundId, fixtureIds)` in
  `services/matchdayScoring.js`.

Settling a fixture is **one statement** for all its predictions, not a loop:

```sql
UPDATE prediction p
SET    points = CASE WHEN f.result = 'DRAW' AND p.team = f.away_team_short THEN 1
                     WHEN f.result = p.team THEN 3
                     ELSE 0 END
FROM   fixture f
WHERE  p.fixture_id = f.id AND f.id = ANY($1)
```

There is no no-pick step: a skipped fixture has no row and scores 0.

`routes/organizer-process-results.js` stays LMS-only and **refuses** a Matchday competition. The
header's "two copies of one ruleset" warning is about LMS; Matchday adds one ruleset in one place
and must not become a third copy.

### 5.3 Completion

Checked **only once every fixture in the round is processed**, the same gate LMS uses:

- **`rounds`**: if this was round `end_value`, the game is complete.
- **`points`** (two old test rows only, §1.3): if anyone's total is ≥ `end_value`.

The winner is the top of the table by total, then wins, then predictions made. A tie on all
three is a shared win: `winner_id` is left null, which already means "no single winner" for LMS
(everybody out). The table and the emails name the joint winners.

No new push rule is needed to stop rounds after the end. `evaluateCompetition` already refuses a
`COMPLETE` competition, and refuses a new round while the current one has unprocessed fixtures.

### 5.4 Postponed matches score 0

**The rule: a postponed match scores 0 for every prediction on it.** Decided 2026-11-22.

**Not built in version 1, deliberately.** A postponement has never happened in either game, so it
is fixed **by hand in the database** if one does, and built properly later, for both games at
once. LMS has the same gap: no postponement concept, a round that cannot finish processing, and
the operator force-closing the gameweek (`docs/competition-start.md` §3).

The manual fix for Matchday, through `db/write.js` (read `lmslocal-server/db/README.md` first): set
`points = 0` on that fixture's predictions and stamp the fixture's `processed`. The round then
counts as fully processed, and the completion check runs on the next push.

**Do not write `DRAW` as a stand-in.** It gives Matchday's away predictions +1, not 0, and in LMS a draw costs every
player who picked that match a life.

---

### 5.5 The end of the season (2026-11-23)

**A game the season runs out on ends after the last round played.** Decided 2026-11-23: an
organiser can start an 8-round game with 2 gameweeks left, and we do not count the gameweeks left
for them. The create screen and the terms (§4) say so in fixed words instead.

- **Matchday**: won on the table as it stands, by the same rule as §5.3 (`completeMatchday` in
  `matchdayScoring.js`, which the final round's push also calls). A tie at the top is shared.
- **LMS** (the same close, for the same reason): a draw between everyone still in, `winner_id`
  NULL; one player left is a win. The `game_complete` email already words 2+ survivors as a draw.

No organiser is asked. An admin runs it once a season:

```bash
node scripts/season-end-close.js --team-list <id>           # dry run: lists what it would close
node scripts/season-end-close.js --team-list <id> --apply
```

**When: after the last gameweek's results are pushed, before the first gameweek of the new season
is staged.** An open game would otherwise be ready for its next round and get the new season's
first gameweek; a `COMPLETE` one is refused by `evaluateCompetition`. The script leaves alone
competitions with no rounds (those are waiting for next season), any whose latest round still has
an unprocessed fixture, and organiser-run competitions. Archived ones are closed too: they still
get fixtures.

### 5.6 Correcting a result (2026-11-29)

`scripts/correct-result.js` handles both games. For Matchday it re-scores every prediction on the
corrected fixture, in any round. It never ends or reopens a game; a finished one keeps its status and
has its winners re-judged. See `docs/results-processing-correction.md` §11.

## 6. Joining

**The LMS rule, with no Matchday-specific code.** Joining is open while round 1 has not locked,
computed live from round 1's `lock_time`, never from `competition.status`
(`docs/player-onboarding.md` §4.2). Places, the free limit, `joinBlock` and the full-competition
message behave the same.

Late joining is not allowed. A late joiner starts so far behind that the deferred scoring rework
(§1.3) would have to solve their problem as well.

**No guest players** (2026-11-26). A guest (`add-offline-player`, `{id}@lms-guest.com`) has no
login; in LMS the organiser picks for them, and Matchday has no way to predict on someone's
behalf, so a guest could never score. `add-offline-player` refuses a non-LMS competition with
`FORBIDDEN`, and the Matchday screens never offered it. Every Matchday member has a login, so the
organiser emails have no guest section.

---

## 7. Clients: the server decides what each one sees

### 7.1 Clients declare the games they can show

The Flutter app is live and player-only, and an old version stays in use until the server's minimum
version (`app_version`) is raised past it - which, before 2.1.0, only a launch from the icon checked. **None of them knows Matchday exists**, and none will be
changed for this. The server guarantees they are never shown a game they cannot render.

- A client lists the game types it can show in a header: **`X-Game-Types: lms,matchday`**.
- **No header means `lms` only.** Every app version in the wild sends nothing, so it keeps
  behaving exactly as today with no app release.
- The web sends the header from the axios client (`src/lib/api.ts`). A future app version opts in
  the same way.
- **The header must be added to CORS `allowedHeaders` in `server.js`.** The list is fixed
  (`Content-Type`, `Authorization`, …), and a browser preflight rejects an unlisted header, which
  fails every web request rather than just this feature.
- Parsed in one place: `clientGameTypes(req)` in `services/gameType.js`.

### 7.2 What an LMS-only client gets

| Route | Behaviour |
|---|---|
| `get-user-dashboard` | Competitions of a game the client did not declare are **left out**. The app's dashboard already has its "open on the web" card |
| `get-competition-by-code` | Unchanged, `SUCCESS`. The old app treats any other code as "We could not check that code", which is wrong here |
| `join-competition-by-code` | Refuses with **`GAME_NOT_SUPPORTED`** and a message naming the game and saying to **update the app** (close it fully and reopen it, which lands on the store page - those builds check only on a cold start - or go to the store) and tap the invite link again. Since 2026-11-24, when 2.1.1 was in both stores and became the minimum version: builds before 2.1.0 skip the version gate when opened from a link, so this message is where they learn to update. It no longer mentions the web, deliberately (less is more): once updated, the same link joins in the app. The app shows the join route's `message` verbatim (`join_page.dart`) |
| Push notifications | None until 2026-11-27. Since then the pushes that go with player emails cover Matchday — 2.1.1, the minimum version, knows the game (§9) |

The `/join/*` app deep link (not yet built, `docs/flutter-migration.md`) lands on the same join
screen and gets the same refusal.

### 7.3 LMS routes refuse Matchday competitions, whatever the client

`set-pick`, `unselect-pick`, `get-current-pick`, `get-allowed-teams`, `get-unpicked-players`,
`get-pick-statistics`, `get-round-statistics`, `get-fixture-pick-count`, `get-standings-*`,
`get-player-history`, `admin-set-pick` and the bot routes return `FORBIDDEN` for a competition
whose `game_type` is not `'lms'`. That is not about the app; it stops any client writing LMS state
into a Matchday competition.

---

## 8. Presentation

### 8.1 The game is the first thing on every screen

- **Dashboard card**: the game's name is the eyebrow on every competition card, both games, so
  the difference is visible in a list. The main line is game-specific:
  - LMS: "Still in · pick needed"
  - Matchday: "4th of 12 · 23 pts", then **made or not made, never a count**: "Make your
    predictions by Sat 12:30" in the same overprint box as LMS's pick prompt while nothing is
    predicted, "✓ Predictions made · locks Sat 12:30" once anything is. Skipping is allowed, so a
    player who predicted seven of ten has done what the round asks. No round number.
  - The game's name is an ink **stamp** (a bordered label) above the competition name, not a
    faint eyebrow.
  - **A Matchday card is printed on `buff`** (2026-11-22), an LMS card on the usual `stock-lit`:
    a paper colour rather than an ink, so red and green keep their meanings. Defined in
    `docs/design-system.md` §2 and §8, which also says no Matchday screen takes it yet.
- **Create wizard**: step one is **"Which game?"**, two large choices with one sentence each,
  before anything else is asked. Matchday adds the ending (first to N points / after N rounds).
- **Join page** (`/join/...`): the headline names the game, with one line on how it is scored,
  before the Join button. This is where a player first forms a picture of the game.
- **Inside a competition**: the game name appears in the header of every page.

### 8.2 Entry: a strip of cards, and nothing else (revised 2026-11-22)

- **One view.** A strip of cards, one per match, is how predictions are made, checked, and — after
  the lock — how results are seen. The whole-coupon sheet was dropped: fewer options.
- **The two teams are the buttons.** Home team first, no Home / Away labels and no fixture line
  above them saying the same thing twice.
- **Tap a team to predict it; the strip moves to the next match. Tap it again to take it back** —
  that is how a match is skipped. There is no Skip button.
- **Moving between cards never chooses anything.** The strip is a native horizontal scroller with
  snap points: a finger swipes it, a trackpad scrolls it, a mouse has Previous / Next and the arrow
  keys. Nothing detects the device, and no copy says "swipe".
- **A tracker** above the strip: one segment per match, green once predicted, tap to jump to it.
  It opens on the first match still to predict.
- **The scoring line is on the cards in round 1 only.** It stays on the competition's home screen
  and under the table.
- After lock, each card shows the result and, for a prediction, Won / Drew / Lost and its points.
- **Done**, a full-width button to the dashboard, on the last match and on every match once all
  are predicted. Red while the round is open, ink after the lock. With matches left unpredicted it
  says how many, and that they score 0. Nothing to save: every tap was saved as it was made.
- Other players' predictions are **hidden until lock**, as LMS picks are
  (`get-standings-group.js`: own pick, or the round is locked).

### 8.3 The table

Position, name, total, then wins and predictions made (the tie-breaks, shown so nobody argues).
A provisional total mid-round is not marked in the table (an asterisk and footnote were removed
2026-11-27 as noise: mid-round every row carried one); only your own total, on the home screen,
says "Includes this round so far". The footer states the ending ("First to
20 points" / "Round 6 of 10") and the tie-break order.

**A big table opens trimmed**: from 30 players, the top 20, then a row of dots and your own row
with two either side, and "Show all N players". The home screen shows only the top 5 and the
dashboard card only your position, so neither grows with the competition. The data is one query
of players × rounds - a hundred players over a 38-round season is under 4,000 rows.

### 8.4 Pages

- `/game/[id]/page.tsx` branches **once**, at the top, to an LMS home or a Matchday home
  component.
- Matchday pages: `/game/[id]/coupon` (the cards, §8.2) and `/game/[id]/table`.
- LMS player pages (`pick`, `standings`, `player-results`) redirect to the game home when opened
  on a Matchday competition.
- Shared organiser pages (`players`, `settings`) stay shared, minus the LMS-only fields: lives,
  re-buys, no-team-twice.
- `promote` branches at the top (2026-12-01): Matchday gets `components/matchday/MatchdayPromote.tsx`,
  fed by `get-matchday-promote-data`, its messages written by `lib/matchdayMessages.ts` -
  invitation, prediction reminder, round results (best score, top five, anything still to play)
  and final table (a shared win names every winner). Then the join QR, and the invitation and
  matches images in Matchday's words (`gameType` on both `/api/generate-*-image` routes). The LMS
  page is unchanged. `/game/[id]/round` shows the organiser a read-only
  Matchday view; there is nothing for them to enter.

### 8.5 Design system

Built to `docs/design-system.md` like every game screen. The pools coupon fits Matchday better
than LMS: a real coupon was a row per match. Whether Matchday gets its own paper tint (pools
companies printed on different coloured stock) is a design-system decision. If it is taken, it is
**written into `design-system.md` before any screen uses it**. Open, §11.


### 8.6 Other players' predictions (2026-11-22)

**Hidden until the round locks, then open to everyone in the competition**, players and the
organiser alike, for that round and every earlier one. The same rule as LMS picks. View only.

One route, `get-round-predictions`: every member's prediction on every match of one locked round.
Asked for an unlocked round it refuses with `FORBIDDEN`, and with no round named it gives the
latest locked one. Display names only, never emails. Two screens read it:

- **On each card**, once the round is locked: "Forest 3 · Chelsea 7 · not predicted 2", with
  the names behind a tap. Gameday: as results come in, you see who gained.
- **From the table**, tapping a player: `/game/[id]/table/[userId]`, their predictions round by
  round, each with the result and points, and the round's total. How the table got its shape.

Every member is listed, including one who predicted nothing, so "not predicted" is a real count
and not a missing row.

The names are trimmed, the counts never are (2026-11-27): each column shows 8 names, always
including your own, then "and N more" to open the rest. The largest competition has 70 members,
and the count line already tells how a match split; the names are for spotting a few people.

Tested 2026-11-22 on Matchday 2027 (283), one player, round 1 locked with 6 of 10 settled: the
counts and names on the cards, Won / Lost per side, a name through to the player page ("In play"
on the unsettled four, "+8 so far"). The refusal of an open round was checked by running the
route's round query against one, not through the screens: no open Matchday round existed.
**Not seen yet with more than one player.**

---

## 9. Emails, notifications, bots, admin

- **Every competition email service** composes `isLmsSql()` into its candidate query, alongside
  `notArchivedSql()` and `notOptedOutSql()`, because their copy is LMS copy. That includes
  `welcome`, which is `services/joinComp.js` — a welcome **to a competition**, not to the
  platform. The two left unguarded are `join_lms` (platform-wide, no competition) and
  `join_blocked` (about places, not a game). The unwired `shareReminder.js` and
  `gameStartReminder.js` are guarded too, so re-wiring either cannot leak. **The exception is the
  pick reminder (§9.1)**, which covers both games, each half with its own guard.
- **Push notifications** (2026-11-27): a push goes with an email, built from its data, and only
  when that email is sent (`docs/mobile-notifications.md` §1). The pick reminder, Round Over and
  Game complete carry one, so a Matchday player with the app gets each in Matchday's words — the
  email's subject and opening line.
  The old LMS-only queue and its guard were removed.
- **Bots**: LMS only. `loadBotCompetition` in `services/botPool.js` refuses any other game with
  `COMPETITION_NOT_ELIGIBLE`, which covers all five bot routes at once.
- **Admin, Competitions screen**: a game column and a filter. The counts (`get-admin-stats`,
  Active people, Organisers) include both games. They are about customers, not games.
- **Admin, Results**: unchanged apart from the row report (§5.1).

### 9.1 Player emails are per person, not per competition (2026-11-26)

Both games run on the same gameweek, so a player in two competitions has two deadlines and two
results in the same few hours. Sent as separate emails, the second is killed by the 48-hour quiet
period (`services/emailQuiet.js`) **every week** - already true of a player in two LMS
competitions, whose second reminder died in the same run. Ranking the games against each other
does not fix that; it only chooses which game loses. So a player email that recurs each gameweek
is **one email per person, listing every competition** where there is something to say:

- **One finder per game**, each with its own game guard (`isLmsSql` / `isMatchdaySql`), returning
  items (person, competition, round, game). The service groups them by person; the earliest
  deadline is the lead, and its competition and round are what the shared admin code reads.
- **One section per game** in the template, in that game's own words. A third game is a finder
  and a section.
- **One competition gets the full section; more than one get a line each** (game, competition,
  "Pick by …" / "Predict by …", linked to its page) and an **Open LMS Local** button to the
  dashboard. No fixture lists then: someone in five competitions would get fifty lines of
  matches the app shows better. The email stays the same size however many there are.
- **The subject**: one competition keeps that game's subject (`Pick by …` / `Predict by …`). More
  than one is game-neutral and leads with the earliest deadline: `Before Sat 11:30 — 2
  competitions need you`. This is the one place §2's "never share words" is met by neutral words
  rather than the game's own.
- **One `email_queue` row per competition**, so the once-per-round guard, skip rows and history
  stay per competition. The lead row carries the template; the others are written `bundled`
  (`template_data.bundled_into` = the lead's id), never `pending`, so `routes/send-email.js`
  cannot send them a second time; the sweep then gives them all the one send's outcome.
- **A person with one LMS competition gets exactly the email they got before** - verified
  byte-identical on 2026-11-26.
- **Scope picks who, not what.** The admin screen's competition filter selects the people with
  something due there, but each email still lists all of theirs.

**Built: the pick reminder** (`pick_reminder`, `services/pickReminder.js`). Matchday's rule is
"**no prediction at all** this round": a player who predicted some matches and left the rest has
made a choice, and skipping costs nothing but points (§1). Same 30-hour window and cron line as
LMS. Tested 2026-11-26 on TEST LMS (287) and TEST Matchday (288).

**Built: Round Over** (`results`, `services/roundOver.js`, 2026-11-26). One results push settles
both games at once, so the collision is certain there. Matchday's readiness is LMS's, clause for
clause (last round fully processed, next round staged and not locked, recent, once per player per
round). Its recipients are the members, minus anyone who has already predicted in the next round;
no organiser exemption, since Matchday's copy has no organiser block. One competition in full:
the player's round ("You scored 4 points in Round 1: 1 right and 1 draw from 4 predictions"),
their place and the top five of the table, then the next round and its matches. More than one: a
line each (LMS "Arsenal won: through", Matchday "Round 1: +4 · 1st of 3", and the next deadline)
and the dashboard button. The grouping and the queue rows are shared with the pick reminder in
`services/emailBundle.js`. Tested on TEST Matchday (288).

**Built: Game complete** (`game_complete`, `services/gameComplete.js`, 2026-11-26). A Matchday
game's last round leaves no next round, so Round Over does not qualify and this is its ending.
Every member, once ever, within the same window as LMS (counted from the last result processed).
The outcome is the table (§4.2): position 1 wins, and a tie there is a **shared win that names
every winner** ("Jo and Sam share the win") - unlike LMS, whose draw names nobody. The player's
own finish ("You finished 2nd of 3, on 7 points") and the top five of the final table, with them
added if lower. **One email per competition**, not per person: a competition finishes once.
Tested on TEST Matchday (288), played to the end of its 4 rounds.

Welcome and Game complete stay per competition: they follow one-off events that rarely land
within 48 hours of each other.

**Built: Welcome** (`welcome`, `services/joinComp.js`, 2026-11-26). LMS's rules, with "not yet
picked" read as "no prediction yet". Its copy explains the game - predict the winner of each
match, 3 for right, 1 for an away draw (§1.4), a skipped match costs nothing, most points after N rounds - since
Matchday is new to every player. One email per membership.

**Organiser emails** (2026-11-26). Each stays **one email per competition** - an organiser's
competitions are separate group chats.

| Email | For Matchday |
|---|---|
| Created comp, Empty comp | Both games; the copy is game-neutral (Created comp swaps "their pick" for "their predictions") |
| Round report (`organiser_round`), Nudge (`organiser_nudge`) | Own finder and template. "Still to pick" is **no prediction at all this round**, the pick reminder's rule. The report's summary is the last round's best score and the top of the table. No guest section (§6). Both kept, chosen per week, as for LMS |
| Hint: personal names | Both games (`matchday: true` in `services/hints.js`) |
| Hint: promote | **Both games** since 2026-12-01 (`matchday: true` in `services/hints.js`), once Matchday had its own Promote page (§8.4). The copy names no game |
| Hint: result mid-round, Fixture / Result reminder | Not applicable: organiser-entered results only, and Matchday is always the fixture service |
| Join blocked | Already game-neutral |

---

## 10. Build order

0. **This doc**, agreed. Plus the design-system decision in §8.5 if a tint is wanted.
1. **Guardrails, with no visible change. Built 2026-11-22.** The `game_type` column (migration
   `db/migrations/2026-11-22-competition-game-type.sql`, **applied** — all 50 rows `'lms'`),
   `services/gameType.js`, the CORS header, `isLmsSql()` in every email service, the bot and LMS
   route refusals (§7.3, plus `buy-player-back-in`, `organizer-set-result` and
   `organizer-add-fixtures`), the notification guard, and the dashboard and join filters.
   `push-results-to-competition` refused a non-LMS competition until phase 2's dispatch.
   **The web does not send `X-Game-Types` yet**: it starts when `'matchday'` joins
   `GAME_TYPES_SHOWN` in phase 3, and **the server must be live before that web deploy** — the
   header fails every preflight against a server without it in CORS `allowedHeaders`. (It was
   sent as `lms` at first; withdrawn the same day, since it changed nothing and made the first
   deploy order-sensitive.)
2. **Server. Built 2026-11-22.** Migration `db/migrations/2026-11-22-matchday-prediction.sql`
   (**applied**): `end_rule` / `end_value` and the `prediction` table, its foreign keys NO
   ACTION. `services/matchdayTable.js` (totals, floor, tie-break; `rankTable` is pure) and
   `services/matchdayScoring.js` (settling, completion). The push branches after its claim, so a
   Matchday competition finishes like any other and no longer holds the gameweek close open.
   Routes: `set-prediction`, `clear-prediction` (tapping a predicted team again; idempotent),
   `get-predictions` (the coupon) and `get-matchday-table`. `create-competition` takes
   `game_type`, `end_rule`, `end_value`, and refuses Matchday without the fixture service.
   Predictions are deleted wherever picks are (both competition deletes, reset, remove-player,
   leaving before the start, account deletion), and cleared and re-pointed by team in the
   calendar reconcile — the later prediction wins when two predicted teams are re-keyed into one
   fixture. The admin Results row reports "N predictions settled · X leads on 34".
   **Tested** end to end on test competitions under organiser 50, through the real routes and
   the real results push, with `scripts/sandbox-round.js` supplying rounds and results (see
   `lmslocal-server/db/README.md`): predictions made, changed, cleared, refused after lock and after
   the game ended; a partial push showing a provisional total floored at 0; a round crossing
   the target mid-round and completing only when settled; the rounds ending; reset, both
   deletes, remove-player and leaving with predictions in place; the reconcile SQL in a
   rolled-back transaction; and LMS through the changed push (a lost pick, a missed pick).
   **Not tested:** account deletion (reviewed only), and a real Stage push into a Matchday
   competition — the push path is game-agnostic and unchanged.
   **Not yet:** the dashboard's Matchday fields (position, total, "7 of 10 predicted") — with
   the dashboard card in phase 3.
3. **Web. Built 2026-11-22.**
   - **Create wizard**: "Which game?" is step 1 of 4, with no default. Matchday drops lives and
     the fixture-service choice (always on) and asks "How it ends" (default first to 100;
     10 if rounds). It refuses a league we don't supply matches for at the details step.
   - **Join page**: a "Game" row on every competition, and for Matchday a line on how it is
     scored and how it ends. `get-competition-by-code` now returns `game_type` / `end_rule` /
     `end_value`.
   - **Dashboard card**: the game's name above every competition's name. Matchday shows
     "4th of 12 · 23 pts", then "Fill in your coupon by …" / "7 of 10 predicted · locks …" /
     "Matches in play", and the winner or a shared win. `get-user-dashboard` adds a `matchday`
     block per competition from `getMatchdayTables` (one query however many competitions).
   - **`/game/[id]`** branches once, in a wrapper default export, to
     `components/matchday/MatchdayHome.tsx`; the LMS screen is otherwise untouched.
   - **`/game/[id]/coupon`**: the card deck (Home / Away / Skip buttons; swipe and arrow keys as
     shortcuts) and the coupon. The deck opens by itself only when nothing is predicted.
   - **`/game/[id]/table`**.
   - **Redirects**: pick and player-results → coupon, standings → table
     (`hooks/useMatchdayRedirect.ts`).
   - **Settings**: the ending is editable until round 1 locks (`update-competition` takes
     `end_rule` / `end_value`; `endingProblem` in `matchdayScoring.js` is the one validation for
     create and update). Lives are hidden, and the reset/delete wording follows the game.
   - **Players page**: no lives, Set pick, Mark as out or Bring back in.
   - **`StartDateChooser`** takes `gameType` for its one sentence.
   - The game names, the scoring line and the ending wording live in `src/lib/games.ts`.
     Renaming the game is a change there.

   Fixed on the way: settings decided "started" from a missing invite code, which no longer
   happens, so **every save on a started competition failed** with COMPETITION_STARTED, even one
   that only changed the description. It now uses `joiningOpen` from `roundState.ts`. The create
   wizard's error also showed only on the details step, behind the Back button; it now shows on
   review, where the submit is.

   **Revised 2026-11-22, the same evening**, after the first look: endings are rounds only
   (§1.3); the deck and the coupon became one strip of cards (§8.2); the dashboard card says made /
   not made and drops the round number (§8.1); W/D/L on the table and the Won/Lost word on a card
   are read from the result, not from the points, so changing the scoring cannot mislabel them;
   the co-organiser permissions "Manage results" / "Manage fixtures" are hidden on Matchday and
   on every fixture-service competition, keeping any grant already stored. Found while testing:
   the players page showed a Matchday competition as LMS (lives, Set pick, Mark as out) whenever
   it was opened before the dashboard data loaded - `get-competition-players` did not return
   `game_type`; it now returns it and `fixture_service`.
   **Tested** in a browser on test competitions 275 and 281: predicting (saves, moves on, tracker
   turns green), changing, taking back by a second tap (no move), opening on the first match still
   to predict, a sideways scroll moving cards without choosing, a quick Previous after a tap not
   being overridden by the move on, the dashboard card before and after, the table's W/D/L,
   settings saving 6 rounds, the permissions dialog, and the app's join refusal quoting the code.
   **Not tested:** a real finger on a phone.

   **Tested** in a browser against a local server: dashboard, home, deck, coupon (change and
   skip), a partial push and a settled round, table, the wizard to review, join page signed out,
   settings, the LMS home, the redirect. **Not tested:** swiping with a real finger (the deck's
   buttons and arrow keys were), and `next build` (it would have overwritten a dev server running
   in the same folder; type-check and lint pass).

   **The invite preview is game-neutral** (2026-11-22): `join/[code]/layout.tsx` and
   `lmslocal-marketing/social/og-join.html` (rebuilt `og-join.png`) name neither game, because
   the preview is static and one link can be to either. The page names the game on opening.

   **The invitation message is per game** (2026-12-01): `buildInviteMessage` in
   `lmslocal-web/src/lib/templates.ts` (`MATCHDAY_INVITATION`) and `lmslocal-flutter/lib/core/game/
   invite.dart`, with the share sheet's subject. Until then a Matchday invitation said "Last Man
   Standing" and gave the LMS rules.

   **The Promote page is per game** (2026-12-01), §8.4.

   **Open, checked 2026-12-01:** `/leaflet/[competitionId]` prints the LMS rules - left, as a
   leaflet is a manual extra. The manual `load-competition-announcement` blast says "a new Last
   Man Standing competition".
4. **Admin.** Game column and filter on the Competitions screen. (The push row report went in
   with phase 2.)
5. **Matchday emails** (§9.1: the pick reminder built 2026-11-26, Round Over next). Then the app, by sending `X-Game-Types` from a new version. **Everything
   the app needs to know is in `docs/matchday-app.md`** (2026-11-22): the header switch, where the
   app branches, the routes, and each screen as built and agreed on the web. **App built
   2026-11-23**, not yet released; what was tested is at the top of that doc.

---

## 11. Open questions

| Question | Notes |
|---|---|
| The name | "Matchday" is a working name. Common football word: fine inside LMS Local, hard to own on its own. Alternatives raised: The Coupon, Full Card, Every Match |
| Keeping the table competitive | §1.3 — deferred to after version 1 |
| A paper tint for Matchday's own screens | §8.5. Decided for the dashboard card only (`buff`, §8.1); whether the coupon, table and home take it too is still open. An icon per game was also suggested |
| Postponed matches, both games | §5.4 — fixed by hand until built properly, after version 1 |
| Matchday emails | Which emails, and their rules — after launch |
