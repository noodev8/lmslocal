/*
=======================================================================================================================================
API Route: get-user-dashboard
=======================================================================================================================================
Method: POST
Purpose: Unified user dashboard API that returns ALL competitions and data for a user, combining organizer and participant perspectives
=======================================================================================================================================
Request Payload:
{}

Success Response (ALWAYS HTTP 200):
{
  "return_code": "SUCCESS",
  "user": {                                     // object, current user information for cross-client sync
    "id": 1,                                    // integer, user ID
    "display_name": "John Smith",               // string, user's global display name
    "email": "john@example.com",                // string, user's email
    "email_verified": true,                     // boolean, email verification status
    "can_create_games": ["lms"],                // string[], games this user may create - Matchday only
                                                //   while in preview (services/gameType.js)
    "can_host_party": false                     // boolean, may host a Matchday Party - only while in
                                                //   preview (services/mdParty.js); not a competition
  },
  "competitions": [
    {
      "id": 123,                                // integer, unique competition ID
      "name": "Premier League LMS",             // string, competition name
      "description": "Annual competition",       // string, competition description
      "status": "ACTIVE",                       // string, competition status
      "game_type": "lms",                       // string, 'lms' or 'matchday'. Only games the client
                                                //   declared in X-Game-Types are returned, in this list
                                                //   and in the promoted one; no header means 'lms' only
      "end_rule": null,                         // string|null, Matchday: 'points' or 'rounds'
      "end_value": null,                        // integer|null, Matchday: the target or round count
      "matchday": null,                         // object|null - Matchday only:
                                                //   { players, position, total, provisional,
                                                //     predicted (this round), rounds_settled,
                                                //     leader: {display_name, total}, first_place: [] }
                                                //   position/total null when the user only organises.
                                                //   needs_pick for Matchday = nothing backed yet in an
                                                //   open round (skipping is allowed)
      "lives_per_player": 1,                    // integer, lives per player
      "no_team_twice": true,                    // boolean, team reuse restriction
      "invite_code": "1234",                    // string, join code; the competition's only public identity
      "team_list_id": 1,                        // integer, team list ID
      "team_list_name": "Premier League",      // string, team list name
      "created_at": "2025-01-01T12:00:00Z",    // string, ISO creation datetime
      "player_count": 15,                       // integer, active players in competition
      "current_round": 3,                       // integer, current round number
      "total_rounds": 10,                       // integer, total rounds created
      "is_complete": false,                     // boolean, competition finished
      "is_organiser": true,                     // boolean, user is organizer
      "is_participant": true,                   // boolean, user is participating
      "user_status": "active",                  // string, user's participation status (null if not participating)
      "lives_remaining": 2,                     // integer, user's remaining lives (null if not participating)
      "joined_at": "2025-01-01T12:00:00Z",     // string, when user joined (null if not participating)
      "manage_results": true,                   // boolean, delegated permission to manage results (null if not participating)
      "manage_fixtures": false,                 // boolean, delegated permission to manage fixtures (null if not participating)
      "manage_players": false,                  // boolean, delegated permission to manage players (null if not participating)
      "needs_pick": true,                       // boolean, user needs to make pick (null if not participating)
      "current_pick": {                         // object, user's current pick (null if not participating or no pick)
        "team": "MAN",                          // string, picked team short name
        "team_full_name": "Manchester United", // string, full team name
        "fixture": "Manchester United v Liverpool" // string, fixture description
      },
      "history": [                              // array, user's pick history (empty if not participating)
        {
          "round_number": 1,                    // integer, round number
          "pick_team": "CHE",                   // string, team picked
          "pick_team_full_name": "Chelsea",    // string, full team name
          "fixture": "Chelsea vs Arsenal",     // string, fixture description
          "pick_result": "win",                 // string, result: 'win', 'loss', 'no_pick', 'pending'
          "lock_time": "2025-01-01T15:00:00Z"  // string, when round locked
        }
      ]
    }
  ],
  "promoted_competitions": [                    // array, promoted competitions user is NOT in (can join)
    {
      "id": 456,                                // integer, competition ID
      "name": "Winter Premier League LMS",      // string, competition name
      "venue_name": "The Red Lion",             // string, venue name
      "city": "Manchester",                     // string, city
      "prize_structure": "Winner takes £500",   // string, prize details
      "entry_fee": "5.00",                      // string, entry fee
      "logo_url": "https://...",                // string, logo URL (nullable)
      "player_count": 45,                       // integer, current player count
      "lock_time": "2025-12-01T15:00:00Z"       // string, Round 1 lock time (join deadline)
    }
  ],
  "blocked_joins": {                            // object|null. Null when nothing was blocked, and
                                                // also once the organiser has room again - a
                                                // resolved block is never reported.
    "total": 4,                                 // integer, blocks in the last 7 days. A FLOOR,
                                                // not a headcount - see services/joinBlock.js
    "competitions": [
      {
        "competition_id": 172,                  // integer, competition that turned someone away
        "name": "EKRR AFC",                     // string, competition name
        "count": 4                              // integer, blocks for this competition
      }
    ]
  }
}

Error Response (ALWAYS HTTP 200):
{
  "return_code": "ERROR_TYPE",
  "message": "Descriptive error message"        // string, user-friendly error description
}
=======================================================================================================================================
Return Codes:
"SUCCESS"
"UNAUTHORIZED"
"SERVER_ERROR"
=======================================================================================================================================
*/

