# Matchday Party — the party game

A third way to play, for one evening in one room. Friends or family predict the winners of
made-up football matches on their phones, one match at a time; when everyone has chosen, the match
plays out on the TV and the scores come in. Points go on a table, and after 2, 3 or 4 rounds the
most points wins. Fast, free, and played for fun.

**Status, 2026-11-30: built and in preview** (only `PARTY_PREVIEW_HOST_IDS` can host, §7). Rebuilt on
2026-11-30 around made-up teams (§2, §4) and one match at a time (§5): with real clubs, hidden ratings
and a coupon of six, no amount of studying the card changed a player's chances. The decisions marked
*(decided)* came from Andreas. §10 lists what is still open. "Matchday Party" is a working name.

This doc is the contract, as `docs/matchday.md` is for Matchday: answer a new scenario here first,
then change the code to match. Keep section numbers stable once code cites them.

---

## 1. What it is, and what it is not

| | Matchday | Matchday Party |
|---|---|---|
| Played | Over weeks, on real gameweeks | One sitting, in one room, ~30–60 minutes |
| Fixtures | Real fixtures, real results | **Made-up teams, made-up fixtures, simulated results** *(2026-11-30; real Premier League clubs until then)* |
| Who runs it | An organiser, through a competition | A **host**, who sets up a room and drives it *(decided)* |
| Players | LMSLocal accounts | **A name typed on a phone. No account** |
| Screens | Phone or web | Phones to predict, **one shared screen** (the TV) for everyone to watch |
| Cost | One player, one place | **Free, with no limits** *(decided)* |
| Money | The organiser's business, off-platform | **None, ever** — see §8 |

It is **not a competition**: no `competition` row, no `game_type`, no fixture service, no calendar,
no billing places, no emails, no bots. It borrows Matchday's scoring and vocabulary and nothing
else, so neither game can break the other.

**Think of it as an enhanced paper game** *(Andreas, 2026-11-24)*: the kind a family plays in the
front room, with the phones doing the scoring and the TV doing the drama. When a choice comes up,
take the simpler one.

**Why build it.** It is the one product that reaches people who are not organising anything — a
family at Christmas. Someone in that room may run the work competition in January. The game is
free and the host needs an account *(decided)*, which is how it pays its way.

---

## 2. The rules

