/**
 * The messages a Matchday organiser copies from the Promote page into the group chat.
 *
 * Matchday's half of `templates.ts`, whose templates are LMS's: picks, survivors, eliminations,
 * "last one standing". Every line here is in Matchday's words only - predict, points, the table -
 * and never a betting word (docs/matchday.md §2). Built from get-matchday-promote-data, which takes
 * its totals from the same table every player sees.
 *
 * Plain functions of the data, so what a message says can be read straight off this file.
 */

import type { MatchdayPromoteData, MatchdayPromoteMatch } from '@/lib/api';
import { buildInviteMessage, formatLockTime } from '@/lib/templates';

export interface MatchdayMessage {
  id: 'invitation' | 'reminder' | 'results' | 'final';
  name: string;
  content: string;
}

/** "Monday 8pm", "Saturday 12:30pm" - UK time, as a kickoff is a UK kickoff. */
function formatKickoff(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    weekday: 'long',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false,
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  const hour24 = parseInt(get('hour'), 10);
  const minute = parseInt(get('minute'), 10);
  const hour12 = hour24 % 12 || 12;
  const ampm = hour24 >= 12 ? 'pm' : 'am';
  return `${get('weekday')} ${minute > 0 ? `${hour12}:${minute.toString().padStart(2, '0')}` : hour12}${ampm}`;
}

/** "Sam", "Sam and Jo", "Sam, Jo and Ali", "Sam, Jo, Ali and 2 others". */
function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length <= 3) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  const others = names.length - 3;
  return `${names.slice(0, 3).join(', ')} and ${others} other${others === 1 ? '' : 's'}`;
}

/** "18 pts" in a table row, where space is short; "18 points" in a sentence. */
function pts(points: number): string {
  return `${points} pt${points === 1 ? '' : 's'}`;
}

function points(value: number): string {
  return `${value} point${value === 1 ? '' : 's'}`;
}

/**
 * The top of the table, one line each. A shared position is written "=1." so a tie reads as a
 * tie rather than as two people both claiming first.
 */
function tableLines(top: MatchdayPromoteData['table']['top']): string {
  return top
    .map((row, index) => {
      const tied = top.some((other, i) => i !== index && other.position === row.position);
      return `${tied ? '=' : ''}${row.position}. ${row.display_name} - ${pts(row.total)}`;
    })
    .join('\n');
}

/** "after 1 of 4 rounds", or "after 3 rounds" for the two old points-target games. */
function roundsPlayed(data: MatchdayPromoteData): string {
  const played = data.table.rounds_settled;
  const { end_rule, end_value } = data.competition;
  if (end_rule === 'rounds' && end_value) return `after ${played} of ${end_value} rounds`;
  return `after ${played} round${played === 1 ? '' : 's'}`;
}

/** The one line about matches still to play in a part-played round, or nothing. */
function stillToPlayLine(matches: MatchdayPromoteMatch[]): string | null {
  if (matches.length === 0) return null;
  if (matches.length === 1) {
    const only = matches[0];
    const tie = `${only.home_team} v ${only.away_team}`;
    return `⏳ Still to play: ${only.kickoff_time ? `${tie}, ${formatKickoff(only.kickoff_time)}` : tie}`;
  }
  // With several outstanding, the last kickoff is the useful fact: it is when the round settles.
  const last = [...matches].reverse().find(m => m.kickoff_time);
  return `⏳ ${matches.length} matches still to play${last?.kickoff_time ? `, last one ${formatKickoff(last.kickoff_time)}` : ''}`;
}

function invitation(data: MatchdayPromoteData): string {
  return buildInviteMessage({
    competition_name: data.competition.name,
    join_url: data.competition.join_url,
    lock_time: data.current_round?.round_number === 1 ? data.current_round.lock_time : null,
    entry_fee: data.competition.entry_fee,
    prize_structure: data.competition.prize_structure,
    game_type: 'matchday',
    end_rule: data.competition.end_rule,
    end_value: data.competition.end_value,
  });
}

/** The matches for the round, and where to predict them. The LMS pick reminder's shape. */
function reminder(data: MatchdayPromoteData): string {
  const round = data.current_round!;
  const lines = [`⚽ ${data.competition.name} - Round ${round.round_number}`, ''];
  if (round.lock_time) lines.push(`⏰ Predictions lock: ${formatLockTime(round.lock_time)}`, '');
  lines.push(
    '📅 Matches:',
    ...round.matches.map(m => `⚽ ${m.home_team} vs ${m.away_team}`),
    '',
    'Predict the winner of every match before the deadline:',
    data.competition.game_url,
    '',
    'Good luck! 👍',
  );
  return lines.join('\n');
}

/**
 * The latest round with results in: its best score, the top of the table, and - if the round is
 * part-played - what is still to come, so the message does not read as final while somebody's
 * match has not kicked off. When the next round is already open, its deadline goes at the foot.
 */
function results(data: MatchdayPromoteData): string {
  const round = data.results_round!;
  const lines = [
    `📊 ${data.competition.name} - Round ${round.round_number} ${round.settled ? 'results' : 'so far'}`,
    '',
  ];

  if (round.best_points !== null && round.best_names.length > 0) {
    lines.push(`⭐ Best score: ${points(round.best_points)} - ${joinNames(round.best_names)}`);
  }
  const still = stillToPlayLine(round.still_to_play);
  if (still) lines.push(still);
  if (lines.length > 2) lines.push('');

  // A part-played round is already in the totals, marked provisional on the table itself, so the
  // heading says the round is still going rather than claiming a settled count.
  lines.push(round.settled
    ? `🏆 The table ${roundsPlayed(data)}:`
    : `🏆 The table, with Round ${round.round_number} still being played:`);
  lines.push(tableLines(data.table.top), '');

  const next = data.current_round;
  if (next && next.round_number > round.round_number && !next.is_locked && next.lock_time) {
    lines.push(`⏰ Round ${next.round_number} predictions lock: ${formatLockTime(next.lock_time)}`, '');
  }

  lines.push('📊 Full table:', data.competition.table_url);
  return lines.join('\n');
}

/**
 * The game is over. The outcome is the table (docs/matchday.md §4.2): position 1 wins, and a tie
 * there is a shared win that names every winner.
 */
function final(data: MatchdayPromoteData): string {
  const winners = data.winners;
  const lines = [`🏆 ${data.competition.name} - Final table`, ''];
  if (winners && winners.names.length > 0) {
    lines.push(winners.names.length === 1
      ? `${winners.names[0]} wins with ${points(winners.total)}! 🎉`
      : `${joinNames(winners.names)} share the win on ${points(winners.total)}! 🎉`);
    lines.push('');
  }
  const played = data.table.rounds_settled;
  lines.push(
    `After ${played} round${played === 1 ? '' : 's'}:`,
    tableLines(data.table.top),
    '',
    'Thanks to everyone who played.',
    '',
    '📊 Final table:',
    data.competition.table_url,
  );
  return lines.join('\n');
}

/** The messages that are true right now, in the order an organiser would send them. */
export function matchdayMessages(data: MatchdayPromoteData): MatchdayMessage[] {
  const { template_context: show } = data;
  const messages: MatchdayMessage[] = [];
  if (show.show_invitation) messages.push({ id: 'invitation', name: 'Invitation', content: invitation(data) });
  if (show.show_reminder && data.current_round) messages.push({ id: 'reminder', name: 'Prediction reminder', content: reminder(data) });
  if (show.show_results && data.results_round) messages.push({ id: 'results', name: 'Round results', content: results(data) });
  if (show.show_final) messages.push({ id: 'final', name: 'Final table', content: final(data) });
  return messages;
}