const express = require('express');
const { query } = require('../database');
const { verifyToken } = require('../middleware/auth');
const { logApiCall } = require('../utils/apiLogger');
const { getPlaceUsage } = require('../services/placeUsage');
const { clientGameTypes, gamesUserCanCreate } = require('../services/gameType');
const { canHostParty } = require('../services/mdParty');
const { getMatchdayTables } = require('../services/matchdayTable');
const router = express.Router();

router.post('/', verifyToken, async (req, res) => {
  // Log API call if enabled
  logApiCall('get-user-dashboard');
  
  try {
    // Extract authenticated user ID
    const user_id = req.user.id;

    // The games this client can show. Every app version in the wild sends no X-Game-Types header
    // and so gets LMS only: a competition of another game is left out of both lists below rather
    // than handed to a client that would render it as Last Man Standing. docs/matchday.md §7.
    const gameTypes = clientGameTypes(req);

    // === MAIN QUERY: COMPREHENSIVE USER COMPETITION DATA ===
    // Get all competitions where user is organizer OR participant with full context
    const mainQuery = `
      SELECT DISTINCT
        -- === COMPETITION METADATA ===
        c.id,                                   -- Competition identifier
        c.name,                                 -- Competition name
        c.description,                          -- Competition description
        c.logo_url,                            -- Competition logo URL
        c.venue_name,                          -- Venue/organization name
        c.address_line_1,                      -- Address line 1
        c.address_line_2,                      -- Address line 2
        c.city,                                -- City/town
        c.postcode,                            -- Postcode
        c.phone,                               -- Contact phone number
        c.email,                               -- Contact email address
        c.entry_fee,                           -- Entry fee
        c.prize_structure,                     -- Prize structure
        c.status,                              -- Competition status
        c.lives_per_player,                    -- Lives per player setting
        c.no_team_twice,                       -- Team reuse restriction
        c.invite_code,                         -- Join code; the competition's only public identity
        c.team_list_id,                        -- Team list identifier
        c.created_at,                          -- Competition creation time
        c.organiser_id,                        -- Organizer user ID
        c.fixture_service,                     -- Fixture service mode (true=automated, false=manual)
        c.ready_at,                            -- Organiser pressed Ready; null = fixture service waiting on them
        c.game_type,                           -- Which game: 'lms' or 'matchday' (docs/matchday.md)
        c.end_rule,                            -- Matchday: 'points' or 'rounds'; null for LMS
        c.end_value,                           -- Matchday: the target or the number of rounds
        tl.name as team_list_name,             -- Team list name
        
        -- === USER RELATIONSHIP STATUS ===
        CASE WHEN c.organiser_id = $1 THEN true ELSE false END as is_organiser,   -- User is organizer
        CASE WHEN cu.user_id IS NOT NULL THEN true ELSE false END as is_participant, -- User is participant

        -- === PARTICIPATION DATA (null if not participating) ===
        cu.status as user_status,              -- User's competition status
        cu.lives_remaining,                    -- User's remaining lives
        cu.joined_at,                          -- When user joined as participant
        cu.personal_name,                      -- User's personal nickname for this competition
        cu.player_display_name,                -- User's display name as player in this competition

        -- === DELEGATED PERMISSIONS (for non-organizers with management access) ===
        cu.manage_results,                     -- Permission to manage results
        cu.manage_fixtures,                    -- Permission to manage fixtures
        cu.manage_players,                     -- Permission to manage players
        cu.manage_promote,                     -- Permission to manage promotion/marketing

        -- === COMPETITION STATISTICS ===
        COALESCE(player_counts.total_players, 0) as total_players,         -- Total players
        COALESCE(player_counts.active_players, 0) as active_players,       -- Active players remaining
        
        -- === ROUND INFORMATION ===
        -- Coalesced because the join is a LEFT JOIN: a competition created but not yet given
        -- fixtures has no round row, and these came back null. The Flutter client casts both as
        -- non-nullable ints and maps the competition list unguarded, so a single null failed the
        -- player's entire dashboard rather than one entry. Every competition passes through this
        -- state, and an organiser who shares the join code before entering fixtures puts every
        -- player they invite into it. 0 reads as "no round yet" on both clients.
        COALESCE(round_info.current_round, 0) as current_round,   -- Current round number
        COALESCE(round_info.total_rounds, 0) as total_rounds,     -- Total rounds created
        round_info.current_round_lock_time,    -- When current round locks (null before any round)
        -- COALESCE to 0: a round with no fixture rows yet joins to nothing, and the tile treats
        -- zero fixtures as a round still waiting for them rather than as one with nothing left to do.
        COALESCE(fixture_counts.total_fixtures, 0) as total_fixtures,
        COALESCE(fixture_counts.fixtures_with_results, 0) as fixtures_with_results,
        COALESCE(fixture_counts.fixtures_processed, 0) as fixtures_processed,
        round_info.current_round_id,           -- Current round ID for pick stats
        
        -- === PICK STATISTICS FOR CURRENT ROUND ===
        COALESCE(pick_stats.picks_made, 0) as picks_made,         -- Picks made this round
        COALESCE(player_counts.active_players, 0) as picks_required, -- Picks required (active players)
        
        -- === CURRENT PICK INFORMATION ===
        current_pick.team as current_pick_team,                    -- User's current pick team
        current_pick.team_full_name as current_pick_team_full_name, -- Full team name
        current_pick.fixture_info as current_pick_fixture,         -- Fixture description
        
        -- === CALCULATED FIELDS ===
        CASE
          WHEN current_pick.id IS NULL
           AND round_info.current_round IS NOT NULL
           AND cu.user_id IS NOT NULL
           AND round_info.current_round_lock_time > NOW()  -- Round is NOT locked yet
           AND cu.status = 'active'  -- User is still active
          THEN true
          ELSE false
        END as needs_pick,                     -- User needs to make a pick

        CASE WHEN c.status = 'COMPLETE' THEN true ELSE false END as is_complete,  -- Competition finished

        -- === WINNER INFORMATION ===
        c.winner_id,                           -- Winner user ID (null if no winner or draw)
        winner.display_name as winner_name     -- Winner display name

      FROM competition c
      
      -- === JOIN TEAM LIST ===
      LEFT JOIN team_list tl ON c.team_list_id = tl.id
      
      -- === JOIN PARTICIPATION DATA ===
      -- Only includes data if user is participating, null otherwise
      LEFT JOIN competition_user cu ON c.id = cu.competition_id AND cu.user_id = $1
      
      -- === JOIN PLAYER STATISTICS ===
      LEFT JOIN (
        SELECT competition_id, 
               COUNT(*) as total_players,
               COUNT(CASE WHEN status = 'active' THEN 1 END) as active_players
        FROM competition_user 
        GROUP BY competition_id
      ) player_counts ON c.id = player_counts.competition_id
      
      -- === JOIN ROUND INFORMATION ===
      -- DISTINCT ON, not three separate MAX()es. The previous version took MAX(round_number),
      -- MAX(lock_time) and MAX(id) independently, so they could come from different rows: a
      -- competition whose latest round locks earlier than an earlier one reported the current
      -- round number alongside some other round's lock time. That is not hypothetical - it makes
      -- needs_pick (which tests current_round_lock_time > NOW()) claim a pick is due on a round
      -- that has already locked, and any UI showing the lock time state the wrong one.
      -- The window function is evaluated before DISTINCT ON, so total_rounds still counts them all.
      LEFT JOIN (
        SELECT DISTINCT ON (competition_id)
               competition_id,
               round_number as current_round,
               COUNT(*) OVER (PARTITION BY competition_id) as total_rounds,
               lock_time as current_round_lock_time,
               id as current_round_id  -- Current round ID for pick stats
        FROM round
        ORDER BY competition_id, round_number DESC
      ) round_info ON c.id = round_info.competition_id

      -- === JOIN FIXTURE COUNTS FOR THE CURRENT ROUND ===
      -- Without these the dashboard tile cannot tell a round still being played from one whose
      -- results are all in and processed: both look like "locked" when the only inputs are the
      -- round number and its lock time. That was tolerable while the tile said "In play", which
      -- is true throughout, but not once it prompts the organiser to enter results - it went on
      -- saying "Enter results" after every result was entered. See docs/round-state-machine.md §8.
      LEFT JOIN (
        SELECT f.round_id,
               COUNT(*) as total_fixtures,
               COUNT(f.result) as fixtures_with_results,
               COUNT(f.processed) as fixtures_processed
        FROM fixture f
        GROUP BY f.round_id
      ) fixture_counts ON round_info.current_round_id = fixture_counts.round_id

      -- === JOIN PICK STATISTICS FOR CURRENT ROUND ===
      LEFT JOIN (
        SELECT r.competition_id,
               COUNT(p.id) as picks_made
        FROM round r
        INNER JOIN (
          SELECT competition_id, MAX(round_number) as max_round_number
          FROM round
          GROUP BY competition_id
        ) latest_rounds ON r.competition_id = latest_rounds.competition_id
                       AND r.round_number = latest_rounds.max_round_number
        LEFT JOIN pick p ON r.id = p.round_id
        GROUP BY r.competition_id
      ) pick_stats ON c.id = pick_stats.competition_id
      
      -- === JOIN CURRENT PICK (only if user is participating) ===
      LEFT JOIN (
        SELECT
          p.round_id,
          p.user_id,
          p.id,
          p.team,
          t.name as team_full_name,
          CONCAT(f.home_team, ' v ', f.away_team) as fixture_info,
          r.competition_id
        FROM pick p
        JOIN round r ON p.round_id = r.id
        INNER JOIN (
          SELECT competition_id, MAX(round_number) as max_round_number
          FROM round
          GROUP BY competition_id
        ) latest_rounds ON r.competition_id = latest_rounds.competition_id
                       AND r.round_number = latest_rounds.max_round_number
        LEFT JOIN team t ON t.short_name = p.team AND t.is_active = true
        LEFT JOIN fixture f ON p.fixture_id = f.id
        WHERE p.user_id = $1
      ) current_pick ON c.id = current_pick.competition_id

      -- === JOIN WINNER DATA ===
      LEFT JOIN app_user winner ON c.winner_id = winner.id

      WHERE (
        -- User has access as organizer OR participant. An organiser's own hide only counts once
        -- the competition is finished: the web reaches the management screens through this list,
        -- so a live competition must never drop off it (hide-competition.js, 2026-12-31).
        (c.organiser_id = $1 AND (cu.hidden IS NOT TRUE OR c.status <> 'COMPLETE')) OR
        (cu.user_id IS NOT NULL AND (cu.hidden IS NULL OR cu.hidden = false))
      )
      AND c.game_type = ANY($2::text[])        -- only games this client can show
      
      ORDER BY c.created_at DESC
    `;

    const mainResult = await query(mainQuery, [user_id, gameTypes]);


    // === PROMOTE COMPETITIONS WHOSE ROUND 1 HAS LOCKED ===
    // A competition stops accepting new players once Round 1 locks, and its status
    // moves SETUP -> ACTIVE. The invite code is deliberately left in place: it is the
    // competition's identity for its whole life, so a code printed on a poster keeps
    // resolving rather than going dead - or, far worse, being reissued to a different
    // competition and quietly sending people to the wrong one. See §3.1 of
    // docs/player-onboarding.md.
    //
    // Selecting on status rather than on the code's presence matters now the code
    // never disappears: filtering by invite_code would no longer narrow anything and
    // would re-check Round 1 for every competition, finished ones included.
    //
    // This is only a convenience refresh for an organiser looking at their own
    // dashboard. The join gate computes the same condition live from Round 1's lock
    // time and must keep doing so - see §4.2. The nightly /sync-competition-status
    // sweep keeps the stored column honest for organisers who never sign in.
    const setupCompetitionIds = mainResult.rows
      .filter(comp => comp.status === 'SETUP')
      .map(comp => comp.id);

    if (setupCompetitionIds.length > 0) {
      const round1Result = await query(`
        SELECT competition_id, lock_time
        FROM round
        WHERE competition_id = ANY($1) AND round_number = 1
      `, [setupCompetitionIds]);

      // Competitions with no Round 1 row simply do not come back, which matches
      // the old behaviour of skipping them.
      const now = new Date();
      const expiredIds = round1Result.rows
        .filter(row => now >= new Date(row.lock_time))
        .map(row => row.competition_id);

      if (expiredIds.length > 0) {
        // Uppercase ACTIVE to match 'SETUP' and 'COMPLETE'; this line is why
        // production carried a mix of casings.
        await query(`
          UPDATE competition
          SET status = 'ACTIVE'
          WHERE id = ANY($1) AND status = 'SETUP'
        `, [expiredIds]);

        // Reflect the change in the rows we are about to serialise
        const expired = new Set(expiredIds);
        for (const comp of mainResult.rows) {
          if (expired.has(comp.id)) {
            comp.status = 'ACTIVE';
          }
        }
      }
    }

    // === GET PICK HISTORY FOR EVERY COMPETITION IN ONE QUERY ===
    // History is every round before the competition's current one, so each
    // competition carries its own cutoff. The ids and their cutoffs are passed as
    // two parallel arrays and zipped back together with unnest, which keeps the
    // per-competition boundary exact while collapsing what used to be one query
    // per competition into one query in total.
    // LMS only: a Matchday player has no picks, and their history is the table.
    const historyTargets = mainResult.rows.filter(
      comp => comp.game_type === 'lms' && comp.is_participant && comp.current_round && comp.current_round > 1
    );

    const historyByCompetition = new Map();

    if (historyTargets.length > 0) {
      const historyQuery = `
        SELECT
          r.competition_id,                   -- Which competition this round belongs to
          r.round_number,                     -- Round number
          r.lock_time,                        -- When round locked
          p.team as pick_team,                -- Team picked
          t.name as pick_team_full_name,      -- Full team name
          CONCAT(f.home_team, ' v ', f.away_team) as fixture, -- Fixture description
          COALESCE(p.outcome, 'pending') as pick_result       -- Pick result
        FROM round r
        -- One (competition_id, cutoff) pair per competition the user is in
        JOIN unnest($2::int[], $3::int[]) AS target(competition_id, current_round)
          ON target.competition_id = r.competition_id
        LEFT JOIN pick p ON r.id = p.round_id AND p.user_id = $1
        LEFT JOIN team t ON t.short_name = p.team AND t.is_active = true
        LEFT JOIN fixture f ON p.fixture_id = f.id
        WHERE r.round_number < target.current_round
          AND r.round_number IS NOT NULL
        ORDER BY r.competition_id, r.round_number DESC
      `;

      const historyResult = await query(historyQuery, [
        user_id,
        historyTargets.map(comp => comp.id),
        historyTargets.map(comp => Number(comp.current_round))
      ]);

      // Group by competition, preserving the round_number DESC order above
      for (const row of historyResult.rows) {
        if (!historyByCompetition.has(row.competition_id)) {
          historyByCompetition.set(row.competition_id, []);
        }

        historyByCompetition.get(row.competition_id).push({
          round_number: row.round_number,
          pick_team: row.pick_team,
          pick_team_full_name: row.pick_team_full_name || row.pick_team,
          fixture: row.fixture,
          pick_result: row.pick_result === 'WIN' ? 'win' :
                      row.pick_result === 'LOSE' ? 'loss' :
                      row.pick_result === 'NO_PICK' ? 'no_pick' : 'pending',
          lock_time: row.lock_time
        });
      }
    }

    // === MATCHDAY: WHERE THE USER STANDS, FOR EVERY MATCHDAY COMPETITION AT ONCE ===
    // The card's main line is "4th of 12 · 23 pts" and "7 of 10 predicted" (docs/matchday.md
    // §8.1). Two queries however many competitions there are: the tables, from the one place
    // totals are calculated, and this user's prediction count in each latest round.
    const matchdayIds = mainResult.rows.filter(comp => comp.game_type === 'matchday').map(comp => comp.id);
    const matchdayByCompetition = new Map();

    if (matchdayIds.length > 0) {
      const tables = await getMatchdayTables(matchdayIds);

      const predictedResult = await query(`
        SELECT r.competition_id, COUNT(p.id) AS predicted
        FROM round r
        JOIN (
          SELECT competition_id, MAX(round_number) AS latest
          FROM round
          WHERE competition_id = ANY($2::integer[])
          GROUP BY competition_id
        ) l ON l.competition_id = r.competition_id AND l.latest = r.round_number
        LEFT JOIN prediction p ON p.round_id = r.id AND p.user_id = $1
        GROUP BY r.competition_id
      `, [user_id, matchdayIds]);
      const predictedByCompetition = new Map(
        predictedResult.rows.map(row => [row.competition_id, parseInt(row.predicted, 10)])
      );

      for (const id of matchdayIds) {
        const table = tables.get(id);
        const mine = table.rows.find(row => row.user_id === user_id) || null;
        const leader = table.rows[0] || null;
        matchdayByCompetition.set(id, {
          players: table.rows.length,
          position: mine ? mine.position : null,
          total: mine ? mine.total : null,
          provisional: mine ? mine.provisional : false,
          predicted: predictedByCompetition.get(id) || 0,
          rounds_settled: table.rounds_settled,
          leader: leader ? { display_name: leader.display_name, total: leader.total } : null,
          // Everyone in first place. Only meaningful once the game is COMPLETE, where more than
          // one name is a shared win.
          first_place: table.rows.filter(row => row.position === 1).map(row => row.display_name)
        });
      }
    }

    // === BUILD COMPETITION ARRAY ===
    const competitions = [];

    for (const comp of mainResult.rows) {
      // Empty array for non-participants and for anyone still in round 1
      const history = historyByCompetition.get(comp.id) || [];

      // === ASSEMBLE FINAL COMPETITION OBJECT ===

      competitions.push({
        // Competition metadata
        id: comp.id,
        name: comp.name,
        description: comp.description,
        logo_url: comp.logo_url,
        venue_name: comp.venue_name,
        address_line_1: comp.address_line_1,
        address_line_2: comp.address_line_2,
        city: comp.city,
        postcode: comp.postcode,
        phone: comp.phone,
        email: comp.email,
        entry_fee: comp.entry_fee,
        prize_structure: comp.prize_structure,
        status: comp.status,
        lives_per_player: comp.lives_per_player,
        no_team_twice: comp.no_team_twice,
        invite_code: comp.invite_code,
        team_list_id: comp.team_list_id,
        team_list_name: comp.team_list_name,
        created_at: comp.created_at,
        fixture_service: comp.fixture_service,
        ready_at: comp.ready_at,
        game_type: comp.game_type,
        end_rule: comp.end_rule || null,
        end_value: comp.end_value || null,
        // Matchday only, null for LMS: where this user stands. See the batch above.
        matchday: matchdayByCompetition.get(comp.id) || null,

        // Competition statistics
        player_count: parseInt(comp.active_players || 0),
        total_players: parseInt(comp.total_players || 0),
        current_round: comp.current_round,
        current_round_lock_time: comp.current_round_lock_time,
        total_fixtures: parseInt(comp.total_fixtures) || 0,
        fixtures_with_results: parseInt(comp.fixtures_with_results) || 0,
        fixtures_processed: parseInt(comp.fixtures_processed) || 0,
        total_rounds: parseInt(comp.total_rounds || 0),
        is_complete: comp.is_complete,

        // Winner information (only populated if competition is complete)
        winner_id: comp.winner_id || null,
        winner_name: comp.winner_name || null,

        // Pick statistics for current round
        picks_made: parseInt(comp.picks_made || 0),
        picks_required: parseInt(comp.picks_required || 0),
        pick_completion_percentage: comp.picks_required > 0 ? Math.round((comp.picks_made / comp.picks_required) * 100) : 0,
        
        // User relationship
        is_organiser: comp.is_organiser,
        is_participant: comp.is_participant,

        // Participation data (null if not participating)
        user_status: comp.user_status || null,
        lives_remaining: comp.lives_remaining !== null ? parseInt(comp.lives_remaining) : null,
        joined_at: comp.joined_at || null,
        personal_name: comp.personal_name || null,
        player_display_name: comp.player_display_name || null,
        // For Matchday "needs a pick" means nothing backed yet in an open round. Not "fewer than
        // every match": skipping is allowed (docs/matchday.md §1), so a player who skipped two on
        // purpose would otherwise be nagged until kickoff.
        needs_pick: !comp.is_participant
          ? null
          : comp.game_type === 'matchday'
            ? Boolean(
                comp.current_round_lock_time
                && new Date(comp.current_round_lock_time) > new Date()
                && parseInt(comp.total_fixtures || 0, 10) > 0
                && (matchdayByCompetition.get(comp.id)?.predicted || 0) === 0
              )
            : comp.needs_pick,

        // Delegated permissions (null if not participating)
        manage_results: comp.manage_results || null,
        manage_fixtures: comp.manage_fixtures || null,
        manage_players: comp.manage_players || null,
        manage_promote: comp.manage_promote || null,

        // Current pick data (null if not participating or no pick)
        current_pick: comp.current_pick_team ? {
          team: comp.current_pick_team,
          team_full_name: comp.current_pick_team_full_name || comp.current_pick_team,
          fixture: comp.current_pick_fixture || 'TBD'
        } : null,
        
        // Pick history (empty array if not participating)
        history: history
      });
    }

    // === LATEST ROUND STATISTICS ===
    // Get the latest round stats across all competitions user participates in
    let latestRoundStats = null;
    try {
      // Find the most recent round with processed results across all user's competitions
      const latestRoundResult = await query(`
        SELECT DISTINCT
          c.id as competition_id,
          c.name as competition_name,
          r.round_number,
          cu.status as user_status,
          pp.outcome as user_outcome,
          pp.chosen_team,
          r.id as round_id
        FROM competition c
        INNER JOIN competition_user cu ON c.id = cu.competition_id
        INNER JOIN round r ON c.id = r.competition_id
        LEFT JOIN player_progress pp ON r.id = pp.round_id AND pp.player_id = cu.user_id
        WHERE cu.user_id = $1
        AND cu.hidden IS NOT TRUE
        AND r.id IN (
          SELECT round_id
          FROM (
            SELECT round_id,
                   COUNT(*) as total_fixtures,
                   COUNT(CASE WHEN processed IS NOT NULL THEN 1 END) as processed_fixtures
            FROM fixture
            GROUP BY round_id
          ) fixture_stats
          WHERE total_fixtures > 0 AND total_fixtures = processed_fixtures
        )
        ORDER BY r.round_number DESC, c.id DESC
        LIMIT 1
      `, [user_id]);

      if (latestRoundResult.rows.length > 0) {
        const latestRound = latestRoundResult.rows[0];

        // Get statistics for this round
        const roundStatsResult = await query(`
          SELECT
            COUNT(CASE WHEN cu.status = 'out' THEN 1 END) as total_eliminated,
            COUNT(CASE WHEN cu.status = 'active' THEN 1 END) as survivors,
            COUNT(*) as total_players
          FROM competition_user cu
          WHERE cu.competition_id = $1
        `, [latestRound.competition_id]);

        // Get players eliminated in this specific round
        const thisRoundEliminatedResult = await query(`
          SELECT COUNT(DISTINCT pp.player_id) as eliminated_this_round
          FROM player_progress pp
          WHERE pp.round_id = $1
          AND pp.outcome = 'LOSE'
          AND EXISTS (
            SELECT 1 FROM competition_user cu
            WHERE cu.user_id = pp.player_id
            AND cu.competition_id = $2
            AND cu.status = 'out'
          )
        `, [latestRound.round_id, latestRound.competition_id]);

        const stats = roundStatsResult.rows[0];
        const eliminatedThisRound = parseInt(thisRoundEliminatedResult.rows[0].eliminated_this_round) || 0;

        // Always return stats, let frontend decide when to show announcements
        latestRoundStats = {
          competition_id: latestRound.competition_id,
          competition_name: latestRound.competition_name,
          round_number: latestRound.round_number,
          eliminated_this_round: eliminatedThisRound,
          survivors: parseInt(stats.survivors) || 0,
          total_eliminated: parseInt(stats.total_eliminated) || 0,
          total_players: parseInt(stats.total_players) || 0,
          user_outcome: latestRound.user_outcome, // 'WIN', 'LOSE', or null
          user_status: latestRound.user_status, // 'active' or 'out'
          user_picked_team: latestRound.chosen_team
        };
      }
    } catch (error) {
      console.error('Error fetching latest round stats:', error);
      // Don't fail the whole response if round stats fail
    }

    // === PROMOTED COMPETITIONS ===
    // Get competitions marked as promoted that the user is NOT already in
    // Only show if Round 1 lock time hasn't passed (can still join)
    // Order by lock time ASC (most urgent deadline first)
    let promotedCompetitions = [];
    try {
      const promotedQuery = `
        SELECT
          c.id,
          c.name,
          c.description,
          c.venue_name,
          c.city,
          c.prize_structure,
          c.entry_fee,
          c.logo_url,
          c.invite_code,
          COALESCE(player_counts.total_players, 0) as player_count,
          r1.lock_time
        FROM competition c
        -- Get Round 1 lock time
        INNER JOIN round r1 ON c.id = r1.competition_id AND r1.round_number = 1
        -- Get player count
        LEFT JOIN (
          SELECT competition_id, COUNT(*) as total_players
          FROM competition_user
          GROUP BY competition_id
        ) player_counts ON c.id = player_counts.competition_id
        WHERE c.is_promoted = true
          AND r1.lock_time > NOW()
          AND c.game_type = ANY($2::text[])    -- only games this client can show
          AND NOT EXISTS (
            SELECT 1 FROM competition_user cu
            WHERE cu.competition_id = c.id AND cu.user_id = $1
          )
        ORDER BY r1.lock_time ASC
      `;

      const promotedResult = await query(promotedQuery, [user_id, gameTypes]);

      promotedCompetitions = promotedResult.rows.map(row => ({
        id: row.id,
        name: row.name,
        description: row.description || null,
        venue_name: row.venue_name || null,
        city: row.city || null,
        prize_structure: row.prize_structure || null,
        entry_fee: row.entry_fee || null,
        logo_url: row.logo_url || null,
        invite_code: row.invite_code,
        player_count: parseInt(row.player_count || 0),
        lock_time: row.lock_time
      }));
    } catch (error) {
      console.error('Error fetching promoted competitions:', error);
      // Don't fail the whole response if promoted competitions fail
    }

    // === GET USER'S DISPLAY NAME FOR CROSS-CLIENT SYNC ===
    // Fetch latest display_name from database to sync with Flutter/other clients
    const userDataResult = await query(
      `SELECT display_name, email, email_verified FROM app_user WHERE id = $1`,
      [user_id]
    );

    const userData = userDataResult.rows.length > 0 ? {
      id: user_id,
      display_name: userDataResult.rows[0].display_name,
      email: userDataResult.rows[0].email,
      email_verified: userDataResult.rows[0].email_verified,
      // The create wizard asks "Which game?" only when there is more than one answer.
      can_create_games: gamesUserCanCreate(user_id),
      // Matchday Party is not a competition and not a game_type, so it is its own flag rather than
      // a third entry in can_create_games (docs/matchday-party.md §1).
      can_host_party: canHostParty(user_id)
    } : null;

    // === PLAYERS TURNED AWAY BY THE CREDIT LIMIT ===
    // The most valuable thing an organiser can be told and the one they cannot find out for
    // themselves: someone wanted in and could not get in, and only they can fix it. Counted at
    // organiser level rather than per competition because the free limit is counted that way too.
    //
    // Single query, no N+1. Returns null when there is nothing to say, so the frontend renders
    // nothing rather than a reassuring zero.
    // Wrapped because this is an enrichment, not part of the dashboard's job. A missing table,
    // a slow query, anything at all - the organiser still gets their competitions. This is the
    // most-called authenticated route in the product and it must not acquire a new way to fail
    // for the sake of a banner.
    let blockedJoins = null;
    try {
      const blockedResult = await query(`
        SELECT jb.competition_id, c.name AS competition_name, COUNT(*) AS block_count
        FROM   join_block jb
        JOIN   competition c ON c.id = jb.competition_id
        WHERE  jb.organiser_id = $1
          AND  jb.occurred_at > NOW() - INTERVAL '7 days'
        GROUP  BY jb.competition_id, c.name
        ORDER  BY block_count DESC
      `, [user_id]);

      if (blockedResult.rows.length > 0) {
        /*
        A block is history, not a state. Once the organiser buys credits the door is open again
        and the banner is simply wrong - it asks them to fix something they have already fixed.
        So recompute capacity and report nothing unless they are STILL shut. The frontend never
        sees a resolved block.

        Through services/placeUsage.js rather than a COUNT written here. This query used to be its
        own hand-rolled count that included bots, while the join gate excludes them - so a
        bot-seeded organiser could be told they were full by the banner and let players in by the
        gate on the same afternoon.
        */
        const usage = await getPlaceUsage(user_id);

        if (usage.is_blocked) {
          blockedJoins = {
            // Deliberately vague in the UI - see services/joinBlock.js. Repeat visits inside a
            // short window collapse to one row, but this is a floor, never an exact headcount.
            total: blockedResult.rows.reduce((sum, row) => sum + Number(row.block_count), 0),
            competitions: blockedResult.rows.map(row => ({
              competition_id: row.competition_id,
              name: row.competition_name,
              count: Number(row.block_count)
            })),

            // The summary only. The banner says how many places are gone and sends them to
            // billing for the breakdown of where - which is also where the buy button is, and
            // so where the whole answer belongs.
            places_used: usage.used,
            places_limit: usage.limit
          };
        }
      }
    } catch (blockedError) {
      console.error('blocked_joins lookup failed (non-fatal):', blockedError.message);
    }

    // === SUCCESS RESPONSE ===
    res.json({
      return_code: "SUCCESS",
      user: userData,
      competitions: competitions,
      promoted_competitions: promotedCompetitions,
      latest_round_stats: latestRoundStats,
      blocked_joins: blockedJoins
    });

  } catch (error) {
    console.error('Get user dashboard error:', error);
    res.json({
      return_code: "SERVER_ERROR",
      message: "Internal server error"
    });
  }
});

module.exports = router;