| Rule | Decision |
|---|---|
| Teams | **Twelve made-up teams, the same twelve every game** *(2026-11-30, replacing 12 drawn at random from the 20 Premier League clubs)*. Six matches need twelve, and a fixed cast becomes familiar: a family learns that Wobbleton score loads and let in loads, and a child can have a favourite that is always playing. Each has a short made-up name, a **shirt** (two colours and a pattern, §8) and an **attack and a defence out of five**, its character, fixed. Every evening still differs: new form from the warm-up (§4.3), new draws, home and away. The code picks twelve from however many are active, so more teams can be added later without a rebuild |
| A round | **6 fixtures: the twelve teams, each playing once** *(2026-11-27)*, drawn at random when the round opens, then **shown, predicted and played one at a time** *(2026-11-30, §5)*. Every team plays every round, which is what keeps form moving |
| What a player does | For the match on screen, predicts the **home team or the away team to win** *(decided: winners only)*. A draw cannot be predicted, as in Matchday. Tapping a team sends it |
| Players | **Always six seats** *(2026-11-25)*. A person takes a seat. **Every seat still empty when the host presses Start becomes a computer player, and not before** *(2026-11-29; they used to be seated when the room was created, so the lobby showed six names and the host could not tell who had joined)*. A computer player has an ordinary name, plays like anyone, and is **marked as a computer on every screen** *(2026-11-29)*. The room is full when six people are in. Computer players predict all six as each round opens (nobody sees them until each match kicks off), leaning to the side with more dots with enough chance to disagree. **Each reads form its own way** *(2026-11-30)*: not at all, half, or fully, fixed by its seat, so the crowd mixes "goes by the dots" and "goes by the form"; computers that all ignored form were too easy to beat by following it. Most bank the match they feel surest of |
| Picking | **A winner in every match**: no blanks *(2026-11-25)* |
| Scoring | *(2026-11-30)* **Football's own: your team wins 3, a loss 0, and a draw 1 if your team was away (0 at home).** *(Draw for the away team only since 2026-12-03, as Matchday — `docs/matchday.md` §1.4: a draw for everyone moved nobody. Until then a draw was 1 whichever side.)* Nothing doubles it. Worked out on the server only (`pointsFor`); the screens are sent each match's points. *(Replaced the same day: 3 + 1 per player on the other side, and from 2026-11-25 the 1 per player alone with a draw point for the smaller side. Paying bravery made sense while nothing else told the predictions apart; now the form does, and a whole room right together scored nothing, which felt wrong.)* |
| The banker | **Removed** *(2026-11-30)*: no star on the card, no doubling, no tag on the TV, nothing in the rules. `mdparty_prediction.is_banker` and `mdparty_submission.banker_fixture_id` stay in the database, never written or read, so a room played before scores without it. What it was: once a round, **required** *(2026-11-27)*: **doubles what its prediction scores.** No penalty *(2026-11-25; it was +6 / −3)*. **A star beside each team on the match's card: tap the team to predict it, tap its star to predict it as the banker** *(2026-11-30)*. One tap either way: a banker switch set before tapping the team left players unsure of the order, and before that it was a screen of its own after the six cards. The later matches are not shown in advance, so it is "this one, or wait?". Not used by the round's last match, it is on that one already. The TV gives it a tag of its own on its team's row, solid red while the team is not winning |
| ~~The brave few, on their own, the crowd~~ | *(Tried on 2026-11-25 and replaced the same day by the scoring above, which rewards the smaller side without them.)* |
| Length | **2, 3 or 4 rounds**, chosen by the host at setup *(2026-11-27, with shorter rounds; was 1, 2 or 3 from 2026-11-25, and 4, 6 or 8 before that)* |
| Locking | **Each match kicks off by itself when the last person has predicted it** *(2026-11-30)*: "Kick-off in 3" on every screen, then the match. Until 2026-11-30 the host kicked off a whole coupon, because a coupon locking itself started the reveal before the room was ready; with one match on screen the room is already watching. The host's phone keeps **Kick off without them** for anyone dawdling; who they are is on the TV and every phone, and they score 0 on that match. **Sent is final** *(2026-11-29)*: a player who has predicted waits on the preview - their prediction, who is still to predict |
| Results | Simulated by the engine (§4) **at each kick-off**, never earlier, so nothing can be found out in advance |
| The reveal | Each match plays on the TV and every phone as it kicks off (§6); after the round's last match, the league |
| What players see | **Each team's shirt, attack and defence out of five, its form (last five results, from the first match: §4.3), and which side is at home** *(2026-11-30, replacing "names, and form from round 2")*. All of it is what the engine plays with; nothing is hidden. No numbers beyond the dots, no odds (§8) |
| Tie-break | Matchday's: points, then most winning predictions, then most predictions made. Still level, shared |
| Phones | **Every player needs their own phone** *(decided)*. There is no pass-the-phone mode |

---

## 3. Roles and screens

Three views, all in the web app. No new app is needed: phones use the browser, and the TV is any
browser — a laptop on HDMI, a smart TV's browser, or a Chrome tab cast to the TV.

| View | Who | What it does |
|---|---|---|
| **TV** | Everyone watches; nobody touches it | Lobby with the room code and a QR code → "who has chosen" while a round is open → the vidiprinter → the table → the final podium. **Read-only**, so it can run on any device and can be refreshed without losing anything |
| **Player phone** | Each player | Join (§5.1) → predict the 6 fixtures → wait → see their own round score |
| **Host controls** | The host, on their own phone | Everything a player does, plus: the seats, the join QR and an invite link in the lobby *(2026-11-29, so a game without a TV needs no typing)*, start the game, lock the round now, start the reveal, next round, remove a player, end the game |

