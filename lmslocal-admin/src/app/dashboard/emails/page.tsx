'use client';

/*
=======================================================================================================================================
Admin Emails
=======================================================================================================================================
Purpose: One place to see every email on the outline, preview who it would go to, send it, or mark
         people as dealt with without sending.

THE OUTLINE BELOW IS THE AUTHORITATIVE LIST of what we intend to send. It used to be a copy of
docs/email/email-outline.xlsx, which was deleted 2026-08-19: a spreadsheet nobody opens while
working stops being true, and it made every email a three-place edit. This array took the job
because it is the version somebody actually looks at - it IS the screen, so it cannot drift from
what is displayed.

The server's own list is services/emailCatalog.js, and it answers a different question: not what
we intend to send but what is WIRED. Add an email there and add its row here. A row whose service
is missing renders greyed out and would be refused by the server with UNSUPPORTED_EMAIL_TYPE
rather than half-sent, so this table does not have to police that - and that greyed row is also
how an email that is only planned is meant to look. Sketch it here, build it later.

A CARD PER EMAIL, ADDED AS EACH IS TAKEN UP

Emails are being taken one at a time: rules agreed, numbers looked at properly, backlog dealt
with. Each one that has been through that gets its own card above the table - counted across
EVERY competition, and the only place that offers Send and Mark as sent. Two so far, the two
welcomes.

Setting `focus: true` on an OUTLINE row is all it takes to add the next - and it MOVES the email
rather than copying it: the table below holds only what has not been taken up yet, so it reads as
the to-do list and empties as cards appear. An email is in exactly one place.

What is left in the table stays per competition and preview only, which is deliberate: a screen
offering a platform-wide send on a dozen emails whose rules nobody has been through is exactly
what "I'm being careful for now" rules out.

Cards count ON REQUEST, one card at a time. Every number here is a live query - roughly 25ms each,
but against the whole platform - and the operator comes to this screen for one email. Counting all
of them on mount spends the work before knowing which one is wanted, so a card shows "Not counted
yet" until Count is pressed, and Refresh re-runs only that card. Refresh all on the control bar
does the lot in one press, after which the cards reorder so the emails with people waiting sit at
the top and the ones with nothing to do fall below them.

TEST MODE defaults to on at every page load and is deliberately not persisted. A sticky "off"
surviving a refresh is how the whole user base gets mailed by accident. In test mode the server
sends exactly one copy to the test address and queues nothing; see routes/admin/send-emails.js
for why queuing during a test would break the real send that follows.
=======================================================================================================================================
*/

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowPathIcon,
  BeakerIcon,
  CheckCircleIcon,
  DevicePhoneMobileIcon,
  ExclamationTriangleIcon,
  EyeIcon,
  MegaphoneIcon,
  PaperAirplaneIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import AdminHeader from '@/components/AdminHeader';
import {
  adminApi,
  getToken,
  apiBaseUrl,
  AdminCompetition,
  EmailCount,
  EmailHistoryResponse,
  EmailVolumeResponse,
  EmailRecipient,
  PreviewEmailResponse,
} from '@/lib/api';

// ======================================================================================
// The outline
// ======================================================================================

/* Below this many sends left, the figure turns amber - enough headroom to notice before a backlog
   of forty-odd runs out halfway through. Not a server rule: purely how the number is coloured. */
const LOW_ALLOWANCE = 25;

type Consumer = 'Player' | 'Organiser' | 'All';
// The outline has exactly two sections since 2026-08-11, and they are also the two unsubscribe
// groups. Welcome and Tips were folded into Info.
type Section = 'Game' | 'Info';

interface OutlineEmail {
  /** Matches email_queue.email_type once built. */
  key: string;
  consumer: Consumer;
  section: Section;
  /** The EMAIL column from the outline, verbatim. */
  name: string;
  /** Whether recipients depend on the selected competition. */
  scoped: boolean;
  /**
   * Marked Y in the outline's MOBILE NOTIFICATION column: this email should carry a push to the app.
   * A plan, not a switch. Whether one is actually WIRED is the server's catalog (`push` on the
   * entry in services/emailCatalog.js) - pick_reminder only, since 2026-11-27 - and the card and
   * panel find that out from the counts, which carry `with_app` / `app_count` only when it is.
   */
  push?: boolean;
  note?: string;
  /**
   * Gets its own card above the table: counted across every competition, with send and
   * mark-as-sent. An email earns a card once its rules and its backlog have actually been gone
   * through - the table row alone is per-competition and preview-only.
   */
  focus?: boolean;
  /** Shown on the card only. What this email is, in a sentence. */
  blurb?: string;
  /**
   * Send order, 1 first. The 48-hour quiet period gives each person one email per 48 hours, so
   * whichever reaches them first is the one they get - order decides who gets what. Agreed
   * 2026-10-23, on two rules: an email goes ahead of one whose job it also does (Welcome and Round
   * Over both carry the pick deadline, so they precede the pick reminder), and otherwise ahead of
   * one that costs less to lose. Game complete moved above Round Over 2026-10-25 by the second
   * rule: it is once-ever and expires in days, Round Over recurs weekly and a lost one is still
   * followed by the pick reminder. Players 1-4, organisers 5-14 - organisers play in their own
   * competitions, so player emails take their slot too. Organiser nudge is last because it is
   * exempt from the quiet period, so its place changes nothing. Pick reminder is exempt too
   * (2026-12-01): its place no longer decides whether it is sent, only which emails after it
   * it suppresses.
   */
  priority?: number;
}

