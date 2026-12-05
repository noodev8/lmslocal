/**
 * Marketing Template Library
 *
 * This file contains pre-written message templates for organizers to share their competitions.
 * Templates use variable placeholders that get replaced with real competition data.
 *
 * Variables available:
 * - [COMP_NAME] - Competition name
 * - [ROUND_NUMBER] - Current round number
 * - [PLAYERS_REMAINING] - Active player count
 * - [PLAYERS_ELIMINATED] - Players eliminated this round
 * - [TOP_3_PLAYERS] - Top 5 players formatted list
 * - [PICK_DEADLINE] - Lock time formatted (e.g., "Friday 7pm")
 * - [NEXT_ROUND_INFO] - Next round info message (e.g., "Saturday 15 Jan at 3:00pm" or "Fixtures coming soon")
 * - [FIXTURES] - Upcoming fixture list (for pick reminders)
 * - [FIXTURE_RESULTS] - Fixture-by-fixture breakdown with results (for round updates)
 * - [UNLUCKY_PICK] - The losing team that eliminated the most players (if >= 3 and no tie)
 * - [JOIN_CODE] - Competition invite code
 * - [JOIN_URL] - Full join URL (for pre-launch)
 * - [GAME_URL] - Direct game URL (for active competitions)
 * - [STILL_TO_PLAY] - Fixtures in the current round with no result yet (whole line disappears when there are none)
 * - [TOTAL_PLAYERS] - Total players who ever joined
 * - [PLAYERS_WITHOUT_PICKS] - Count of players who haven't picked
 * - [PICK_PERCENTAGE] - Percentage of players who have picked
 * - [ENTRY_DETAILS] - Entry fee and prize structure (formatted based on competition settings)
 */

import type { GameType, MatchdayEndRule } from '@/lib/api';
import { MATCHDAY_SCORING, endingLabel } from '@/lib/games';

export interface Template {
  id: string;
  name: string;
  category: 'pre_launch' | 'pick_reminder' | 'round_update' | 'winner' | 'draw';
  tone?: 'casual' | 'excited' | 'dramatic' | 'professional' | 'gentle' | 'urgent' | 'critical';
  content: string;
}