**The TV is optional** *(2026-11-29)*. Everything a player needs is on their phone, the reveal
included (§6), and the host's phone carries the QR code. A TV adds the shared screen, not a step.

**One person is always in charge** *(decided)*: the host. The host is also a player. If the host's
phone dies, the game waits; nothing advances without them (§10, question 6).

---

## 4. The match engine

Agreed 2026-11-24, built as `services/mdPartyEngine.js` and tuned with
`scripts/mdparty-engine-sim.js` (no database). The engine is pure: the same seed always gives the
same result. It is a paper game played by the server: dice, windows and a count.

### 4.1 Teams *(2026-11-30, replacing hidden ratings for real clubs)*

Every team has an **attack** and a **defence out of five**: its character, set by us, the same every
game, and shown on its card as dots. Stored in `mdparty_team` (§7). The twelve:

| Team | Attack | Defence | | Team | Attack | Defence |
|---|---|---|---|---|---|---|
| Thundermere | 5 | 5 | | Grumbleton | 4 | 3 |
| Kettle City | 5 | 4 | | Drizzleford | 3 | 4 |
| Rocketby | 5 | 3 | | Wobbleton | 5 | 1 |
| Ironbury | 3 | 5 | | Puddlecombe | 3 | 3 |
| Biscuit Town | 4 | 4 | | Snoozeby | 2 | 4 |
| | | | | Fogbottom | 2 | 3 |
| | | | | Little Muddle | 2 | 2 |

**Why nothing is hidden.** Until 2026-11-30 a club's strength was a hidden rating and the W/D/L strip
recorded only luck. Simulated, a player who knew the hidden ratings exactly won no more games than one
who flipped a coin (22% against 21%, five computer players, a fair share 17%). The scoring pays one
point per player on the other side, and the computers already leaned to the stronger club, so what a
player knew was already in the crowd. Judgement has to have something to find. Now it is the form.

### 4.2 A match *(decided; windows from attack and defence since 2026-11-30)*

- A match is **9 blocks of ten minutes**.
- In each block **both teams roll** a number from 0 to 100. A roll inside the team's **window** is a
  goal. Both can score in the same block; a draw is simply level counts.
- A team's window is **11 + 2.5 × (its attack − the other team's defence)**, as a percentage, kept
  between 1 and 30. 5 attack against 1 defence is 21% (about 1.9 goals); 1 against 5 is 1%.
- **Home:** the home side adds **½** to its attack and to its defence.
- **Form** (§4.3) adds to both as well.

Measured over 100,000 matches each (`node scripts/mdparty-engine-sim.js`, 2026-11-30):

| Match-up | Home wins | Draw | Away wins | Goals |
|---|---|---|---|---|
| Strongest v weakest (Thundermere v Little Muddle) | 80% | 17% | 3% | 2.0 |
| Weakest v strongest (Little Muddle v Thundermere) | 9% | 23% | 68% | 2.0 |
| All attack v all defence (Wobbleton v Ironbury) | 30% | 28% | 42% | 2.4 |
| Evenly matched (Grumbleton v Drizzleford) | 40% | 31% | 28% | 2.0 |
| Strongest on five defeats v weakest on five wins | 54% | 29% | 17% | 2.0 |

Over whole games: about **2.1 goals a match**, home 42% / draw 28% / away 30%, the side with more dots
(home counted as one) wins 52% and loses 21%. That is much as the real-club engine had it (49% / 22%).
The common scorelines are 1–0, 1–1, 2–0 and 2–1.

### 4.3 Form, and the warm-up *(2026-11-30, replacing the league-position bonus)*

- **Form is a team's last five results**, shown as W / D / L.
- **Every win in it adds 0.2 to the team's attack and to its defence; every defeat takes 0.2 off.**
  Draws count nothing. Five wins in a row is a whole extra dot on each; five defeats cost one.