/*
THE OUTLINE. The authoritative list of what we intend to send - see the header.

CONSUMER survives here even though the unsubscribe groups no longer use it. It is still how an
operator reads the list ("which of these does a player get?"), and it was a column of the
spreadsheet this replaced; it just no longer decides anything.
*/
const OUTLINE: OutlineEmail[] = [
  {
    key: 'results',
    priority: 3,
    consumer: 'Player',
    section: 'Game',
    name: 'Round Over',
    scoped: true,
    push: true,
    note: 'Round settled + next fixtures in',
    focus: true,
    blurb:
      'The one email every player gets every week. Their own result first, then who is still in, then what happens next. Not ready when the round ends — ready when the round ends AND the next round’s fixtures are in, so it is never a dead end (a finished competition gets Game Complete instead). Sendable for 2 days from then, and never once the next round locks — after that the pick reminder takes over. Covers Matchday too (points and the table), one email per person across every competition (docs/matchday.md §9.1). Anyone with the app also gets a push with the email — its subject and their own result, only if the email is sent.',
  },
  {
    key: 'pick_reminder',
    priority: 4,
    consumer: 'Player',
    section: 'Game',
    name: 'Pick reminder',
    scoped: true,
    push: true,
    note: 'Round locks within 30 hours, no pick (LMS) or no prediction (Matchday)',
    focus: true,
    blurb:
      'A player still has no pick and their round is about to lock. The one email with a real cost behind it — a missed pick loses a life, and 20% of all player-rounds so far were NO-PICK. Covers Matchday too: no prediction at all this round. One email per person, listing every competition they owe a choice in (docs/matchday.md §9.1). Once per player per round. Locks is their countdown, not an elapsed time. Anyone with the app also gets a push with the email — same words, and only if the email is sent.',
  },
  {
    key: 'organiser_nudge',
    priority: 15,
    consumer: 'Organiser',
    section: 'Game',
    name: 'Organiser nudge',
    scoped: true,
    note: 'Locks within 3h — or the evening before, for a morning lock. 5+ and 25%+ still to pick (Matchday: no predictions yet)',
    focus: true,
    blurb:
      'The organiser’s half of the pick reminder, sent after the player one has had its run so the number is what is LEFT. Two sections: guest picks only they can enter (a guest has no login, so pick_reminder never reaches them), then the real players to chase in the group chat. Once per competition per round — two competitions stalling means two emails. Exempt from magic send, as is the pick reminder.',
  },
  {
    key: 'organiser_round',
    priority: 9,
    consumer: 'Organiser',
    section: 'Game',
    name: 'Organiser round report',
    scoped: true,
    note: 'Locks in 12–36h — last round settled, plus who is still to pick (Matchday: no predictions yet)',
    focus: true,
    blurb:
      'The cheap alternative to Round Over: one email per competition to the organiser instead of one to every player. How the last round went — who is out, who is still in — then who has yet to pick before the next lock, guests first. Written to be forwarded into a group chat. Offered from 36 hours before the lock until 12 hours before it - 24 hours wide, so a daily run catches every lock once - and so there is a day to chase — after that Organiser nudge covers the final stretch. Once per competition per round.',
  },
  {
    key: 'game_complete',
    priority: 2,
    consumer: 'Player',
    section: 'Game',
    name: 'Game complete',
    scoped: true,
    push: true,
    note: 'Everyone who took part, once',
    focus: true,
    blurb:
      'Goes to everyone who took part in a finished competition, winners and knocked-out alike — somebody out in round 2 still wants to know who won. Once per player per competition, ever. The outcome is derived from who is left: a named winner, a shared win, or nobody at all. Covers Matchday too, where the outcome is the top of the final table and a tie there is a shared win naming everyone. Anyone with the app also gets a push with the email, only if the email is sent.',
  },
  /*
  Game Start reminder is deliberately absent, dropped 2026-08-14 alongside Share reminder and for
  the same reason. It chased an organiser who had never pressed Ready on a competition that could
  start today. The state still occurs - 207 was created with no start block and would have
  qualified - but an organiser who has not pressed a button in a fortnight is disengaged, and
  email is what disengaged people ignore. A dashboard notice reaches them where they are looking.
  Service and template remain on disk, unwired. See services/emailCatalog.js.
  */
  /*
  Share reminder is deliberately absent. Decided against 2026-08-14, after the numbers: every
  organiser plays in their own competition, so "1 player" means nobody joined - and of the four in
  that state, two had created the competition days earlier and knew exactly when it started, while
  the two who might have forgotten had had seven weeks to recruit and hadn't. Late joining also
  turns out to happen anyway: 46% of all joins landed inside the final 48 hours across four
  competitions that ran before this email existed.

  It also pointed at the wrong remedy - "share your link" is the thing least likely to work with
  two days left, where moving the start date would. And it is the only email with an expiring
  window, so it demanded an operator at the screen on a particular evening.

  The moment is real; email is the wrong channel for it. A notice on the organiser's own dashboard
  reaches the disengaged organiser this was aimed at, with no send window.
  Service and template are still on disk, unwired.
  */
  {
    key: 'result_reminder',
    priority: 6,
    consumer: 'Organiser',
    section: 'Game',
    name: 'Result reminder',
    scoped: false,
    note: 'Round played 36h+, unsettled',
    focus: true,
    blurb:
      'The matches have been played and the round has not been settled, so the competition is frozen and nobody can move. Copy branches on how far they got — nothing entered, some entered, or all entered and just needing processing. A nudge, so marking it as sent defers it seven days rather than ending it.',
  },
  {
    key: 'fixture_reminder',
    priority: 7,
    consumer: 'Organiser',
    section: 'Game',
    name: 'Fixture reminder',
    scoped: false,
    note: 'Last round settled 3+ days',
    focus: true,
    blurb:
      'For an organiser who supplies their own fixtures: their last round is settled, three days have passed and the next round is not up, so their players are waiting. A nudge rather than a one-off — re-eligible seven days after the last attempt, so marking it as sent defers it rather than ending it.',
  },
  /*
  The hints share one service, one template and one builder - they differ only in their words
  (services/hints.js). Separate rows so each can be sent independently and email_type stays
  meaningful per hint. Unscoped because a hint teaches the ORGANISER, once ever, however many
  competitions they run - but each candidate still names the competition it picked, which is why
  the panel shows that column on recipient data rather than on `scoped`.
  */
  {
    key: 'promote_competition',
    priority: 11,
    consumer: 'Organiser',
    section: 'Info',
    name: 'Hint - Promote competition',
    scoped: false,
    note: '3 days after creating, once ever (LMS only: the Promote page is LMS-worded)',
    focus: true,
    blurb:
      'Points an organiser at /game/[id]/promote — WhatsApp templates, social images, a QR code and the join link. Once per organiser ever, not per competition, and no more than one hint a week. Sent 3 days after creating, so it lands while they are still recruiting.',
  },
  {
    key: 'update_scores_mid_round_tip',
    priority: 12,
    consumer: 'Organiser',
    section: 'Info',
    name: 'Hint - Result set mid round',
    scoped: false,
    note: '7 days, manual comps with fixtures',
    focus: true,
    blurb:
      'Teaches entering results as matches finish rather than all at once. Organiser-managed competitions only — an automated one rejects organiser result entry outright, so the hint would be teaching a button they do not have.',
  },
  {
    key: 'personal_names_tip',
    priority: 13,
    consumer: 'Organiser',
    section: 'Info',
    name: 'Hint - Personal names',
    scoped: false,
    note: '14 days, every competition, either game',
    focus: true,
    blurb:
      'Two things anyone in a competition can set for themselves: a different display name per competition (Settings on the web, Profile tab in the app) and their own name for a competition (the pencil on the dashboard, web or app). Sent to the organiser as a player. No applicability rule — both work everywhere.',
  },
  /*
  Not a hint, though it sits next to them and was asked for as one: an event rather than a lesson,
  it recurs, and it must not queue behind the weekly hint spacing. services/joinBlocked.js carries
  the argument and the four rules that stop it repeating.
  */
  {
    key: 'join_blocked',
    priority: 8,
    consumer: 'Organiser',
    section: 'Info',
    name: 'Join Blocked',
    scoped: false,
    note: 'Blocked join in last 7 days, still shut',
    focus: true,
    blurb:
      'A real player tried to join and was turned away because the organiser is at the free limit with no credits. One per organiser, not per competition — the limit counts across everything they run and one purchase reopens all of it. Four guards on repeats: still blocked at send time, a block newer than the last email, a 7-day cooldown, and 3 ever. The competition named is the one that lost the most people.',
  },
  {
    key: 'welcome',
    priority: 1,
    consumer: 'Player',
    section: 'Info',
    name: 'Welcome Join Comp',
    scoped: true,
    note: 'New joins only, not yet picked (LMS) or predicted (Matchday)',
    focus: true,
    blurb:
      'What a player gets after joining someone else’s competition. Once per membership, ever. Not offered once they have made a pick — its job is the first pick, and sending it late starts a quiet period that can cost them their Round Over. The organiser is excluded — they get Welcome Created Comp instead.',
  },
  {
    key: 'created_comp',
    priority: 5,
    consumer: 'Organiser',
    section: 'Info',
    name: 'Welcome Created Comp',
    scoped: true,
    note: 'New competitions only, either game',
    focus: true,
    blurb:
      'What an organiser gets after creating a competition — the invite code and join link, framed as the thing to forward. One recipient per competition, once ever. Not the confirmation screen again: this one has to be findable in an inbox a week later.',
  },
  {
    key: 'join_lms',
    priority: 14,
    consumer: 'All',
    section: 'Info',
    name: 'Welcome Join LMS',
    scoped: false,
    note: 'New signups only',
    focus: true,
    blurb:
      'What anyone gets once, when they first have an LMS Local account — however they arrived. No competition attached, so it explains the game and offers both doors rather than guessing whether they came to play or to organise.',
  },
  {
    key: 'empty_comp',
    priority: 10,
    consumer: 'Organiser',
    section: 'Info',
    name: 'Empty Competition',
    scoped: true,
    note: 'Empty after 7 days, either game',
    focus: true,
    blurb:
      'The follow-up to Welcome Created Comp: a competition set up a week ago that nobody has joined. Asks whether they still mean to run it and invites a reply — it gives no advice, because we cannot tell from here whether they went off the idea, are waiting on someone, or are stuck on something we could fix in a sentence. One per competition ever. Counts people other than the organiser, and counts guests as players but never bots.',
  },
  /*
  The outline's BROADCAST block is deliberately absent from this table. Do not re-add either row.

  Broadcast from Admin lives on its own screen - the message is typed rather than derived, so there
  is nothing here to preview or count, and the header button is the way in.

  Broadcast from Organiser was DROPPED, not deferred - Andreas's call, recorded so it is not
  re-proposed. Email is for reaching someone who is not looking, and a player in a live competition
  already comes back every week and already gets Round Over, Pick reminder and Game complete. The
  cost was never the compose box: free text from a customer, sent from our domain, brings rate
  limiting (per competition, and a share of the Resend allowance the deadline emails need), a
  latency we cannot honour ("sent" while half the players get it on Thursday), complaints landing
  on us rather than on whoever wrote it, and an opt-out at the wrong grain - muting one chatty
  organiser would mean muting Info platform-wide. If anything replaces it, it is a notice on the
  competition dashboard, and not competition.description, which is the join page's sales pitch and
  is collapsed exactly when a message would need to be loud.
  */
];

/*
An email is in exactly one place: a card once it has been taken up, the table until then. The
table is therefore the to-do list - what is left to work through - and it empties as cards appear.
*/
const FOCUS = OUTLINE.filter((e) => e.focus);
const REMAINING = OUTLINE.filter((e) => !e.focus);

/** Identity of a candidate is the user AND the competition, never the user alone. */
const keyOf = (r: { user_id: number; competition_id: number | null }) =>
  `${r.user_id}:${r.competition_id ?? 'null'}`;