export const templates: Template[] = [
  // ==================================================
  // PRE-LAUNCH TEMPLATES (1)
  // ==================================================
  {
    id: 'pre_launch_1',
    name: 'Simple Invitation',
    category: 'pre_launch',
    tone: 'casual',
    // Leads with the link, per docs/player-onboarding.md §2: a player arriving from a message
    // should never have to type anything. The code is in the URL, so repeating it as a second
    // instruction only gives them a choice they don't need.
    content: `[COMP_NAME] — Last Man Standing

Pick one team each round. If they win you're through; draw or lose and you're out.

Join here: [JOIN_URL]

[ENTRY_DETAILS]

First round locks [PICK_DEADLINE].`
  },

  // ==================================================
  // PICK REMINDER TEMPLATE (1)
  // ==================================================
  {
    id: 'pick_reminder',
    name: 'Pick Reminder',
    category: 'pick_reminder',
    tone: 'gentle',
    // [GAME_URL], never the bare home page: a reminder that lands a player on the marketing site
    // asks them to find their own way back to the competition, which is the whole thing this
    // message exists to save them. Same rule as the pre-launch template's [JOIN_URL].
    content: `⚽ [COMP_NAME] - Round [ROUND_NUMBER]

⏰ Round locks: [PICK_DEADLINE]

📅 Fixtures:
[FIXTURES]

Make your pick before the deadline:
[GAME_URL]

Good luck! 👍`
  },

  // ==================================================
  // ROUND UPDATE TEMPLATE (1)
  // ==================================================
  {
    id: 'round_results',
    name: 'Round Results',
    category: 'round_update',
    // [PLAYERS_REMAINING] is the survivor count for the round named above, not a live one, and
    // [STILL_TO_PLAY] names any fixture in the current round that has not been played. A round is
    // routinely part-played - a Saturday slate with one match on the Monday - and this message
    // used to read as though everything was settled while somebody's team had not kicked off.
    content: `💥 Round [ROUND_NUMBER] Results

[ROUND_STATS]
[UNLUCKY_PICK]

[PLAYERS_REMAINING] survivors remain
[STILL_TO_PLAY]

[SURVIVORS_LABEL]
[TOP_3_PLAYERS]

📊 View full standings online:
[GAME_URL]`
  },

  // ==================================================
  // WINNER ANNOUNCEMENT TEMPLATES (2)
  // ==================================================
  {
    id: 'winner_celebratory',
    name: 'Celebratory Winner',
    category: 'winner',
    tone: 'excited',
    content: `🏆👑 WE HAVE A CHAMPION! 👑🏆

[COMP_NAME] is COMPLETE!

After [ROUND_NUMBER] rounds and [TOTAL_PLAYERS] competitors...

🥇 WINNER:
[TOP_3_PLAYERS]

What a competition! Congratulations to our champion and thanks to everyone who played! 🎉

View final standings: [GAME_URL]`
  },
  {
    id: 'winner_professional',
    name: 'Professional Winner',
    category: 'winner',
    tone: 'professional',
    content: `🏆 [COMP_NAME] - Competition Complete

FINAL RESULTS:
After [ROUND_NUMBER] rounds, we have our winner!

CHAMPION:
[TOP_3_PLAYERS]

COMPETITION STATS:
• Total participants: [TOTAL_PLAYERS]
• Rounds completed: [ROUND_NUMBER]

Congratulations to our champion and well played to all competitors.

View final standings: [GAME_URL]`
  },

  // ==================================================
  // DRAW ANNOUNCEMENT TEMPLATE (1)
  // ==================================================
  {
    id: 'draw_announce',
    name: 'Announce Draw',
    category: 'draw',
    tone: 'casual',
    content: `⚽ [COMP_NAME] - Competition Complete

Well, that was close! After [ROUND_NUMBER] rounds, all remaining players went out in the same round.

No winner this time - it's a draw! 🤝

• Total participants: [TOTAL_PLAYERS]
• Rounds completed: [ROUND_NUMBER]

Better luck next time everyone! Thanks for playing.

View final standings: [GAME_URL]`
  }
];

/**
 * The "still to play" line, or nothing at all.
 *
 * One line, never a fixture list. The point is only to stop the message reading as final while
 * somebody's team has not kicked off, and a player who wants the detail has the standings link at
 * the foot of the message. A single outstanding match is worth naming, since that is the common
 * case - a Saturday round with one game held over to the Monday - and knowing which one answers
 * the question the line raises.
 *
 * Returns an empty string when every fixture in the round has a result, and the replacement
 * swallows the blank line with it.
 */
function formatStillToPlay(fixtures: Array<{
  home_team: string;
  away_team: string;
  kickoff?: string | null;
}>): string {
  if (!fixtures || fixtures.length === 0) return '';

  if (fixtures.length === 1) {
    const only = fixtures[0];
    const tie = `${only.home_team} v ${only.away_team}`;
    return `\n\u23F3 Still to play: ${only.kickoff ? `${tie}, ${only.kickoff}` : tie}`;
  }

  // With several outstanding, the latest kickoff is the useful fact: it is when this round settles.
  const last = [...fixtures].reverse().find(fixture => fixture.kickoff);
  const tail = last ? `, last one ${last.kickoff}` : '';
  return `\n\u23F3 ${fixtures.length} games still to play${tail}`;
}

/**
 * Format upcoming fixtures for display (without results)
 */
function formatFixtures(fixtures: Array<{
  home_team: string;
  away_team: string;
  kickoff_time?: string;
}>): string {
  if (!fixtures || fixtures.length === 0) {
    return 'No fixtures available';
  }

  return fixtures.map(f => {
    return `⚽ ${f.home_team} vs ${f.away_team}`;
  }).join('\n');
}

/**
 * Format fixture results for display
 */