- **The warm-up.** When the host presses Start, five rounds are played among the twelve before
  round 1, drawn and played like real rounds, form building as they go. Nobody predicts or watches
  them; they are stored as rounds −4 to 0. Every team has a last five on the very first card, and form
  counts from the first match. Each match played tonight then pushes the oldest result off.
- Each team plays once a round, so its form is the same for every match of the round.

Why it works, simulated (20,000 three-round games, one player against five computer players, a fair
share 17%, with the scoring of §2): flipping a coin wins 8%, always going with more dots 50%, always
going with the better form 42%, weighing everything perfectly 57%. Reading the card is the game: it counts
for more under this scoring than under any other tried. The cost, chosen knowingly: going against the
room never pays more than going with it, and when everyone agrees on a match nobody moves, so the
league separates on the matches people read differently. (Paying 1 per player on
the other side, until 2026-11-30: coin 16%, dots 23%, form 31%, perfect 34%.) A short game still allows a story: the strongest team finishes in the bottom half 20% of
two-round games, 15% of three, 13% of four.

### 4.4 Goal times

A goal's minute is a random minute inside the block it was scored in. That is what the vidiprinter
plays (§6).

### 4.5 Two steps, two seeds

- **When the game starts**, the engine picks its twelve teams (`pickTeams`, seeded from the room id, so nothing is stored; with twelve in the pool, all of them) and plays the warm-up (§4.3) with a seed of its own.
- **When a round opens**, the engine draws the fixtures: the twelve paired at random, home side
  at random. The draw seed is stored with the round.
- **When each match kicks off**, and never before, the engine plays it with a fresh seed, stored on
  the fixture (`mdparty_fixture.play_seed`). No result exists while it can still be predicted.
- Every result can be played again from its seed to check it.

---

## 5. A game, start to finish

1. **Host creates a room**, signed in to a free LMSLocal account *(decided)*, and chooses 2, 3 or 4 rounds. The host's
   phone (and the TV, if there is one) shows the six seats, the room code and a QR code.
2. **Players join** (§5.1): scan the QR, open the invite link, or type the code; then a name. Each
   takes the next seat, on every screen at once.
3. **Host starts the game.** Every empty seat becomes a computer player, the game's twelve teams are
   picked and round 1's fixtures are drawn.
4. **One match at a time** *(2026-11-30)*: the match's preview fills the TV (both teams' shirts, attack,
   defence and form, and who is still to predict it) and every phone shows its card. The room studies
   and argues over the same match; that is the party.
5. **It kicks off by itself** when the last person has predicted it ("Kick-off in 3"), or when the host
   kicks off without them. The engine plays it at that moment (§4).
6. **The match plays** on the TV and every phone (§6), and the players' league moves at full time.
   When it has finished, the next match's preview appears: back to step 4, six times.
7. **After the round's last match** the league takes the screen, on the TV and every phone.
8. **The host presses Next round** (or Show the champion): the next round's first match opens
   everywhere. Repeat from step 4.
9. After the last round, **the final table** and a winner.