/*
The moment this email hangs off, relative to now. Relative rather than a date because the decision
is about distance - "2 days ago" reads as send, "7 months ago" reads as mark-as-sent, and "in 31
hours" reads as urgent, where three ISO dates all need working out. The exact timestamp is in the
title attribute for when it matters.

BOTH DIRECTIONS, because not every email hangs off something that has already happened. Most look
backwards - a join, a round settling, the last kickoff - but share_reminder hangs off a lock time
that has NOT arrived yet, and a backwards-only version rendered that as "just now" from a negative
number. Silently wrong on the one email whose whole point is a countdown.
*/
function relativeTime(iso: string | null): string {
  if (!iso) return '—';
  const ms = Date.now() - new Date(iso).getTime();
  const future = ms < 0;
  /*
  Hours below two days, not days. Flooring to days made everything under 24h read as "today",
  which is wrong for somebody who joined last night and is the distance that matters most here.
  */
  const hours = Math.floor(Math.abs(ms) / 3_600_000);

  let span: string;
  if (hours < 1) return future ? 'within the hour' : 'just now';
  else if (hours < 48) span = `${hours} hours`;
  else {
    const days = Math.floor(hours / 24);
    if (days < 31) span = `${days} days`;
    else {
      const months = Math.floor(days / 30);
      span = months < 12 ? `${months} month${months === 1 ? '' : 's'}` : `${Math.floor(days / 365)}y+`;
    }
  }

  return future ? `in ${span}` : `${span} ago`;
}

// ======================================================================================
// Small presentational pieces
// ======================================================================================

function SectionTag({ section }: { section: Section }) {
  /*
  Section IS the unsubscribe group now, not half of it, so it earns a visual identity: this tag
  is what a recipient can switch off, and every email carrying it goes silent together.
  */
  const tone: Record<Section, string> = {
    Game: 'bg-indigo-50 text-indigo-700',
    Info: 'bg-amber-50 text-amber-700',
  };
  return <span className={`inline-block rounded px-1.5 py-0.5 text-xs font-medium ${tone[section]}`}>{section}</span>;
}

function Stat({ value, label, tone }: { value: number; label: string; tone?: 'plain' | 'warn' }) {
  return (
    <div>
      <p className={`text-2xl font-semibold tabular-nums ${tone === 'warn' && value > 0 ? 'text-amber-700' : 'text-slate-900'}`}>
        {value.toLocaleString()}
      </p>
      <p className="text-xs text-slate-500">{label}</p>
    </div>
  );
}

// ======================================================================================
// Focus card
// ======================================================================================