function formatFixtureResults(fixtures: Array<{
  home_team: string;
  away_team: string;
  result: string | null;
  outcome: 'home_win' | 'away_win' | 'draw' | 'void' | null;
  survivors: number;
  eliminated: number;
}>): string {
  if (!fixtures || fixtures.length === 0) {
    return 'No fixture results available';
  }

  // Filter out fixtures with no picks
  const fixturesWithPicks = fixtures.filter(f => f.survivors > 0 || f.eliminated > 0);

  if (fixturesWithPicks.length === 0) {
    return 'No players picked any fixtures';
  }

  return fixturesWithPicks.map(f => {
    if (!f.result) {
      return `${f.home_team} vs ${f.away_team} - No result yet`;
    }

    if (f.outcome === 'void') {
      return `⏸️ ${f.home_team} vs ${f.away_team} (Void - not played)
   ✅ ${f.survivors} through`;
    } else if (f.outcome === 'draw') {
      return `💔 ${f.home_team} vs ${f.away_team} (Draw)\n   💔 ${f.eliminated} eliminated`;
    } else if (f.outcome === 'home_win') {
      return `✅ ${f.home_team} vs ${f.away_team} (${f.home_team} won)\n   ✅ ${f.survivors} survived | ❌ ${f.eliminated} eliminated`;
    } else if (f.outcome === 'away_win') {
      return `✅ ${f.home_team} vs ${f.away_team} (${f.away_team} won)\n   ✅ ${f.survivors} survived | ❌ ${f.eliminated} eliminated`;
    } else {
      return `${f.home_team} vs ${f.away_team} - Result pending`;
    }
  }).join('\n\n');
}

/**
 * Replace template variables with actual competition data
 */