Room states, in order: `lobby → open → revealing → (open … ) → finished`. `open` is a round in play,
its matches predicted and played one by one; `revealing` starts when its last match kicks off. Which
match is on screen is not stored: it is the first not kicked off, once the one before it has finished
playing (`locked_at` + the match's length, §6). `table` is from an older flow. Only the host moves a room from
one state to the next. The host can end the game from any state.

### 5.1 Joining *(2026-11-29)*

The players are not technical, and some are in the room while others are elsewhere. So joining is
**seen, not read**: the six seats are the picture on every screen, and words are a caption to it.

| Who | What they see | Presses |
|---|---|---|
| In the room | Scan the QR on the TV or the host's phone → the game's seats, the next free one drawn as theirs → type a name → **Join** | One, after the name |
| Elsewhere | The host taps **Send invite link** (the phone's share sheet: WhatsApp, Messages; the link is copied where there is none) → tap the link → the same | The same |
| No link | `lmslocal.co.uk/mdparty` → type the code; the fifth letter looks the game up, no button | The same |

- **The seats come first, before any typing.** A phone with a code reads the game (the TV's read,
  no token) and draws its six seats: names in the taken ones, dashed outlines for the free ones.
  The seats refresh as people join.
- **Full, started or finished: a stamp, not a form.** The seats are drawn as they are, a red stamp
  goes across them (**Full**, **Kicked off**, **Finished**) and nothing is asked for. Someone who
  scans too late sees it before typing a thing. On the TV, a full lobby takes the code and QR away.
- **The host sees who is in before committing to computers.** The lobby is the seats; under them
  Start is drawn as what it will do: a person for each person in, a computer for each empty seat
  ("4 people + 2 computer"). One press, no confirmation: the picture is the confirmation.
- **The host can take a person out of a seat** in the lobby (a second phone, a wrong name); the seat
  is free again.
- **A phone taken out** of the game, or holding an old game when a new QR is scanned, goes to the
  seats of the game in the link.
- **The hosting panel is not shown** to a phone that arrived with a code: it is a player's screen.

The pieces are `components/mdparty/Seats.tsx` (`SeatBoard`, `SeatStrip`, and `CpuMark`, the
computer player's mark used on every screen).
---

## 6. The vidiprinter

The moment the game exists for. **One match at a time** (decided 2026-11-24). Ten matches playing out
at once was a wall of numbers: nobody can follow ten scores in fifty seconds, or tell whom to watch.
So the round is revealed match by match, like a results show reading the scores out.

**Since 2026-11-30 each match is predicted on its own too** (§5): its preview on the TV while the room
predicts it (`TeamCard.tsx`, `MatchPreview`; the phone has `PickCard`), then it kicks off and plays
as below, then the next. A choice pays off half a minute after it is made, the TV is the room's study
during the choosing, and a player can see the league before each match and decide to be brave.

**Each match, about 21½ seconds** (`lib/mdpartyReveal.ts`), after a 3-second kick-off countdown before
every match *(2026-11-30; it was 4 seconds once a round)*, so 26 seconds from kick-off to the next
match's preview; the server mirrors that length to know when the next match takes predictions *(slowed from 15 seconds a match on 2026-11-25: it felt frantic; full time then held longer, to take in the result and the league moving)*:

| Part | Time | The TV | The phone |
|---|---|---|---|
| Intro | 4.5 s | The fixture, large, and who in the room predicted each side | "You predicted Hull", or that they left it blank |
| First half | 5.5 s | The clock over a scoreboard: each team on its own full-width row with its goals at the end and its predictors under it, the scoring team's number turning red, with a chime | The score, and Winning / Drawing / Losing for them |
| Half time | 2 s | A pause, the score held *(added 2026-11-25)* | The same |
| Second half | 5.5 s | As the first | As the first |
| Result | 5.5 s | Full time, and the league moving. No list of who scored what: it was gone before it could be read, and the league says it (2026-11-25) | Won / Drew / Lost and the points |

**The stakes, before the result** *(2026-11-25; taken off both screens the same day: "no longer show potential points while playing")*. "Got to know what we are hoping for": from the
intro on, the TV tags each side with what its backers get if it wins (WIN +3, BRAVE FEW · WIN +5,
ON THEIR OWN · WIN +6), a banker's tag says "+6 or −3", and a line under the board gives the brave few's draw (+2) when there is a brave side. The ordinary draw (+1 each) is the same every time, so it is not shown.
Each phone shows three boxes for the player's team - WIN, DRAW, LOSE with the points for each - and
fills in the one that applies as it stands. All of it comes from the scoring rule itself
(`stakesFor`), so it cannot disagree with what the match pays. The intro is 4.5 s to read it.

**The players' league moves after every match** *(2026-11-25)*. Following one's own round points was
the thing that got lost, so the TV shows the league beside the match: at each full time the points go
on, names slide up or down, and arrows show who rose or fell. The phones show the same league
*(2026-11-27; they had one line of their own, "You're 2nd ▲1 · +7 this round")*. It is worked out the same way on every screen (`liveStandings`):
points from earlier rounds plus the matches revealed so far, **each match's points as the server sent
them** *(2026-11-30: the screens kept a copy of the scoring, and a website deployed without its server
added one rule's points to the other's total)*.

**It moved on every goal, too** *(2026-11-25; switched off the same day, and the code removed on 2026-11-30: what a match would pay if it ended now is scoring, which only the server does)*. During a match the league is ordered as it stands, the
match being played included, and **the numbers shown are those same figures**: a total of 51 with a
small faded "live +3" beside it, never "48 +3". Showing the banked figure with the live part apart
put a player on 48 above one on 50, which read as the wrong order. At full time the tag goes and the
figure stays if the result holds; the "this round" column works the same way. Three rules keep it readable: nothing moves at 0–0
(the live part counts only once the match has a goal, so the league does not lurch at every kick-off;
a 0–0 gets its point at full time); the live part is always shown apart from the banked points; and
the ▲ / ▼ arrows appear only on a settled result. The phone adds "(live)" to its line while it is.

**Taken out** *(2026-11-25)*: the teleprinter lines under the score and, on the TV, the teams' league.
Both added numbers without adding anything for the room. The teams' league stays on the phones'
tables screen. **No list of finished results** either, during the reveal or after it, and no results
cards on the phone afterwards: nobody looked back at them. The league is what is watched.

**The league has a "this round" column** beside the total, because the rivalry in the room is who is
having the better round ("I want to beat Sam"). **When all the results are in**, the match card goes
and the league takes the whole TV: position, name, the arrows, this round, total.

**One clock for the room.** Every screen works out where the reveal is from the moment the round
locked (`round.locked_at`) against the database clock (`server_now`), never from when it loaded. The
TV and every phone show the same match and the same goal together, and a refreshed screen comes back
at the right point. The teleprinter's typing is worked out from the clock as well.

**Who predicted what** (`round.crowd`) is sent only once the round has locked, as in Matchday.

**The TV** (`/mdparty/tv`, `components/mdparty/TvReveal.tsx`, its scoreboard in `MatchBoard.tsx`) is neutral and shared: the match, and the
players' league, which everyone can see. **Sound on the TV only:** a chime as each goal goes in,
synthesised in the browser, with a mute switch remembered on the device. In LMSLocal's
own type and colours, the coupon's paper and ink: **no BBC name, logo or screen design.**

**The phone shows exactly what the TV shows** *(2026-11-27)*: the same component, `TvReveal`, with
`onPhone` only making the scoreboard smaller and keeping it silent. The match and the players' league
are all anyone needs; a personal card beside it made the phone a different screen. No sound on
phones, so the room does not hear six chimes.

**Where each screen is seen** *(2026-11-27)*. `/mdparty/tv` fills a TV, so it is sized to the window
and puts the match and the league side by side. `/mdparty` is a phone's screen wherever it is
opened, the host's laptop included: a narrow column, fixed sizes, the match above the league. Sizing
it to the window gave a laptop the TV's two columns in a column too narrow for them.

**The end of the game** *(2026-11-25)* is made a moment of. The TV fills with **CHAMPION** (or
**JOINT CHAMPIONS**) over the winner's name in the biggest type on the site, their points, confetti in
the coupon's inks and a four-note fanfare, with the final league beneath and the winner's row
picked out (`components/mdparty/Celebration.tsx`). The winner's phone says "You won!" with its own
confetti; everyone else's says where they finished and who won. A game the host ended early gets no
celebration - it was stopped, not won - only who was leading. Reduced motion drops the confetti.

**Moving on.** Once every result is in, each phone shows the league under the player's own result,
and the host's one button is **Next round** (or **Show the champion** after the last), which opens the
next coupon everywhere. There is no skip during the reveal *(2026-11-27)*: every round plays through. The teams' league
is on no screen any more *(2026-11-25)*.

---

## 7. Data and API

Built 2026-11-24 (phase 1): `db/migrations/2026-11-24-matchday-party.sql`, `services/mdParty.js`,
ten routes, `scripts/prune-mdparty-rooms.js`.

**Tables**, all new and all `mdparty_`-prefixed. They reference only `app_user`; nothing that
exists reads them.

| Table | What |
|---|---|
| `mdparty_team` | The teams: the twelve made-up ones active, with attack, defence and shirt (`2026-11-30-mdparty-made-up-teams.sql`); the 20 real clubs kept inactive, so an old room still names its teams. `rating` is only for code from before |
| `mdparty_room` | One game: code, host, state, rounds, current round, `version`, expiry |
| `mdparty_player` | Everyone in the room, host included. A hashed token; `user_id` for the host only |
| `mdparty_round` | A round, with its draw seed and, once locked, its play seed |
| `mdparty_fixture` | Six a round, and six for each warm-up round (rounds −4 to 0). `locked_at` (its kick-off), `play_seed`, goals and goal minutes, null until it kicks off. `home_rating` / `away_rating` now hold the two windows (%), for checking |
| `mdparty_submission` | The coupon of a round played before 2026-11-30. No longer written; its `banker_fixture_id` is never read (§2) |
| `mdparty_prediction` | One row per predicted match; points are derived, never stored. `is_banker` is unused since the banker went (§2) |

Inside a party the foreign keys **cascade**, so deleting a room removes everything under it in one
statement. That is the whole prune script.

**Routes** (POST, HTTP 200, `return_code`):

| Route | Who | What |
|---|---|---|
| `create-mdparty-room` | Host (JWT) | Rounds 2/3/4. Returns the code and the host's player token. Finishes any other unfinished room of the host's. No computer players yet |
| `join-mdparty-room` | Anyone | Code and a name; returns a player token. Lobby only; `ROOM_FULL` at six. Rate limited like the competition join lookup |
| `get-mdparty-state` | TV, phones | The whole room as a screen needs it. `known_version` makes an unchanged poll one read. Its own rate limit (§7.1) |
| `set-mdparty-prediction` | Player token | The match on screen. Sent is final. The last one in kicks the match off (2026-11-30; replaced `set-mdparty-predictions`, the coupon) |
| `start-mdparty-game` | Host | Needs 1 player, so the host can play alone. Seats the computer players, then draws round 1 |
| `kick-off-mdparty-match` | Host | **Kick off without them**: plays the match on screen now (2026-11-30; replaced `lock-mdparty-round`) |
| `show-mdparty-table` | Host | Reveal → tables; after the last round, straight to the finish |
| `next-mdparty-round` | Host | Reveal (or tables) → next round. For a room already on its last round's tables, the finish |
| `remove-mdparty-player` | Host | Not the host. Never locks the round. In the lobby the seat is free again |
| `end-mdparty-game` | Host | Finished from any state; an open round is not played |

**Who is who.** The host's controls need their LMSLocal sign-in. A bad player token answers `PLAYER_NOT_FOUND`, never `UNAUTHORIZED`, because the web client signs a user out on that code. Players hold a random token for
one room, stored hashed, opening nothing else. The TV sends the code alone and can only read.

**In preview:** only `PARTY_PREVIEW_HOST_IDS` (`services/mdParty.js`, organiser 50) can create a
room. Launching is setting it to `null` in a commit of its own.

**Rooms expire** 24 hours after creation. Expired rooms are invisible to every route, and the prune
script deletes them nightly (crontab line in its header).

Room codes are five letters with no I, L, O or U, and no digits, so nothing is misread across a room.

### 7.1 Polling and the rate limits

Every phone and the TV in a room share one home address. The general limit (1,000 requests per 15
minutes per address) would freeze a room of ten devices in about three minutes, so
`get-mdparty-state` is outside it, with its own limit of 1,500 a minute.

---

## 8. Guardrails

- **No money, no prizes, no stakes** in the product or its copy. The result is decided by a
  simulation, so with an entry fee this would be a game of chance in gambling-law terms, unlike Last
  Man Standing. Played for fun it is nothing of the kind. Do not add an entry fee, a pot or a
  prize field.
- **No betting words**, as in `docs/matchday.md` §2: "predict" and "prediction", never "back",
  "bet", "odds" or "stake". Ratings are shown as form, not as odds.
- **Made-up teams only** *(2026-11-30)*. No real club's name, crest or kit, and no name close to
  one. Shirts are ours: two colours and a pattern, drawn flat as if printed, the one place outside
  the two inks (`docs/design-system.md` §2), never on text or buttons. Avoid a real club's best-known
  colours and pattern together.
- **Names are shown on a TV.** Keep them short, and let the host remove a player.
- **Not a recreation of an existing party game.** The phones-plus-TV shape is a genre; the
  game, its look and its words are ours.

---

## 9. Build order

| Phase | What | Visible? |
|---|---|---|
| 0 | **The engine**, as a pure function plus a simulation script. **Built 2026-11-24**; the ratings are still provisional | No |
| 1 | Tables and routes: create, join, state, predict, lock, play round, next round, end. **Built and migrated 2026-11-24**; tested end to end through the routes | No |
| 2 | Player phone screens. **Started 2026-11-24:** `/mdparty` is one plain screen for host and players alike (create or join, coupon, results, both tables, host controls), reached from the create wizard's "Which game?" step. Same engine and routes for 1 to 8 players; playing alone is a room with only the host | Behind a preview flag |
| 3 | TV screens and the vidiprinter | Behind a preview flag |
| 4 | Host controls and the awkward cases: a phone that sleeps, the TV page refreshed mid-game, a player removed, the host disappearing | Behind a preview flag |
| 5 | A public page and the launch, aimed at a search such as "football party game" | Yes |

**Testing alone** needs nothing extra: a room's empty seats are bots (§2), so a host can play a full game of six on their own.

Phase 0 comes first because it decides whether the game is fun. A good engine with plain screens
is a game; a beautiful vidiprinter showing dull results is not.

---

## 10. Open questions

| # | Question | Notes |
|---|---|---|
| 0 | ~~Players in a room~~ | **Decided 2026-11-25: six seats**, filled by people and then computer players (§2, §5.1); was 1 to 8 phones, and 20 before that. A seventh person sees the seats stamped Full. One person is the host alone with five computers; there is no separate solo mode |
| 1 | ~~Does the host need an account?~~ | **Decided 2026-11-24: yes**, a free account; players never need one. It is the reason to build a free game, and it stops anonymous rooms being created in bulk |
| 2 | ~~How many fixtures a round?~~ | **Decided 2026-11-27: 6, from a random 12 of the 20** (was all 10 from 2026-11-24). Every team in the game still plays every round, so form counts (§2) |
| 3 | ~~What do players see before predicting?~~ | **Decided 2026-11-30: shirt, attack and defence out of five, form from the first match, home** (§2, §4). Was names plus in-game form from round 2 |
| 4 | ~~Late joiners~~ | **Decided 2026-11-24: no.** Joining closes when the host starts the game. Keep it simple |
| 5 | **A timer** | Not needed for a room that waits (§2). Possibly a host option later |
| 6 | ~~If the host leaves~~ | **Decided 2026-11-24: the game ends.** No handover |
| 7 | ~~Sound~~ | **Decided 2026-11-24: yes.** A typing sound and a goal chime on the TV, the only device that plays it |
| 8 | **The name** | "Matchday Party" is a working name |
| 9 | ~~Other leagues~~ | **Overtaken 2026-11-30: made-up teams.** More can be added to the pool; the code picks twelve |
| 10 | ~~The app~~ | **Decided 2026-11-24: a game is started from the LMSLocal app or the website**, by a registered player. Whether players' phones use the app, the browser or both is a build question |