/*
Each card fetches its OWN counts and nothing else - get-email-targets takes an email_types filter
for exactly this. Refreshing one card is one candidate query, not a pass over the catalog, so
looking at one email does not pay for eleven others.

Nothing loads until Count is pressed. The counts are live queries against the whole platform and
the operator opens this screen for one email at a time; loading all of them on mount spends the
work before knowing which one is wanted.
*/
function FocusCard({
  email,
  onOpen,
  /* Bumped by the page after a send or a mark, so the card that was acted on re-counts itself. */
  reloadToken,
  /* The page orders the cards by this, so the emails with people waiting come to the top. */
  onCounted,
  /*
  A fresher `waiting` than this card's own, handed back by the panel it opened.

  The card's count is a live query taken at the moment Count was pressed, and candidacy moves
  underneath it - one hint sent to an organiser makes them ineligible for the next for a week. The
  panel re-runs the same query on open, so pressing Review on a card reading 1 could leave "1
  waiting" sitting above "Nobody qualifies for this email right now", which reads as a bug in the
  screen rather than as work that has already been done.

  A new object each time, so re-previewing the same number still lands.
  */
  correction,
}: {
  email: OutlineEmail;
  onOpen: () => void;
  reloadToken: number;
  onCounted: (key: string, stat: { waiting: number; sent: number }) => void;
  correction: { waiting: number; competitions: number | null } | null;
}) {
  const [count, setCount] = useState<EmailCount | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await adminApi.getEmailTargets(null, [email.key]);
      if (res.return_code === 'SUCCESS' && res.counts?.[email.key]) {
        setCount(res.counts[email.key]);
        onCounted(email.key, {
          waiting: res.counts[email.key].waiting,
          sent: res.counts[email.key].sent_recently,
        });
      } else if (res.return_code !== 'UNAUTHORIZED' && res.return_code !== 'TOKEN_EXPIRED') {
        setError(res.message || 'Could not count');
      }
    } catch {
      setError(`Could not reach ${apiBaseUrl}`);
    } finally {
      setLoading(false);
    }
  }, [email.key, onCounted]);

  /* Only ever after an action on this card. A zero token is the initial state and loads nothing. */
  useEffect(() => {
    if (reloadToken > 0) load();
  }, [reloadToken, load]);

  /*
  Take the panel's number rather than re-counting: it came from the same candidate query this card
  runs, seconds ago and across the same scope, and pick_reminder's is the heaviest query on the
  platform. `sent_recently` is left alone - the preview says nothing about it.
  */
  useEffect(() => {
    if (!correction) return;
    setCount((prev) =>
      prev
        ? {
            ...prev,
            waiting: correction.waiting,
            competitions: correction.competitions ?? prev.competitions,
          }
        : prev
    );
  }, [correction]);

  /* Numbered only while someone is waiting - an order on an empty card is nothing to act on. */
  const due = email.priority !== undefined && (count?.waiting ?? 0) > 0;

  return (
    <section className={`rounded-xl border-2 bg-white shadow-sm ${due ? 'border-amber-300' : 'border-indigo-200'}`}>
      <div className="flex flex-wrap items-start justify-between gap-6 px-5 py-4">
        <div className="max-w-lg">
          <div className="flex items-center gap-2">
            {due && (
              <span
                title="Send order - lowest number first"
                className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-amber-500 px-1.5 text-xs font-bold tabular-nums text-white"
              >
                {email.priority}
              </span>
            )}
            <h3 className="font-semibold text-slate-900">{email.name}</h3>
            <SectionTag section={email.section} />
            <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500">{email.key}</code>
          </div>
          {email.blurb && <p className="mt-1.5 text-sm text-slate-600">{email.blurb}</p>}
          {error && <p className="mt-1.5 text-sm text-red-700">{error}</p>}
        </div>

        <div className="flex items-start gap-8">
          {count ? (
            <>
              <Stat value={count.waiting} label="waiting" />
              {email.scoped && (
                <Stat value={count.competitions} label={count.competitions === 1 ? 'competition' : 'competitions'} />
              )}
              {/* Only on an email that pushes with it. Of the waiting, not a separate audience: a
                  push only ever goes with a sent email (services/emailPush.js). */}
              {count.with_app !== undefined && <Stat value={count.with_app} label="have the app" />}
              {/* Without this, an email showing zero waiting is ambiguous: caught up, or never
                  sending at all. Review is where the names behind it are. */}
              <Stat value={count.sent_recently} label="sent · 7 days" />
            </>
          ) : (
            <p className="pt-2 text-sm text-slate-400">{loading ? 'Counting…' : 'Not counted yet'}</p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-3">
        <p className="text-xs text-slate-500">Counted across every competition, not the one picked below.</p>
        <div className="flex items-center gap-2">
          <button
            onClick={load}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
          >
            <ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {count ? 'Refresh' : 'Count'}
          </button>
          {/* One way in. Waiting, history, send and mark are all behind it - a second button for
              one tab of the thing this already opens was noise on every card. */}
          <button
            onClick={onOpen}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-slate-900"
          >
            <EyeIcon className="h-4 w-4" />
            Review
          </button>
        </div>
      </div>
    </section>
  );
}

// ======================================================================================
// Send panel
// ======================================================================================

/*
The two questions about one email, and they are genuinely different.

  waiting  who WOULD get it if it went now. A forward-looking list that empties as it is dealt
           with, which is what makes it useless as a record.
  history  who it HAS gone to, and when. Read off email_queue, which every path writes to.

The second matters more the moment the cron takes over: nobody is watching the send, and "did it
run, and to whom" is the only question afterwards. A candidate drops out of `waiting` as soon as
it is handled, so an email that is up to date and one that never ran both show zero.
*/
type PanelTab = 'waiting' | 'history';

/*
What actually went out, in the last seven days. Sends only.

ONLY SENDS. The tab is called Sent and shows exactly that - one question, one answer. Marked rows
outnumber real sends 105 to 3 on `welcome` and would bury them; failures and suppressions are
real but rare, and mixing four statuses under one heading meant a status column, filter chips and
a footnote explaining that most of the list was never emailed at all. All of it is still on
email_queue for db/query.js when a failure needs chasing.

SEVEN DAYS, fixed server-side, matching the card's "sent" count so the two cannot disagree.

No opens or clicks. email_tracking has the columns but nothing fills them - there is no Resend
webhook here - and a column of permanent zeros reads as "nobody opens our email" rather than "we
do not measure it".
*/
function HistoryTab({
  history,
  loading,
  onRefresh,
}: {
  history: EmailHistoryResponse | null;
  loading: boolean;
  onRefresh: () => void;
}) {
  const rows = history?.rows ?? [];
  const sent = history?.totals?.sent ?? 0;
  /* On competition_id, not on the name: a list made entirely of deleted competitions carries no
     names and would otherwise drop the very column that says which. */
  const showCompetition = rows.some((r) => r.competition_id !== null);

  if (loading && !history) {
    return <p className="py-8 text-center text-sm text-slate-400">Reading the queue…</p>;
  }

  if (rows.length === 0) {
    return (
      <p className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
        Nothing sent in the last 7 days.
      </p>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-600">
          <span className="font-medium text-slate-900">{sent.toLocaleString()}</span>{' '}
          {sent === 1 ? 'email' : 'emails'} sent in the last 7 days
        </p>
        <button
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex items-center gap-1.5 text-sm text-slate-500 transition hover:text-slate-700 disabled:opacity-50"
        >
          <ArrowPathIcon className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {(
      <div className="max-h-96 overflow-y-auto rounded-lg border border-slate-200">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2 font-semibold">Name</th>
              <th className="px-3 py-2 font-semibold">Email</th>
              {showCompetition && <th className="px-3 py-2 font-semibold">Competition</th>}
              {/* No Status column - every row here is a send, which the tab already says. */}
              <th className="px-3 py-2 font-semibold">When</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="px-3 py-2 text-slate-800">
                  {r.display_name}
                  {r.round_number !== null && (
                    <span className="ml-1.5 text-xs text-slate-400">R{r.round_number}</span>
                  )}
                </td>
                <td className="px-3 py-2 text-slate-500">{r.email}</td>
                {showCompetition && (
                  /*
                  The LIVE name first - that is what an operator will be searching for today, and
                  it is right even if the competition has since been renamed.

                  Falling back to the name the EMAIL carried, which template_data has stored all
                  along. The row outlives the competition (a sent email is a fact, and the LEFT
                  JOIN keeps it) and "LMS Comp, deleted" is what somebody asking about that email a
                  month later actually needs. A bare dash would have been indistinguishable from a
                  platform-wide email that never had a competition at all.
                  */
                  <td className="px-3 py-2 text-slate-500">
                    {r.competition_name ??
                      (r.competition_id !== null ? (
                        <span className="text-slate-400" title={`Competition #${r.competition_id} has since been deleted`}>
                          {r.competition_name_at_send ?? `#${r.competition_id}`}{' '}
                          {/* (x) rather than (deleted) - the column is already the widest thing on
                              the row, and the tooltip says it in full. */}
                          <span className="italic" title="Deleted">(x)</span>
                        </span>
                      ) : (
                        '—'
                      ))}
                  </td>
                )}
                {/* Absolute, not relative. "3 days ago" is the right frame for a decision about
                    whether to send; a record is read against a date somebody else has - the day a
                    player says they got nothing, or the morning the cron was meant to run. */}
                <td className="whitespace-nowrap px-3 py-2 text-slate-500" title={relativeTime(r.at)}>
                  {new Date(r.at).toLocaleString(undefined, {
                    day: 'numeric',
                    month: 'short',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {history?.truncated && (
          <p className="border-t border-slate-100 px-3 py-2 text-xs italic text-slate-400">
            Newest {rows.length} of {sent.toLocaleString()} shown.
          </p>
        )}
      </div>
      )}
    </>
  );
}

function SendPanel({
  email,
  competition,
  competitions,
  scopeAll,
  testMode,
  onClose,
  onChanged,
  onWaiting,
}: {
  email: OutlineEmail;
  /* Null for platform-wide emails, which have no competition and never send one to the server. */
  competition: AdminCompetition | null;
  /* Everything the picker below can narrow to. Empty on a platform-wide email. */
  competitions: AdminCompetition[];
  /* Opened from the focus card: count, send and mark across every competition. */
  scopeAll: boolean;
  testMode: boolean;
  onClose: () => void;
  onChanged: () => void;
  /*
  What the preview actually found, reported back so the card that opened this can correct its own
  "waiting". Only called when this panel is counting the same thing the card is - see the call.
  */
  onWaiting: (key: string, waiting: number, competitions: number | null) => void;
}) {
  /* Always opens on Waiting - the panel is opened to do something, and history is a click away. */
  const [tab, setTab] = useState<PanelTab>('waiting');
  const [preview, setPreview] = useState<PreviewEmailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /*
  Also push to the app, for an email that has one. On by default: the push is part of the email
  now, so leaving it out is the exception worth a click. Kept for the life of the panel, like the
  ticks, and the server ignores it on any email with no push.
  */
  const [alsoPush, setAlsoPush] = useState(true);

  /* History, loaded on its own and only once its tab has been opened. */
  const [history, setHistory] = useState<EmailHistoryResponse | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  /*
  Which competition this panel is working in, chosen here rather than outside it. The picker below
  the table used to be the only one, and it went with the table: every email has a card now, cards
  open across every competition, and there was nowhere left to narrow one.

  Null means every competition, which is what a card opens on and what the cron does. Platform-wide
  emails never send a competition at all, whatever is chosen.
  */
  const [scopeChoice, setScopeChoice] = useState<number | null>(
    scopeAll ? null : competition?.id ?? null
  );
  const scopeId = email.scoped ? scopeChoice : null;

  /*
  The competitions with somebody actually waiting, and how many - taken from the unscoped preview,
  which already lists every candidate. A dropdown of all thirty-odd competitions is thirty wrong
  answers around the two that have anyone in them.

  Held in state rather than derived from `preview`, because a narrowed preview only contains the
  competition it was narrowed to: deriving would collapse the list to one option and strand the
  operator there. Only an unscoped, untruncated load may replace it - a truncated list has seen
  only the first N and would silently drop the competitions past them.
  */
  const [waitingIn, setWaitingIn] = useState<{ id: number; name: string; count: number }[] | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    setSelected(new Set());
    try {
      const res = await adminApi.previewEmail(email.key, scopeId);
      if (res.return_code === 'SUCCESS') {
        setPreview(res);
        /*
        Only platform-wide. The card counts across every competition; a preview narrowed to the
        picked one is a smaller number for a good reason, and handing it up would replace a true
        count with a partial one.

        `competitions` is only offered when the list is complete - a truncated one can only ever
        undercount how many competitions the waiting span.
        */
        if (scopeId === null) {
          const listed = res.recipients ?? [];

          if (!res.truncated) {
            const byId = new Map<number, { id: number; name: string; count: number }>();
            for (const r of listed) {
              if (r.competition_id === null) continue;
              const seen = byId.get(r.competition_id);
              if (seen) seen.count += 1;
              else
                byId.set(r.competition_id, {
                  id: r.competition_id,
                  /* Falls back to the id: a competition can be renamed or deleted between the
                     candidate query and here, and an option with no label is unpickable. */
                  name: r.competition_name ?? `Competition #${r.competition_id}`,
                  count: 1
                });
            }
            setWaitingIn([...byId.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)));
          }

          onWaiting(
            email.key,
            res.recipient_count ?? 0,
            res.truncated
              ? null
              : new Set(listed.map((r) => r.competition_id).filter((id) => id !== null)).size
          );
        } else {
          /*
          Narrowed: only this competition's number can have moved, so correct that one in place
          rather than leaving "Aptar (12)" standing over a list you have just emptied. It drops
          out entirely at zero - there is nothing left to narrow to.
          */
          const nowWaiting = res.recipient_count ?? 0;
          setWaitingIn((prev) =>
            prev === null
              ? prev
              : prev
                  .map((c) => (c.id === scopeId ? { ...c, count: nowWaiting } : c))
                  .filter((c) => c.count > 0)
          );
        }
      } else if (res.return_code !== 'UNAUTHORIZED' && res.return_code !== 'TOKEN_EXPIRED') {
        setError(res.message || 'Could not build the preview');
      }
    } catch {
      setError(`Could not reach ${apiBaseUrl}`);
    } finally {
      setLoading(false);
    }
  }, [email.key, scopeId, onWaiting]);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      /* Sends only. The other statuses are still on email_queue for whoever needs to chase one. */
      const res = await adminApi.getEmailHistory(email.key, scopeId, 'sent');
      if (res.return_code === 'SUCCESS') {
        setHistory(res);
      } else if (res.return_code !== 'UNAUTHORIZED' && res.return_code !== 'TOKEN_EXPIRED') {
        setError(res.message || 'Could not read the history');
      }
    } catch {
      setError(`Could not reach ${apiBaseUrl}`);
    } finally {
      setHistoryLoading(false);
    }
  }, [email.key, scopeId]);

  useEffect(() => {
    load();
  }, [load]);

  /* Not on mount - the history is a second query and only the tab that is open should pay for it.
     Re-runs on a filter change, and after a send, since that is when it has changed. */
  useEffect(() => {
    if (tab === 'history') loadHistory();
  }, [tab, loadHistory]);

  const count = preview?.recipient_count ?? 0;
  const recipients: EmailRecipient[] = useMemo(() => preview?.recipients ?? [], [preview]);

  /* The server says whether this email pushes: app_count is a number only when it does. */
  const pushAvailable = typeof preview?.app_count === 'number';
  const willPush = pushAvailable && alsoPush;

  const allSelected = recipients.length > 0 && selected.size === recipients.length;

  /*
  Show the competition column when the recipients actually carry one, rather than when the email
  is `scoped`. The two are not the same: a hint is per-organiser (scoped: false) but still names
  one of their competitions, and keying off scoped hid exactly the thing that says which.
  */
  const showCompetition = recipients.some((r) => r.competition_name);

  /*
  Who let the round go by without picking. No column for it - the answer is only ever used to
  select them, and a column of dashes on everyone who did pick earns nothing. Offered when the
  data carries an answer, not when the email type looks like it should.
  */
  const noPickKeys = useMemo(
    () => recipients.filter((r) => r.missed_pick === true).map(keyOf),
    [recipients]
  );

  /*
  The organisers in the list. Same shape and same reasoning as no picks above: no column, because
  the answer is only ever used to select them, and offered only when the data carries an answer.

  What it is for: sending to a handful rather than the whole competition. Round Over now carries an
  organiser block, so an organiser's copy says something a player's does not - and this is how that
  copy goes out on its own, to three organisers rather than a hundred and twenty players.
  */
  const organiserKeys = useMemo(
    () => recipients.filter((r) => r.is_organiser === true).map(keyOf),
    [recipients]
  );

  const toggle = (r: EmailRecipient) => {
    setSelected((prev) => {
      const next = new Set(prev);
      const k = keyOf(r);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  };

  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true);
    setError('');
    try {
      const message = await fn();
      if (message !== null) {
        setResult(message);
        onChanged();
        await load();
      }
    } catch {
      setError(`Could not reach ${apiBaseUrl}`);
    } finally {
      setBusy(false);
    }
  };

  /*
  NOTHING happens without a tick. Every action on this panel - test, live, mark - acts on the
  ticked rows and nothing else, and all three are dead until at least one is ticked.

  The alternative, an untTicked panel meaning "everyone", put the most far-reaching action behind
  the least deliberate gesture: open a card, press a button, and the whole qualifying set goes.
  Select all is one click away when everyone really is the intent.

  The SERVER still accepts a send with no list and treats it as everyone - that is the cron's
  contract, and it must not depend on somebody having ticked a box.
  */
  const chosen = recipients.filter((r) => selected.has(keyOf(r)));
  const nothingChosen = chosen.length === 0;
  const chosenPayload = chosen.map((r) => ({ user_id: r.user_id, competition_id: r.competition_id }));
  const chosenWithApp = chosen.filter((r) => r.has_app === true).length;

  const handleSend = () =>
    run(async () => {
      // Always an explicit list, so expected_count has nothing to guard here.
      const res = await adminApi.sendEmails(email.key, scopeId, testMode, undefined, chosenPayload, willPush);

      if (res.return_code === 'SUCCESS') return res.message || 'Done';
      if (res.return_code === 'NO_RECIPIENTS') return res.message || 'Nobody qualifies';
      if (res.return_code !== 'UNAUTHORIZED' && res.return_code !== 'TOKEN_EXPIRED') {
        setError(res.message || 'Send failed');
      }
      return null;
    });

  const handleMark = () =>
    run(async () => {
      const res = await adminApi.markEmailsSent(email.key, scopeId, {
        recipients: chosenPayload,
        reason: 'Marked from the admin Emails screen',
      });

      if (res.return_code === 'SUCCESS') return res.message || 'Marked';
      if (res.return_code === 'NO_RECIPIENTS') return res.message || 'Nothing to mark';
      if (res.return_code !== 'UNAUTHORIZED' && res.return_code !== 'TOKEN_EXPIRED') {
        setError(res.message || 'Could not mark those as sent');
      }
      return null;
    });

  /*
  What the picker offers: the competitions with somebody waiting, falling back to every competition
  the admin can see. The fallback matters on the first render, before a preview has come back, and
  on a truncated list where the derived answer would be missing competitions rather than merely
  unsorted.
  */
  const scopeOptions: { id: number; name: string; count: number | null }[] =
    waitingIn ?? competitions.map((c) => ({ id: c.id, name: `${c.name} (#${c.id})`, count: null }));

  const scopeLabel = !email.scoped
    ? 'Everyone on the platform'
    : scopeId === null
      ? 'Every competition'
      : scopeOptions.find((c) => c.id === scopeId)?.name ?? `Competition #${scopeId}`;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 sm:items-center">
      {/*
      Capped to the viewport, with the BODY scrolling rather than the page behind it. Without this
      the panel had no ceiling: its height was whatever the content came to, so a long recipient
      list pushed the footer - Send, Mark, the test-mode switch - off the bottom of the screen, and
      the only way back to them was scrolling the overlay.

      Header, tabs and footer are outside the scrolling region on purpose. The footer holds every
      irreversible action on this screen and must never be somewhere you have to go looking for.
      */}
      <div className="flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col rounded-xl bg-white shadow-xl">
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="font-semibold text-slate-900">{email.name}</h2>
            <p className="text-sm text-slate-500">
              {email.consumer} · {email.section} · {scopeLabel}
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
            aria-label="Close"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        {/*
        Two tabs rather than two screens. They are the same email and the same scope, and the
        judgement the operator is making moves between them constantly: "has this one had it
        already?" is a history question asked in the middle of a send.
        */}
        {/*
        NO COUNTS ON THE TABS. They arrive from two different queries at two different moments, so
        a badge appearing after the fact resized the tab, shifted the one beside it and moved the
        panel under the cursor of whoever had just pressed it. Each tab states its own numbers in
        its own body, where the content is already changing.
        */}
        <div className="flex shrink-0 gap-1 border-b border-slate-200 px-5">
          {([
            { id: 'waiting' as const, label: 'Waiting' },
            { id: 'history' as const, label: 'Sent' },
          ]).map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`-mb-px border-b-2 px-3 py-2.5 text-sm font-medium transition ${
                tab === t.id
                  ? 'border-slate-800 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-700'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* A floor under the body so switching tabs, or a list arriving, cannot collapse the panel
            and walk the buttons up the screen.

            It is also what lets this scroll: a flex child defaults to min-height:auto and will not
            shrink below its content, so a capped column would overflow instead of scrolling. The
            explicit floor overrides that default exactly as min-h-0 would, while still keeping the
            panel from collapsing. */}
        <div className="min-h-[16rem] flex-1 space-y-3 overflow-y-auto px-5 py-3">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>
          )}

          {/*
          Narrowing lives inside the panel because this is where the decisions are made - who to
          send to, who to mark off. It sits above the tabs' content rather than inside Waiting,
          since the history query is scoped by the same value. Changing it re-runs the preview on
          its own: `load` already depends on scopeId.
          */}
          {email.scoped && scopeOptions.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="panel-scope" className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Competition
              </label>
              <select
                id="panel-scope"
                value={scopeId ?? ''}
                onChange={(e) => setScopeChoice(e.target.value === '' ? null : Number(e.target.value))}
                className="max-w-xs rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-sm text-slate-900"
              >
                {/* The default, and the only option that matches what the card counted. */}
                <option value="">Every competition</option>
                {scopeOptions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.count === null ? '' : ` (${c.count})`}
                  </option>
                ))}
              </select>
            </div>
          )}

          {tab === 'history' ? (
            <HistoryTab
              history={history}
              loading={historyLoading}
              onRefresh={loadHistory}
            />
          ) : loading ? (
            <p className="py-8 text-center text-sm text-slate-400">Working out recipients…</p>
          ) : (
            <>
              {/*
              The list IS the screen. What is being checked here is who qualifies and whether
              they look right - the template was signed off once and is not re-read every time.
              So it opens expanded, with no toggle in front of it.
              */}
              {count === 0 ? (
                /*
                Say what an empty list means, not just that it is empty. Every count on this screen
                is a live query, and candidacy moves between one and the next - a hint sent this
                morning takes that organiser out of every other hint for a week. Without the second
                line, a card reading "1 waiting" above an empty panel looks like the screen is
                broken rather than like the work is done.
                */
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-center">
                  <p className="text-sm text-slate-500">Nobody qualifies for this email right now.</p>
                  <p className="mx-auto mt-1.5 max-w-md text-xs text-slate-400">
                    {scopeId === null
                      ? 'Checked just now, across every competition. Anyone counted earlier has since been sent this, opted out, or stopped qualifying - the count on the card has been updated to match.'
                      : `Checked just now, in ${scopeLabel} only. Switch the picker back to every competition to see the rest.`}
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    {/*
                      One line, not three. The 48-hour caveat sits inline because it qualifies the
                      number and reads as part of it; on its own row it forced Select all onto a
                      third line and cost twice the height it was worth.

                      "up to" is the point: anyone emailed in the last 48 hours is marked as sent
                      instead (services/emailQuiet.js), so a send routinely reports fewer than this
                      and that is not a failure. Deliberately not a second number - the real figure
                      depends on what is sent BEFORE this, so any count here would be stale the
                      instant another email went out.

                      What was dropped: "after preferences and opt-outs". True, but it describes
                      every count on this screen and never changed a decision.
                    */}
                    <p className="text-sm text-slate-600">
                      <span className="font-medium text-slate-900">{count.toLocaleString()}</span> waiting
                      <span className="ml-2 text-xs text-slate-400">
                        up to — anyone emailed in the last 48h is marked as sent
                      </span>
                    </p>
                    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
                      {/* Selects them so they can be MARKED as sent rather than emailed: no point
                          spending an email on somebody who let the round go by. Marking clears
                          them out of the list, and what is left is then a plain select-all send.
                          Replaces the selection rather than adding to it, so it is the same
                          answer however many times it is pressed. */}
                      {noPickKeys.length > 0 && (
                        <button
                          onClick={() => setSelected(new Set(noPickKeys))}
                          className="text-sm text-slate-500 underline-offset-2 hover:underline"
                        >
                          Select no picks ({noPickKeys.length})
                        </button>
                      )}
                      {/* Sends to the organisers alone - a handful rather than everyone. Replaces
                          the selection rather than adding to it, like Select no picks, so pressing
                          it twice gives the same answer. */}
                      {organiserKeys.length > 0 && (
                        <button
                          onClick={() => setSelected(new Set(organiserKeys))}
                          className="text-sm text-slate-500 underline-offset-2 hover:underline"
                        >
                          Select organisers ({organiserKeys.length})
                        </button>
                      )}
                      {/* A random share of the list, for a day when Resend's 100-a-day limit will
                          not cover everyone: send to a slice, and the rest are still waiting for
                          the next run. Random rather than the first N because the list is sorted,
                          and the top of it would win every time. Replaces the selection like the
                          buttons beside it. Draws from the LISTED rows only - on a truncated list
                          that is the first page, not the whole count. */}
                      {recipients.length > 1 && (
                        <select
                          value=""
                          onChange={(e) => {
                            const pct = Number(e.target.value);
                            if (!pct) return;
                            const keys = recipients.map(keyOf);
                            for (let i = keys.length - 1; i > 0; i--) {
                              const j = Math.floor(Math.random() * (i + 1));
                              [keys[i], keys[j]] = [keys[j], keys[i]];
                            }
                            setSelected(new Set(keys.slice(0, Math.max(1, Math.round((keys.length * pct) / 100)))));
                          }}
                          className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-sm text-slate-500"
                          aria-label="Select a random share"
                        >
                          <option value="">Random…</option>
                          {[10, 20, 25, 50].map((p) => (
                            <option key={p} value={p}>
                              {p}% ({Math.max(1, Math.round((recipients.length * p) / 100))})
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        onClick={() => setSelected(allSelected ? new Set() : new Set(recipients.map(keyOf)))}
                        className="text-sm text-slate-500 underline-offset-2 hover:underline"
                      >
                        {allSelected ? 'Clear selection' : 'Select all'}
                      </button>
                    </div>
                  </div>

                  <div className="max-h-80 overflow-y-auto rounded-lg border border-slate-200">
                    {/*
                    table-fixed, not auto. Truncating a cell only works if its column has a width;
                    on an auto table the max-w cells pushed the table wider than the panel and the
                    last column scrolled off the right. Widths below are percentages of the panel,
                    so nothing overflows at any size.
                    */}
                    <table className="w-full table-fixed text-left text-sm">
                      <thead className="sticky top-0 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                        <tr>
                          <th className="w-9 px-3 py-1.5"></th>
                          <th className={`px-3 py-1.5 font-semibold ${showCompetition ? 'w-[22%]' : 'w-[30%]'}`}>Name</th>
                          <th className={`px-3 py-1.5 font-semibold ${showCompetition ? 'w-[30%]' : 'w-[44%]'}`}>Email</th>
                          {showCompetition && <th className="w-[26%] px-3 py-1.5 font-semibold">Competition</th>}
                          {/* Named by the server, which knows which trigger column the service
                              actually used - "Joined" on a welcome. It falls back to "When"
                              rather than "Waiting since" because some emails hang off something
                              still to come, and the column reads both ways. */}
                          <th className="px-3 py-1.5 font-semibold">{preview?.since_label ?? 'When'}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {recipients.map((r) => (
                          <tr key={keyOf(r)} className={selected.has(keyOf(r)) ? 'bg-slate-50' : ''}>
                            <td className="px-3 py-1.5">
                              {/* Ticking is how a run of test accounts gets marked off without
                                  touching the real players in the same list. */}
                              <input
                                type="checkbox"
                                checked={selected.has(keyOf(r))}
                                onChange={() => toggle(r)}
                                className="h-4 w-4 rounded border-slate-300"
                                aria-label={`Select ${r.display_name}`}
                              />
                            </td>
                            {/*
                            Every cell on one line. Long names and long competition titles were
                            wrapping, so a list of 17 was twice the height it needed to be and half
                            of it was whitespace. Truncated with the full text on hover rather than
                            shrunk, because the name is what the operator scans for.
                            */}
                            <td className="truncate px-3 py-1.5 text-slate-800" title={r.display_name}>
                              {/* Has the app, so a push goes with the email. A marker on the name
                                  rather than a column: it qualifies the row, and the table has no
                                  width to spare. */}
                              {r.has_app && (
                                <DevicePhoneMobileIcon
                                  className="mr-1 inline h-3.5 w-3.5 -translate-y-px text-slate-400"
                                  aria-label="Has the app"
                                />
                              )}
                              {r.display_name}
                            </td>
                            <td className="truncate px-3 py-1.5 text-slate-500" title={r.email}>
                              {r.email}
                            </td>
                            {showCompetition && (
                              <td className="truncate px-3 py-1.5 text-slate-500" title={r.competition_name ?? undefined}>
                                {r.competition_name ?? '—'}
                              </td>
                            )}
                            {/* The judgement this screen exists for: a join from yesterday is a
                                send, one from January is a mark-as-sent, and a deadline in 31
                                hours is a send now. */}
                            <td
                              className="whitespace-nowrap px-3 py-1.5 text-slate-500"
                              title={r.since ? new Date(r.since).toLocaleString() : undefined}
                            >
                              {relativeTime(r.since)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {preview?.truncated && (
                      /* Ticking only reaches what is listed, so say so rather than let the bulk
                         button and the checkboxes look like they cover the same set. */
                      <p className="border-t border-slate-100 px-3 py-2 text-xs italic text-slate-400">
                        First {recipients.length} shown of {count.toLocaleString()}. Ticking applies to
                        these; “mark all” covers every one of the {count.toLocaleString()}.
                      </p>
                    )}
                  </div>
                </>
              )}

              {/*
              The summary line below appears once something IS ticked. Nothing is shown while
              nothing is: a whole boxed callout said "tick the people you want, nothing sends until
              you do", which the disabled "Mark 0 as sent" button beside it already says, and it
              was the tallest thing on the panel in the resting state.
              */}

              {/*
              The push, on an email that has one. Says how many of the TICKED would get it, since
              that is who a send reaches - and that it rides on the email: anyone the quiet period
              holds back gets neither.
              */}
              {count > 0 && pushAvailable && (
                <label className="flex items-center gap-2 text-sm text-slate-600">
                  <input
                    type="checkbox"
                    checked={alsoPush}
                    onChange={(e) => setAlsoPush(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  <DevicePhoneMobileIcon className="h-4 w-4 text-slate-400" />
                  <span>
                    Also push to the app
                    <span className="ml-1.5 text-xs text-slate-400">
                      {nothingChosen
                        ? `${(preview?.app_count ?? 0).toLocaleString()} of ${count.toLocaleString()} have it`
                        : `${chosenWithApp} of the ${chosen.length} ticked have it`}{' '}
                      — only with an email that is actually sent
                    </span>
                  </span>
                </label>
              )}

              {count > 0 &&
                !nothingChosen &&
                (testMode ? (
                  <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
                    <BeakerIcon className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                    <div className="text-sm">
                      <p className="font-medium text-amber-900">Test mode — 1 email to the test address</p>
                      <p className="text-amber-700">
                        Built from {chosen[0]?.display_name}&apos;s data. Nobody real is touched and nothing is
                        queued.
                        {willPush && ' Their push goes to your own phone, if you have the app.'}
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3">
                    <ExclamationTriangleIcon className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
                    <div className="text-sm">
                      <p className="font-medium text-red-900">
                        Live send — {chosen.length.toLocaleString()} ticked recipient
                        {chosen.length === 1 ? '' : 's'}
                      </p>
                      <p className="text-red-700">
                        This goes to actual people. There is no undo.
                        {willPush && chosenWithApp > 0 &&
                          ` Up to ${chosenWithApp} also get a push on their phone.`}
                      </p>
                    </div>
                  </div>
                ))}

              {/*
              No type-to-confirm. Switching to live is itself the deliberate act, the red panel
              above states the number, and a second gate on the same screen only reads as noise.
              The count is still sent as expected_count and the server still refuses a send that
              has grown since - the guard that matters is the one against a stale number, not
              against the operator.
              */}
            </>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-5 py-4">
          {result && (
            <span className="mr-auto flex items-center gap-1.5 text-sm text-emerald-700">
              <CheckCircleIcon className="h-4 w-4" />
              {result}
            </span>
          )}
          <button
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm text-slate-700 transition hover:bg-slate-50"
          >
            Close
          </button>

          {/* Mark as sent, on the focus card's email only - it is the one whose rules and backlog
              have actually been gone through. */}
          {tab === 'waiting' && email.focus && count > 0 && (
            <button
              onClick={handleMark}
              disabled={busy || nothingChosen}
              title="Mark the ticked rows as sent without emailing anyone"
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Mark {chosen.length} as sent
            </button>
          )}

          {/* The history tab is a record, not a control. Nothing on it can be acted on, so the
              send button is absent rather than disabled - a greyed-out send invites a hunt for
              what would enable it. */}
          {tab === 'waiting' && (
          <button
            onClick={handleSend}
            disabled={loading || busy || nothingChosen}
            className={`flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium text-white transition disabled:cursor-not-allowed disabled:opacity-40 ${
              testMode ? 'bg-slate-700 hover:bg-slate-800' : 'bg-red-600 hover:bg-red-700'
            }`}
          >
            <PaperAirplaneIcon className="h-4 w-4" />
            {/* Always names the number it is about to send to, so "all" versus "the ticked ones"
                is never something the operator has to remember. */}
            {busy ? 'Working…' : testMode ? 'Send test' : `Send live to ${chosen.length}`}
          </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ======================================================================================
// Page
// ======================================================================================

export default function EmailsPage() {
  const router = useRouter();

  /* Not persisted and not read from storage - see the header. Every page load starts armed. */
  const [testMode, setTestMode] = useState(true);

  const [competitions, setCompetitions] = useState<AdminCompetition[]>([]);
  const [competitionId, setCompetitionId] = useState<number | null>(null);
  /* Per the picked competition, for the table. */
  const [counts, setCounts] = useState<Record<string, EmailCount>>({});
  /* Bumped per email after a send or a mark. Each card watches its own entry and re-counts, so
     acting on one card does not re-query the others. */
  const [reloadTokens, setReloadTokens] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<{ email: OutlineEmail; scopeAll: boolean } | null>(null);

  /*
  A fresher count for one card, taken from the panel it opened. Set on every platform-wide preview
  and handed straight back down, so a card cannot go on advertising people the panel has just
  found do not qualify. A new object per preview, so the same number lands twice.
  */
  const [corrections, setCorrections] = useState<Record<string, { waiting: number; competitions: number | null }>>({});

  /* What each card last counted, reported back as it counts. Only used for the ordering below. */
  const [stats, setStats] = useState<Record<string, { waiting: number; sent: number }>>({});
  const noteCount = useCallback(
    (key: string, stat: { waiting: number; sent: number }) => {
      setStats((prev) => ({ ...prev, [key]: stat }));
      setPendingSort(true);
    },
    []
  );

  /* Stable: the panel's preview effect depends on this, and a fresh function each render would
     re-run the candidate query in a loop. */
  const noteWaiting = useCallback(
    (key: string, waiting: number, competitions: number | null) =>
      setCorrections((prev) => ({ ...prev, [key]: { waiting, competitions } })),
    []
  );

  /*
  EVERY COUNT REORDERS (2026-10-23). It used to be Refresh all only, so a card did not jump under
  the cursor of whoever had just pressed its own Count. That was the right call while the order was
  only "most waiting first"; it is now the send order, and a stale send order is the worse failure -
  sending one email changes another's count through the quiet period.

  Applied once every card has reported at least once, so the first Refresh all still settles in one
  move. Before that, outline order.
  */
  const [order, setOrder] = useState<string[]>([]);
  const [pendingSort, setPendingSort] = useState(false);

  /* Today's sending against the daily allowance. Counted on arrival, unlike the cards: it is one
     query over two days rather than a pass per email, and it is the number you want before
     deciding which backlog to spend the day's sends on. */
  const [volume, setVolume] = useState<EmailVolumeResponse | null>(null);


  useEffect(() => {
    if (!pendingSort || FOCUS.some((e) => stats[e.key] === undefined)) return;
    /* Emails with people waiting, in send order, above everything with nobody waiting. */
    const rank = (row: { key: string; waiting: number }) => {
      const p = OUTLINE.find((e) => e.key === row.key)?.priority;
      return p !== undefined && row.waiting > 0 ? p : Infinity;
    };
    setOrder(
      FOCUS.map((e, index) => ({ key: e.key, index, ...stats[e.key] }))
        /* Among the emails with nobody waiting, the ones actually running sit above the ones that
           have never sent anything, which is the difference between caught up and not wired up. */
        .sort((a, b) => rank(a) - rank(b) || b.waiting - a.waiting || b.sent - a.sent || a.index - b.index)
        .map((row) => row.key)
    );
    setPendingSort(false);
  }, [pendingSort, stats]);

  const orderedFocus = useMemo(() => {
    if (order.length === 0) return FOCUS;
    return [...FOCUS].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  }, [order]);

  const competition = useMemo(
    () => competitions.find((c) => c.id === competitionId) ?? null,
    [competitions, competitionId]
  );

  const loadCompetitions = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await adminApi.getCompetitions();
      if (res.return_code === 'SUCCESS' && res.competitions) {
        setCompetitions(res.competitions);
        setCompetitionId((current) => current ?? res.competitions?.[0]?.id ?? null);
      } else if (res.return_code !== 'UNAUTHORIZED' && res.return_code !== 'TOKEN_EXPIRED') {
        setError(res.message || 'Could not load competitions');
      }
    } catch {
      setError(`Could not reach ${apiBaseUrl}. The server may be down.`);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadCounts = useCallback(async (id: number) => {
    try {
      // Only what the table still shows - the carded emails count themselves, on request.
      const res = await adminApi.getEmailTargets(id, REMAINING.map((e) => e.key));
      setCounts(res.return_code === 'SUCCESS' && res.counts ? res.counts : {});
    } catch {
      setCounts({});
    }
  }, []);

  /* Failure leaves the strip absent rather than showing zeros. A budget that reads "0 sent, 100
     left" because the query fell over is the one mistake this must not make. */
  const loadVolume = useCallback(async () => {
    try {
      const res = await adminApi.getEmailVolume();
      setVolume(res.return_code === 'SUCCESS' ? res : null);
    } catch {
      setVolume(null);
    }
  }, []);

  useEffect(() => {
    if (!getToken()) {
      router.replace('/login');
      return;
    }
    loadCompetitions();
    loadVolume();
  }, [router, loadCompetitions, loadVolume]);

  useEffect(() => {
    if (competitionId !== null) loadCounts(competitionId);
  }, [competitionId, loadCounts]);

  /*
  Count everything. Ten cards is ten candidate queries at roughly 24ms each - about a quarter of a
  second, and the same total work as pressing every card's own button. Cheap enough that arriving
  at the screen and counting the lot is the normal way in; the per-card button is what stops an
  action on one card paying for the other nine.
  */
  const refreshCounts = () => {
    if (REMAINING.length > 0 && competitionId !== null) loadCounts(competitionId);
    loadVolume();
    setPendingSort(true);
    setReloadTokens((prev) => {
      const next = { ...prev };
      for (const e of FOCUS) next[e.key] = (next[e.key] ?? 0) + 1;
      return next;
    });
  };


  return (
    <div className="min-h-screen">
      {/* Refresh all, the live switch and Broadcast are on the control bar below rather than up
          here: they are this screen's controls, not navigation, and in the nav bar they read as
          chrome and sat at a lower priority than the live switch they belong beside. */}
      <AdminHeader />

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-8">
        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>
        )}

        {/*
        THE CONTROL BAR. The three things an operator does on arriving - refresh the numbers, arm
        or disarm sending, write a broadcast - sit together at the same size, because they are the
        same kind of decision. Two of them used to be small buttons in the nav bar, which read as
        chrome rather than as the controls for this screen.

        Colour is carried by the mode strip and the live label alone. A full red panel behind all
        three made the other two look like part of the warning.
        */}
        <div className="flex flex-wrap items-stretch gap-3 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className={`w-1 shrink-0 ${testMode ? 'bg-amber-400' : 'bg-red-500'}`} />

          <div className="flex min-w-[16rem] flex-1 items-center gap-2.5 py-3">
            {testMode ? (
              <BeakerIcon className="h-5 w-5 shrink-0 text-amber-600" />
            ) : (
              <ExclamationTriangleIcon className="h-5 w-5 shrink-0 text-red-600" />
            )}
            <div className="text-sm">
              {testMode ? (
                <>
                  <p className="font-medium text-slate-900">Test mode on</p>
                  <p className="text-slate-500">One copy to the test address. Nothing queued, nobody touched.</p>
                </>
              ) : (
                <>
                  <p className="font-medium text-red-800">Live sending</p>
                  <p className="text-slate-500">Emails go to real people. Resets to test on refresh.</p>
                </>
              )}
            </div>
          </div>

          {/*
          TODAY'S BUDGET. On the control bar rather than on a card, because it is not about any one
          email - it is the constraint every card on this screen is spending, and the question asked
          before choosing which backlog to send.

          Yesterday sits beside it as the only cheap comparison that means anything: "11" alone says
          nothing about whether today is busy. Absent entirely if the query failed - a strip reading
          "0 sent, 100 left" because the server was down is worse than no strip.

          THE HEDGE IS NOW CONDITIONAL. It used to be permanent, because test copies queued nothing
          and transactional mail was never queued, so the figure was always an upper bound. Both are
          counted now - deliver() writes a row per provider call to email_send_log - so the hedge
          drops itself once the log covers a whole day. `logging_covers_today` is false only on the
          day logging was switched on, whose earlier hours are still counted the old way.
          */}
          {volume?.today && (
            <div className="flex items-center gap-5 border-slate-200 px-4 py-3 sm:border-l">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Sent today</p>
                <p className="text-lg font-semibold leading-tight text-slate-900">
                  {volume.today.sent}
                  <span className="ml-2 text-sm font-normal text-slate-500">
                    yesterday {volume.yesterday?.sent ?? '—'}
                  </span>
                </p>
              </div>

              <div
                title={
                  volume.logging_covers_today
                    ? 'Counts every send, including test copies and account mail. The provider’s quota day may not line up exactly with the UK day.'
                    : 'Part of today was counted before per-send logging began, so test copies and account mail sent earlier today are missing. The real headroom is this or less. Accurate from tomorrow.'
                }
              >
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Left today</p>
                <p
                  className={`text-lg font-semibold leading-tight ${
                    (volume.remaining_estimate ?? 0) === 0
                      ? 'text-red-700'
                      : (volume.remaining_estimate ?? 0) <= LOW_ALLOWANCE
                        ? 'text-amber-700'
                        : 'text-slate-900'
                  }`}
                >
                  {volume.logging_covers_today ? '' : '~'}{volume.remaining_estimate ?? 0}
                  <span className="ml-2 text-sm font-normal text-slate-500">
                    of {volume.daily_limit ?? 0}
                    {volume.logging_covers_today ? '' : ' · estimate'}
                  </span>
                </p>
              </div>

              {/* Amber from 80%: a month is too long a window to notice only at the limit. */}
              {volume.monthly_limit !== undefined && volume.last_30_days_sent !== undefined && (
                <div title="Every send in the last 30 days, against the provider's monthly allowance. Rolling, so near the billing reset it can only over-state what has been used.">
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Last 30 days</p>
                  <p
                    className={`text-lg font-semibold leading-tight ${
                      volume.last_30_days_sent >= volume.monthly_limit
                        ? 'text-red-700'
                        : volume.last_30_days_sent >= volume.monthly_limit * 0.8
                          ? 'text-amber-700'
                          : 'text-slate-900'
                    }`}
                  >
                    {volume.last_30_days_sent.toLocaleString()}
                    <span className="ml-2 text-sm font-normal text-slate-500">
                      of {volume.monthly_limit.toLocaleString()}
                    </span>
                  </p>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 px-4 py-3">
            <button
              onClick={refreshCounts}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              <ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh all
            </button>

            <button
              onClick={() => setTestMode((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-sm font-medium transition ${
                testMode
                  ? 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  : 'border-red-600 bg-red-600 text-white hover:bg-red-700'
              }`}
            >
              {testMode ? <ExclamationTriangleIcon className="h-4 w-4" /> : <BeakerIcon className="h-4 w-4" />}
              {testMode ? 'Switch to live' : 'Back to test'}
            </button>

            {/* Broadcast has its own screen: it carries typed text and needs an audience count and
                a confirmation before sending, which would be noise on every card here. */}
            <Link
              href="/dashboard/emails/broadcast"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
            >
              <MegaphoneIcon className="h-4 w-4" />
              Broadcast
            </Link>
          </div>
        </div>

        {/* ============================================================================
            One card per email taken up so far. Each counts itself, on request.
            ============================================================================ */}
        {orderedFocus.map((email) => (
          <FocusCard
            key={email.key}
            email={email}
            reloadToken={reloadTokens[email.key] ?? 0}
            onCounted={noteCount}
            correction={corrections[email.key] ?? null}
            onOpen={() => setOpen({ email, scopeAll: true })}
          />
        ))}

        {/*
        The picker and the table below only exist for emails that have not been taken up yet.
        Every email now has a card, so REMAINING is empty and both disappear - rather than leaving
        a dropdown that narrows nothing above a table with only headers in it. They come back on
        their own if an email is ever added to the outline without a card.
        */}
        {REMAINING.length > 0 && (
          <>
        {/* Competition picker */}
        <div className="flex flex-wrap items-center gap-3">
          <label htmlFor="competition" className="text-sm font-medium text-slate-700">
            Competition
          </label>
          <select
            id="competition"
            value={competitionId ?? ''}
            onChange={(e) => setCompetitionId(Number(e.target.value))}
            disabled={competitions.length === 0}
            className="max-w-xs rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 disabled:opacity-50"
          >
            {competitions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} (#{c.id})
              </option>
            ))}
          </select>
          <span className="text-xs text-slate-400">
            Applies to the table below. Platform-wide rows ignore it, and so does the card above.
          </span>
        </div>

        {/* The outline */}
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <h2 className="flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
            <span className="h-1.5 w-1.5 rounded-full bg-indigo-400" />
            Still to work through
          </h2>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-3 font-semibold">Consumer</th>
                  <th className="px-4 py-3 font-semibold">Section</th>
                  <th className="px-4 py-3 font-semibold">Email</th>
                  <th className="px-4 py-3 text-right font-semibold">Recipients</th>
                  <th className="px-4 py-3 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {REMAINING.map((email) => {
                  // undefined means the server did not work this one out - not the same as zero.
                  const c = counts[email.key];
                  return (
                    <tr key={email.key} className="transition hover:bg-slate-50">
                      <td className="px-4 py-3 text-slate-600">{email.consumer}</td>
                      <td className="px-4 py-3">
                        <SectionTag section={email.section} />
                      </td>
                      <td className="px-4 py-3">
                        <span className="font-medium text-slate-900">{email.name}</span>
                        {email.push && (
                          <span
                            className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500"
                            title="Marked for mobile notification on the outline"
                          >
                            push
                          </span>
                        )}
                        {email.note && <span className="ml-2 text-xs italic text-slate-400">{email.note}</span>}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-600">
                        {c ? (
                          c.waiting.toLocaleString()
                        ) : (
                          <span className="text-slate-300" title="Not worked out yet">
                            —
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {(competition || !email.scoped) && (
                          <button
                            onClick={() => setOpen({ email, scopeAll: false })}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 transition hover:bg-slate-50"
                          >
                            <EyeIcon className="h-4 w-4" />
                            Preview
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
          </>
        )}
      </main>

      {open && (competition || !open.email.scoped || open.scopeAll) && (
        <SendPanel
          email={open.email}
          competition={competition}
          competitions={competitions}
          scopeAll={open.scopeAll}
          testMode={testMode}
          onClose={() => setOpen(null)}
          /* Every card, not just this one: a live send puts its recipients into the quiet period, which
              takes them off every other card's count. */
          onChanged={refreshCounts}
          onWaiting={noteWaiting}
        />
      )}
    </div>
  );
}