export function replaceTemplateVariables(
  template: string,
  data: {
    competition_name: string;
    round_number: number | null;
    players_remaining: number;
    players_eliminated: number;
    top_players: Array<{ display_name: string; lives_remaining: number }>;
    pick_deadline: string | null;
    next_round_info: string | null;
    join_code: string;
    join_url: string;
    game_url: string;
    still_to_play?: Array<{ home_team: string; away_team: string; kickoff?: string | null }>;
    total_players: number;
    players_without_picks: number;
    pick_percentage: number;
    entry_fee?: number | null;
    prize_structure?: string | null;
    fixtures?: Array<{
      home_team: string;
      away_team: string;
      kickoff_time?: string;
    }>;
    fixture_results?: Array<{
      home_team: string;
      away_team: string;
      result: string | null;
      outcome: 'home_win' | 'away_win' | 'draw' | 'void' | null;
      survivors: number;
      eliminated: number;
    }>;
    round_stats?: {
      total_players: number;
      won: number;
      lost: number;
      eliminated: number;
    };
    lives_per_player?: number;
    unlucky_pick?: {
      team: string;
      team_short: string;
      eliminated: number;
    } | null;
  }
): string {
  let result = template;

  // Replace simple variables
  result = result.replace(/\[COMP_NAME\]/g, data.competition_name);
  result = result.replace(/\[ROUND_NUMBER\]/g, data.round_number?.toString() || '?');
  result = result.replace(/\[PLAYERS_REMAINING\]/g, data.players_remaining.toString());
  result = result.replace(/\[PLAYERS_ELIMINATED\]/g, data.players_eliminated.toString());
  result = result.replace(/\[PICK_DEADLINE\]/g, data.pick_deadline || 'TBD');
  result = result.replace(/\[NEXT_ROUND_INFO\]/g, data.next_round_info || 'Fixtures coming soon');
  result = result.replace(/\[JOIN_CODE\]/g, data.join_code);
  result = result.replace(/\[JOIN_URL\]/g, data.join_url);
  result = result.replace(/\[GAME_URL\]/g, data.game_url);
  // Takes the preceding newline with it when there is nothing still to play, so the finished-round
  // message keeps its spacing.
  result = result.replace(/\n\[STILL_TO_PLAY\]/g, formatStillToPlay(data.still_to_play || []));
  result = result.replace(/\[STILL_TO_PLAY\]/g, '');
  result = result.replace(/\[TOTAL_PLAYERS\]/g, data.total_players.toString());
  result = result.replace(/\[PLAYERS_WITHOUT_PICKS\]/g, data.players_without_picks.toString());
  result = result.replace(/\[PICK_PERCENTAGE\]/g, data.pick_percentage.toString());

  // Dynamic survivors label based on count (>5 shows sample, ≤5 shows all)
  const survivorsLabel = data.players_remaining > 5 ? 'Some of our survivors:' : 'Still standing:';
  result = result.replace(/\[SURVIVORS_LABEL\]/g, survivorsLabel);

  result = result.replace(/\[ENTRY_DETAILS\]/g, formatEntryDetails(data.entry_fee, data.prize_structure));

  // Format top players list - only show lives count if competition has multiple lives
  const hasMultipleLives = data.lives_per_player && data.lives_per_player > 1;
  const topPlayersFormatted = data.top_players
    .map((p) => {
      const livesText = hasMultipleLives ? ` (${p.lives_remaining} ${p.lives_remaining === 1 ? 'life' : 'lives'})` : '';
      return `• ${p.display_name}${livesText}`;
    })
    .join('\n');
  result = result.replace(/\[TOP_3_PLAYERS\]/g, topPlayersFormatted || 'No players yet');

  // Format upcoming fixtures (for pick reminders)
  if (data.fixtures) {
    const fixturesFormatted = formatFixtures(data.fixtures);
    result = result.replace(/\[FIXTURES\]/g, fixturesFormatted);
  } else {
    result = result.replace(/\[FIXTURES\]/g, 'Loading fixtures...');
  }

  // Format fixture results
  if (data.fixture_results) {
    const fixtureResultsFormatted = formatFixtureResults(data.fixture_results);
    result = result.replace(/\[FIXTURE_RESULTS\]/g, fixtureResultsFormatted);
  } else {
    result = result.replace(/\[FIXTURE_RESULTS\]/g, 'Loading fixture results...');
  }

  // Format round statistics
  if (data.round_stats) {
    const lostLife = data.round_stats.lost - data.round_stats.eliminated;
    // Only show "lost a life" line if competition has multiple lives (lives_per_player > 1)
    const hasMultipleLives = data.lives_per_player && data.lives_per_player > 1;
    const lostLifeLine = hasMultipleLives ? `\n⚠️ ${lostLife} lost a life` : '';
    const roundStatsFormatted =
      `📊 ${data.round_stats.total_players} played → ${data.round_stats.won} won` +
      lostLifeLine +
      `\n☠️ ${data.round_stats.eliminated} eliminated`;
    result = result.replace(/\[ROUND_STATS\]/g, roundStatsFormatted);
  } else {
    result = result.replace(/\[ROUND_STATS\]/g, `[PLAYERS_ELIMINATED] players eliminated from [COMP_NAME]!`);
  }

  // Format unlucky pick (team that eliminated the most players)
  // Only shown if >= 3 eliminations and no tie for highest
  if (data.unlucky_pick) {
    const unluckyPickFormatted = `😬 Unlucky pick: ${data.unlucky_pick.team} (${data.unlucky_pick.eliminated} players)`;
    result = result.replace(/\[UNLUCKY_PICK\]/g, unluckyPickFormatted);
  } else {
    // Remove the placeholder and any trailing newline if no unlucky pick
    result = result.replace(/\[UNLUCKY_PICK\]\n?/g, '');
  }

  // An optional block that resolved to nothing (entry details on a free competition)
  // leaves the blank line either side of it, so close the gap back to one.
  result = result.replace(/\n{3,}/g, '\n\n');

  return result;
}

/**
 * Entry fee and prizes, as they appear in a shared message. Empty when the competition is free
 * and has no prizes, which is why the caller collapses the gap it leaves behind.
 */
export function formatEntryDetails(
  entry_fee?: number | string | null,
  prize_structure?: string | null
): string {
  const fee = entry_fee ? Number(entry_fee) : 0;
  const lines: string[] = [];
  if (fee > 0) lines.push(`Entry: £${fee.toFixed(2)}`);
  if (prize_structure) lines.push(`Prizes: ${prize_structure}`);
  return lines.join('\n');
}

/**
 * A lock time as a player should read it: UK time, 12-hour, minutes only when there are any
 * ("Friday 14 August at 7:30pm", "Friday 14 August at 3pm"). Fixed to Europe/London rather than
 * the reader's locale — the kickoff is a UK kickoff wherever the organiser happens to be.
 */
export function formatLockTime(lockTime: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false,
  }).formatToParts(new Date(lockTime));

  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  const hour24 = parseInt(get('hour'), 10);
  const minute = parseInt(get('minute'), 10);
  const hour12 = hour24 % 12 || 12;
  const ampm = hour24 >= 12 ? 'pm' : 'am';
  const time = minute > 0 ? `${hour12}:${minute.toString().padStart(2, '0')}${ampm}` : `${hour12}${ampm}`;

  return `${get('weekday')} ${get('day')} ${get('month')} at ${time}`;
}

/**
 * The public join link. Mirrors `get-promote-data.js`, which builds the same URL server-side —
 * the production host is deliberate even in development, because this string is only ever
 * produced to be pasted somewhere a player will open it.
 */
export function buildJoinUrl(inviteCode: string): string {
  return `https://lmslocal.co.uk/join/${inviteCode}`;
}

/**
 * Matchday's invitation (2026-12-01). The same shape as `pre_launch_1` - name and game, how it is
 * played, the link, the money, the deadline - in Matchday's words only (docs/matchday.md §2).
 * Until this existed every Matchday invitation said "Last Man Standing" and gave the LMS rules.
 *
 * Kept out of `templates` on purpose: the promote screen lists that array and its other templates
 * are LMS-worded. The app's copy is `lmslocal-flutter/lib/core/game/invite.dart`; change both.
 */
const MATCHDAY_INVITATION = `[COMP_NAME] — Matchday

Predict the winner of every match each round. [SCORING]. [ENDING]

Join here: [JOIN_URL]

[ENTRY_DETAILS]

First round locks [PICK_DEADLINE].`;

/**
 * How a Matchday game is won, as one sentence. Every game since 2026-11-22 lasts a number of
 * rounds; the two old test competitions with a points target read "First to 20 points wins."
 */
function matchdayEndingSentence(end_rule?: MatchdayEndRule | null, end_value?: number | null): string {
  if (end_rule === 'rounds' && end_value) return `Most points after ${endingLabel(end_rule, end_value)} wins.`;
  if (end_rule === 'points' && end_value) return `${endingLabel(end_rule, end_value)} wins.`;
  return 'Most points wins.';
}

/**
 * The invitation message: for LMS the same `pre_launch_1` template the promote screen renders, for
 * Matchday MATCHDAY_INVITATION. The game dashboard used to hold its own copy of this text, which
 * drifted; anything that offers an invitation to share should come through here.
 */
export function buildInviteMessage(data: {
  competition_name: string;
  join_url: string;
  lock_time?: string | null;
  entry_fee?: number | string | null;
  prize_structure?: string | null;
  /** Unset is LMS, as everywhere. */
  game_type?: GameType | null;
  end_rule?: MatchdayEndRule | null;
  end_value?: number | null;
}): string {
  let result: string;
  if (data.game_type === 'matchday') {
    result = MATCHDAY_INVITATION
      .replace(/\[SCORING\]/g, MATCHDAY_SCORING)
      .replace(/\[ENDING\]/g, matchdayEndingSentence(data.end_rule, data.end_value));
  } else {
    const template = getTemplateById('pre_launch_1');
    if (!template) return '';
    result = template.content;
  }

  result = result.replace(/\[COMP_NAME\]/g, data.competition_name);
  result = result.replace(/\[JOIN_URL\]/g, data.join_url);
  result = result.replace(/\[ENTRY_DETAILS\]/g, formatEntryDetails(data.entry_fee, data.prize_structure));

  // Without a lock time there is no deadline to state, so the line goes rather than promising
  // the player something vague.
  if (data.lock_time) {
    result = result.replace(/\[PICK_DEADLINE\]/g, formatLockTime(data.lock_time));
  } else {
    result = result.replace(/^First round locks \[PICK_DEADLINE\]\.$/m, '');
  }

  return result.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Get templates for a specific category
 */
export function getTemplatesByCategory(category: Template['category']): Template[] {
  return templates.filter(t => t.category === category);
}

/**
 * Get template by ID
 */
export function getTemplateById(id: string): Template | undefined {
  return templates.find(t => t.id === id);
}
