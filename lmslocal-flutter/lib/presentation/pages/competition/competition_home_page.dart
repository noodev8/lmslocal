import 'package:material_ui/material_ui.dart';
import 'package:go_router/go_router.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:lmslocal_flutter/core/constants/app_constants.dart';
import 'package:lmslocal_flutter/core/game/round_state.dart';
import 'package:lmslocal_flutter/core/services/review_prompt.dart';
import 'package:lmslocal_flutter/core/theme/coupon_theme.dart';
import 'package:lmslocal_flutter/data/data_sources/remote/api_client.dart';
import 'package:lmslocal_flutter/data/data_sources/remote/competition_remote_data_source.dart';
import 'package:lmslocal_flutter/data/data_sources/remote/dashboard_remote_data_source.dart';
import 'package:lmslocal_flutter/domain/entities/competition.dart';
import 'package:lmslocal_flutter/domain/entities/pick_statistics.dart';
import 'package:lmslocal_flutter/domain/entities/round_info.dart';
import 'package:lmslocal_flutter/domain/entities/round_statistics.dart';
import 'package:lmslocal_flutter/core/theme/game_theme.dart';
import 'package:lmslocal_flutter/presentation/pages/competition/widgets/players_active_block.dart';
import 'package:lmslocal_flutter/presentation/pages/competition/widgets/player_status_block.dart';
import 'package:lmslocal_flutter/presentation/pages/competition/widgets/pick_status_card.dart';
import 'package:lmslocal_flutter/presentation/pages/competition/widgets/round_results_card.dart';
import 'package:lmslocal_flutter/presentation/pages/competition/widgets/complete_banner.dart';
import 'package:lmslocal_flutter/presentation/pages/competition/widgets/invite_block.dart';
import 'package:lmslocal_flutter/presentation/pages/competition/widgets/unpicked_players_sheet.dart';
import 'package:lmslocal_flutter/presentation/pages/competition/widgets/your_pick_block.dart';
import 'package:lmslocal_flutter/data/data_sources/remote/pick_remote_data_source.dart';
import 'package:lmslocal_flutter/data/data_sources/remote/standings_remote_data_source.dart';
import 'package:lmslocal_flutter/presentation/bloc/auth/auth_bloc.dart';
import 'package:lmslocal_flutter/presentation/bloc/auth/auth_state.dart';

/// Competition home page - Overview of a specific competition
/// Shows competition details, current round, picks, etc.
class CompetitionHomePage extends StatefulWidget {
  final String competitionId;
  final Object? initialCompetition;

  /// Switches the shell to the Play tab. Supplied by
  /// `CompetitionNavigationPage`, because the pick block's whole value is being
  /// one tap from the screen that changes the pick.
  final VoidCallback? onGoToPlay;

  /// Switches the shell to Standings — where an eliminated player's own row,
  /// and the round they went out in, are.
  final VoidCallback? onGoToStandings;

  const CompetitionHomePage({
    super.key,
    required this.competitionId,
    this.initialCompetition,
    this.onGoToPlay,
    this.onGoToStandings,
  });

  @override
  State<CompetitionHomePage> createState() => _CompetitionHomePageState();
}

class _CompetitionHomePageState extends State<CompetitionHomePage> {
  late CompetitionRemoteDataSource _competitionDataSource;
  late DashboardRemoteDataSource _dashboardDataSource;
  late PickRemoteDataSource _pickDataSource;
  late StandingsRemoteDataSource _standingsDataSource;

  Competition? _competition;
  RoundInfo? _currentRound;
  PickStatistics? _pickStats;
  RoundStatistics? _roundStats;

  /// The player's own pick for the current round, fetched fresh rather than read
  /// off the cached dashboard payload — `competition.currentPick` is a snapshot
  /// taken before they picked, and this screen is where they come back to check.
  CurrentPick? _myPick;

  /// Whether the pick fetch has returned. Without it the block would render its
  /// "Not picked yet" state for a moment on every load — telling a player who
  /// has picked that they haven't, which is the one thing it must never do.
  bool _myPickLoaded = false;

  /// What the pick came to, once the round has been processed.
  PickOutcome _myOutcome = PickOutcome.unknown;

  /// For a player who is out: the pick that ended it, and the round it was.
  /// Held apart from `_myPick` because it belongs to an earlier round — usually
  /// not the one the rest of the screen is describing.
  CurrentPick? _knockoutPick;
  int? _knockoutRound;

  bool _isLoading = true;

  /// Whether the ABOUT block is open, once the competition is under way and it
  /// has collapsed. Deliberately screen state and nothing more: a per-player
  /// stored flag would be a table and a migration for a few lines of text.
  bool _aboutOpen = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    // Use initial competition if provided (from dashboard navigation)
    if (widget.initialCompetition != null &&
        widget.initialCompetition is Competition) {
      _competition = widget.initialCompetition as Competition;
      _isLoading = false; // We have basic data, don't show spinner
    }
    _initializeData();
  }

  Future<void> _initializeData() async {
    final apiClient = context.read<ApiClient>();
    final prefs = await SharedPreferences.getInstance();

    _competitionDataSource = CompetitionRemoteDataSource(
      apiClient: apiClient,
      prefs: prefs,
    );
    _dashboardDataSource = DashboardRemoteDataSource(
      apiClient: apiClient,
      prefs: prefs,
    );
    _pickDataSource = PickRemoteDataSource(apiClient: apiClient);
    _standingsDataSource = StandingsRemoteDataSource(apiClient: apiClient);

    await _loadCompetitionData();
  }

  Future<void> _loadCompetitionData({bool forceRefresh = false}) async {
    if (!forceRefresh) {
      // Only show loading if we don't already have competition data
      if (_competition == null) {
        setState(() {
          _isLoading = true;
          _error = null;
        });
      }
    }

    try {
      // Get competition data (either reload or use existing)
      Competition competition;
      if (_competition != null && !forceRefresh) {
        // Use existing competition data
        competition = _competition!;
      } else {
        // Load from cache/API
        final dashboardData = await _dashboardDataSource.getUserDashboard(
          forceRefresh: forceRefresh,
        );

        competition = dashboardData.competitions.firstWhere(
          (c) => c.id.toString() == widget.competitionId,
          orElse: () => throw Exception('Competition not found'),
        );
      }

      final rounds = await _competitionDataSource.getRounds(
        competitionId: competition.id,
        forceRefresh: forceRefresh,
      );

      RoundInfo? currentRound;
      PickStatistics? pickStats;
      RoundStatistics? roundStats;
      CurrentPick? myPick;
      var myPickLoaded = false;
      var myOutcome = PickOutcome.unknown;
      CurrentPick? knockoutPick;
      int? knockoutRound;

      if (rounds.isNotEmpty) {
        currentRound = rounds.first;

        final isStillIn = competition.userStatus?.toLowerCase() == 'active';

        if (competition.isParticipant && !isStillIn) {
          // An eliminated player has no pick in the current round — often not
          // even a round of their own on screen, since a new one starts while
          // they are out. What they have is the pick that ended it.
          final knockout = await _fetchKnockout(competition.id);
          knockoutPick = knockout?.pick;
          knockoutRound = knockout?.round;
          myPickLoaded = true;
        } else if (competition.isParticipant) {
          try {
            myPick = await _pickDataSource.getCurrentPickDetail(
              currentRound.id,
            );
            myPickLoaded = true;
          } catch (e) {
            // Non-fatal: the rest of the screen is still worth showing. The
            // block stays hidden rather than claiming no pick was made.
          }

          // Only on a settled round, and only if they picked. `/get-current-pick`
          // does not carry the outcome, and `/get-user-dashboard`'s history is no
          // use either — it only covers rounds *before* the current one, so the
          // round that just finished is exactly the one missing from it.
          // `/get-player-history` returns every round with its outcome, so the
          // extra call is confined to the case that needs it.
          if (myPick != null &&
              _roundStateFor(competition, currentRound).phase ==
                  RoundPhase.complete) {
            myOutcome = await _fetchOutcome(
              competition.id,
              currentRound.roundNumber,
            );

            // The one moment we ask for a store review: this round has settled
            // and this player won it. Here rather than anywhere else because
            // this is the only place that holds all three facts at once — the
            // round is complete, the player is still in, and the outcome is
            // known. `ReviewPrompt` carries the rest of the rules and its own
            // once-per-competition gate, so a rebuild or a pull-to-refresh
            // reaching this line again asks nothing.
            await ReviewPrompt.maybeAsk(
              competitionId: competition.id,
              roundNumber: currentRound.roundNumber,
              // A win, never merely `isStillIn`: surviving on a lost life is
              // bad news, and an eliminated player never reaches this branch
              // at all.
              survivedCleanly: myOutcome == PickOutcome.won,
            );
          }
        }

        if (!currentRound.isLocked) {
          try {
            pickStats = await _competitionDataSource.getPickStatistics(
              competitionId: competition.id,
              roundNumber: currentRound.roundNumber,
              forceRefresh: forceRefresh,
            );
          } catch (e) {
            // Ignore error for pick stats
          }
        } else {
          try {
            roundStats = await _competitionDataSource.getRoundStatistics(
              competitionId: competition.id,
              roundNumber: currentRound.roundNumber,
              forceRefresh: forceRefresh,
            );
          } catch (e) {
            // Ignore error for round stats
          }
        }
      }

      if (mounted) {
        setState(() {
          _competition = competition;
          _currentRound = currentRound;
          _pickStats = pickStats;
          _roundStats = roundStats;
          _myPick = myPick;
          _myPickLoaded = myPickLoaded;
          _myOutcome = myOutcome;
          _knockoutPick = knockoutPick;
          _knockoutRound = knockoutRound;
          _isLoading = false;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _isLoading = false;
          _error = e.toString();
        });
      }
    }
  }

  Future<void> _onRefresh() async {
    await _loadCompetitionData(forceRefresh: true);
  }

  Future<void> _showUnpickedPlayersModal(RoundInfo round) async {
    if (_competition == null) return;

    // Show loading dialog
    showDialog(
      context: context,
      barrierDismissible: false,
      // Ink, not white: the barrier sits over the coupon's light ground, where
      // a white spinner is an empty screen with a dialog you cannot dismiss.
      builder: (context) => const Center(
        child: CircularProgressIndicator(color: CouponTheme.ink),
      ),
    );

    try {
      final unpickedPlayers = await _competitionDataSource.getUnpickedPlayers(
        competitionId: _competition!.id,
      );

      // Close loading dialog
      if (mounted) Navigator.of(context).pop();

      // Show unpicked players modal
      if (mounted) {
        final pickPercentage = _pickStats != null
            ? (_pickStats!.playersWithPicks / _pickStats!.totalActivePlayers * 100).round()
            : null;
        showModalBottomSheet(
          context: context,
          isScrollControlled: true,
          backgroundColor: Colors.transparent,
          builder: (context) => UnpickedPlayersSheet(
            round: round,
            unpickedPlayers: unpickedPlayers,
            pickPercentage: pickPercentage,
          ),
        );
      }
    } catch (e) {
      // Close loading dialog
      if (mounted) Navigator.of(context).pop();

      // Show error
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Failed to load unpicked players: ${e.toString()}'),
            backgroundColor: GameTheme.accentRed,
          ),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_isLoading) {
      return const Center(child: CircularProgressIndicator());
    }

    if (_error != null || _competition == null) {
      return Center(
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(Icons.error_outline, size: 64, color: Colors.grey[400]),
            const SizedBox(height: 16),
            Text(
              'Failed to load competition',
              style: TextStyle(fontSize: 18, color: Colors.grey[700]),
            ),
            const SizedBox(height: 8),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 32),
              child: Text(
                _error ?? 'Competition not found',
                style: TextStyle(fontSize: 14, color: Colors.grey[600]),
                textAlign: TextAlign.center,
              ),
            ),
            const SizedBox(height: 24),
            ElevatedButton.icon(
              onPressed: () => _loadCompetitionData(forceRefresh: true),
              icon: const Icon(Icons.refresh),
              label: const Text('Retry'),
              style: ElevatedButton.styleFrom(
                backgroundColor: AppConstants.primaryNavy,
                foregroundColor: Colors.white,
              ),
            ),
          ],
        ),
      );
    }

    return RefreshIndicator(
      onRefresh: _onRefresh,
      color: GameTheme.glowCyan,
      child: Container(
        color: GameTheme.background, // Dark game theme background
        child: SingleChildScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          child: Column(
            children: [
              // Hero Header with navy background
              _buildHeroHeader(_competition!),

              // Main Content with cards
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 16),
                child: Column(
                  children: [
                    // Current Round Card (if not complete)
                    if (_competition!.status != 'COMPLETE' &&
                        _currentRound != null) ...[
                      _buildCurrentRoundCard(_currentRound!),
                      const SizedBox(height: 12),
                      // Where the round has got to, in one sentence. Without it
                      // the screen showed a count and a lives figure and left
                      // "have picks closed?" — the thing a player actually
                      // wants to know — to be inferred from whether the Play
                      // tab happened to offer a pick.
                      Text(
                        playerRoundStatus(_roundState()),
                        style: CouponTheme.bodyText.copyWith(
                          color: CouponTheme.inkFade,
                        ),
                        textAlign: TextAlign.center,
                      ),
                      const SizedBox(height: 16),
                    ],

                    // The player's own pick, above their status: it is the one
                    // thing on this screen they can still act on, and the
                    // status line directly above has just told them how long
                    // they have to act.
                    ..._buildYourPick(),

                    // Personal Status Cards (participants only)
                    if (_competition!.isParticipant) ...[
                      _buildPersonalStatusCards(_competition!),
                      const SizedBox(height: 16),
                    ],

                    // Recruiting, while there is still time to recruit. High on
                    // the screen and below the player's own pick: for the whole
                    // window this is visible, round 1 has not locked and there
                    // is little else here — but a pick in hand is still the one
                    // thing with a deadline on it.
                    ..._buildInvite(),

                    // Round Status Section
                    if (_currentRound != null &&
                        _competition!.status != 'COMPLETE')
                      _buildRoundStatusSection(_currentRound!),

                    if (_currentRound != null &&
                        _competition!.status != 'COMPLETE')
                      const SizedBox(height: 16),

                    // Competition Complete Banner
                    if (_competition!.status == 'COMPLETE')
                      CompleteBanner(competition: _competition!),

                    // The competition's own details, on the page rather than
                    // behind a button. They were a bottom sheet nobody opened
                    // twice — the prize is the reason a player entered, and a
                    // detail you have to remember to ask for is a detail most
                    // players never see. The web has always shown them inline.
                    //
                    // Open on arrival, then a heading you tap once a round
                    // exists: readership of this falls off a cliff after the
                    // first week, but the few who come back want one specific
                    // thing out of it. That is a different thing from the
                    // bottom sheet, which hid it at the moment it mattered
                    // most and gave no sign there was anything to open.
                    _buildAboutBlock(_competition!),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  /// The competition's details as a ruled block: prize first, then the blurb,
  /// then a two-column ledger of facts.
  ///
  /// Prize leads because it is the answer to "what am I playing for?" — the
  /// question the old sheet buried under a heading. Set in `font-data` where a
  /// person typed the value in and `font-body` where the app supplies the key,
  /// per design-system.md §3.
  Widget _buildAboutBlock(Competition competition) {
    final venue = [competition.venueName, competition.city]
        .where((part) => part != null && part.isNotEmpty)
        .join(', ');

    final prize = competition.prizeStructure;
    final description = competition.description;

    // Venue only. The player count is already the biggest thing on this screen
    // and the team list is not a fact a player acts on — repeating either here
    // made the block longer without making it more useful.
    final rows = <Widget>[
      if (venue.isNotEmpty) _buildLedgerRow('Venue', venue),
    ];

    final hasPrize = prize != null && prize.isNotEmpty;
    final hasDescription = description != null && description.isNotEmpty;

    // Nothing to say, so nothing is drawn. An organiser who filled none of this
    // in would otherwise get a bare "ABOUT" ruled off at both ends, which reads
    // as content that failed to load.
    if (!hasPrize && !hasDescription && rows.isEmpty) {
      return const SizedBox.shrink();
    }

    // Before there is a round, this is most of what the screen has to say, so
    // it stays open and the heading is not a control. Once the competition is
    // running, everything above it — the round, the pick, the status — is what
    // the player came back for, and this folds down to one line.
    final collapsible = _currentRound != null;
    final open = !collapsible || _aboutOpen;

    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(top: 24),
      padding: const EdgeInsets.symmetric(vertical: 20),
      decoration: BoxDecoration(
        border: Border(
          top: CouponTheme.rule(),
          bottom: CouponTheme.rule(),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (collapsible)
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => setState(() => _aboutOpen = !_aboutOpen),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text('ABOUT', style: CouponTheme.label),
                  Icon(
                    open ? Icons.expand_less : Icons.expand_more,
                    size: 20,
                    color: CouponTheme.inkFade,
                  ),
                ],
              ),
            )
          else
            Text('ABOUT', style: CouponTheme.label),
          if (open) ...[
            if (hasPrize) ...[
              const SizedBox(height: 12),
              Text(prize, style: CouponTheme.intro.copyWith(fontSize: 18)),
            ],
            if (hasDescription) ...[
              const SizedBox(height: 12),
              Text(
                description,
                style: CouponTheme.bodyText.copyWith(color: CouponTheme.inkFade),
              ),
            ],
            if (rows.isNotEmpty) ...[
              const SizedBox(height: 16),
              ...rows,
            ],
          ],
        ],
      ),
    );
  }

  /// One key/value line. The dotted leader between them is the coupon's own
  /// device — it ties a label to a value across a gap without needing a rule
  /// or a box round either.
  Widget _buildLedgerRow(String key, String value) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.baseline,
        textBaseline: TextBaseline.alphabetic,
        children: [
          Text(key.toUpperCase(), style: CouponTheme.label),
          Expanded(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8),
              child: Divider(
                color: CouponTheme.ink.withValues(alpha: 0.25),
                height: 1,
                thickness: 0.5,
              ),
            ),
          ),
          Flexible(
            child: Text(
              value,
              style: CouponTheme.dataText,
              textAlign: TextAlign.right,
            ),
          ),
        ],
      ),
    );
  }

  /// The pick block, or nothing at all.
  ///
  /// It is withheld rather than shown empty in every case where "your pick" has
  /// no answer: an organiser who is not playing, a player already out, a round
  /// that has been settled, and the moment before the fetch returns. A block
  /// that says "No pick made" to someone who was never owed one is worse than no
  /// block.
  List<Widget> _buildYourPick() {
    final competition = _competition!;
    if (!competition.isParticipant || !_myPickLoaded) return const [];

    // An eliminated player sees the pick that ended it, whichever round that was,
    // and taps through to the standings rather than to Play — they have no stake
    // in the round now being played, so Play has nothing of theirs to show. This
    // is the explanation for the "Out" in the panel below; without it the screen
    // states the verdict and withholds the reason.
    //
    // Nothing at all if the losing round could not be established: a block naming
    // the wrong round would be worse than the bare "Out".
    final isStillIn = competition.userStatus?.toLowerCase() == 'active';
    if (!isStillIn) {
      if (_knockoutRound == null) return const [];
      return [
        YourPickBlock(
          pick: _knockoutPick,
          picksOpen: false,
          knockedOutInRound: _knockoutRound,
          onTap: widget.onGoToStandings,
        ),
        const SizedBox(height: 16),
      ];
    }

    final state = _roundState();
    switch (state.phase) {
      case RoundPhase.noRound:
      case RoundPhase.competitionComplete:
        return const [];
      case RoundPhase.open:
      case RoundPhase.locked:
      case RoundPhase.resultsPartial:
      case RoundPhase.resultsReady:
      // Settled, and still shown. This used to be hidden with the two above,
      // which took the pick off the screen at the moment the player came back to
      // find out how it went: the heading said "After round 1" and nothing said
      // what round 1 had done to them.
      case RoundPhase.complete:
        break;
    }

    return [
      YourPickBlock(
        pick: _myPick,
        picksOpen: state.phase == RoundPhase.open,
        outcome: _myOutcome,
        onTap: widget.onGoToPlay,
      ),
      const SizedBox(height: 16),
    ];
  }

  /// The invite block, or nothing.
  ///
  /// Withheld once joining closes rather than shown disabled: an invite code is
  /// permanent, so a link handed out after round 1 locks takes someone to a door
  /// that will not open. See [InviteBlock] for why players get it too.
  List<Widget> _buildInvite() {
    final competition = _competition!;
    if (!joiningOpen(
      currentRound: _currentRound?.roundNumber ?? competition.currentRound,
      currentRoundLockTime:
          _currentRound?.lockTime ?? competition.currentRoundLockTime,
    )) {
      return const [];
    }

    return [
      InviteBlock(competition: competition),
      const SizedBox(height: 16),
    ];
  }

  Widget _buildHeroHeader(Competition competition) {
    return Container(
      width: double.infinity,
      color: GameTheme.background,
      child: SafeArea(
        bottom: false,
        left: false,
        right: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(8, 8, 8, 8),
          child: Row(
            children: [
              // Back arrow
              IconButton(
                icon: Icon(
                  Icons.arrow_back,
                  color: GameTheme.textPrimary,
                ),
                onPressed: () => context.go('/dashboard'),
              ),
              // No badge here. It has now been tried twice and cut twice, so
              // take this as settled rather than as an oversight.
              //
              // The first removal blamed the off-centre name, which turned out
              // to be a fixable counterweight bug rather than a reason. With
              // that fixed and the badge sized up to 40 so the crest was
              // actually legible, the objection that survived was the plain
              // one: this header is a back arrow and a name, and a third
              // element makes it busy without telling the player anything they
              // do not already know — they tapped this competition to get
              // here, and its badge was on the card they tapped.
              //
              // The badge earns its place where identity is in question: the
              // join screen, and a dashboard listing several competitions.
              // Neither is true here.

              // Competition Name. Expanded rather than Flexible between two
              // Spacers: a Spacer is an Expanded, so three flex:1 children
              // split the row in thirds and the name ellipsised with half the
              // header empty. It takes the space the back arrow and its
              // counterweight leave, and centres in it.
              Expanded(
                child: Text(
                  competition.name,
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    fontSize: 18,
                    fontWeight: FontWeight.bold,
                    color: GameTheme.textPrimary,
                  ),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              // Balances the back arrow so the name sits centred in the header.
              const SizedBox(width: 48),
            ],
          ),
        ),
      ),
    );
  }

  /// The round state, off the same three fixture counts the web dashboard uses,
  /// so the app and the web can never describe one round differently. See
  /// `core/game/round_state.dart`.
  RoundState _roundState() => _roundStateFor(_competition!, _currentRound);

  /// The same derivation, on values passed in rather than read from state.
  ///
  /// Needed because the load decides whether to fetch the pick's outcome, and
  /// that decision is the phase — which at that moment is not in `setState` yet.
  RoundState _roundStateFor(Competition competition, RoundInfo? round) {
    return deriveDashboardRoundState(
      currentRound: round?.roundNumber ?? competition.currentRound,
      currentRoundLockTime: round?.lockTime ?? competition.currentRoundLockTime,
      competitionComplete: competition.status == 'COMPLETE',
      now: DateTime.now(),
      totalFixtures: competition.totalFixtures,
      fixturesWithResults: competition.fixturesWithResults,
      fixturesProcessed: competition.fixturesProcessed,
    );
  }

  /// The pick that knocked the player out: the most recent losing round.
  ///
  /// `/get-player-history` returns every round newest-first, so the first `loss`
  /// is the one that ended it. A missed pick also comes back as `loss` with no
  /// team, which is why the pick may be null while the round is known — the block
  /// then says no pick was made, which is the true reason they went out.
  Future<({CurrentPick? pick, int round})?> _fetchKnockout(
    int competitionId,
  ) async {
    final authState = context.read<AuthBloc>().state;
    if (authState is! AuthAuthenticated) return null;

    try {
      final response = await _standingsDataSource.getPlayerHistory(
        competitionId: competitionId,
        playerId: authState.user.id,
      );

      for (final round in response.history) {
        if (round.pickResult != 'loss') continue;
        final team = round.pickTeam;
        return (
          pick: team.isEmpty
              ? null
              : CurrentPick(
                  team: team,
                  teamFullName: round.pickTeamFullName.isEmpty
                      ? team
                      : round.pickTeamFullName,
                  fixture: round.fixture ?? '',
                ),
          round: round.roundNumber,
        );
      }
    } catch (e) {
      // Nothing to show rather than a wrong round — see _buildYourPick.
    }
    return null;
  }

  /// The player's own outcome for a settled round, via `/get-player-history`.
  ///
  /// Returns `pending` rather than throwing on failure: the block then shows
  /// "Locked in", which is true but incomplete, instead of the screen losing the
  /// pick altogether over one call.
  Future<PickOutcome> _fetchOutcome(int competitionId, int roundNumber) async {
    final authState = context.read<AuthBloc>().state;
    if (authState is! AuthAuthenticated) return PickOutcome.pending;

    try {
      final response = await _standingsDataSource.getPlayerHistory(
        competitionId: competitionId,
        playerId: authState.user.id,
      );

      for (final round in response.history) {
        if (round.roundNumber != roundNumber) continue;
        // A VOID match takes everyone in it through, so it arrives as a win;
        // it is not one to show as won.
        if (round.fixtureResult == 'VOID') return PickOutcome.voided;
        return switch (round.pickResult) {
          'win' => PickOutcome.won,
          'loss' => PickOutcome.lost,
          _ => PickOutcome.pending,
        };
      }
    } catch (e) {
      // Falls through to pending — see above.
    }
    return PickOutcome.pending;
  }

  Widget _buildCurrentRoundCard(RoundInfo round) {
    // Use fresh pick statistics total when available - it's the accurate count from DB
    final activeCount = _pickStats?.totalActivePlayers ??
                       round.activePlayers ??
                       _competition!.playerCount;

    return PlayersActiveBlock(
      playerCount: activeCount,
      heading: roundHeading(_roundState()),
    );
  }

  Widget _buildPersonalStatusCards(Competition competition) {
    return PlayerStatusBlock(
      isStillIn: competition.userStatus?.toLowerCase() == 'active',
      livesRemaining: competition.livesRemaining ?? 0,
    );
  }

  /// Whether to show the pre-lock "N of M picked" card, and behind it the list
  /// of who has not picked.
  ///
  /// Settled on role rather than removed. For a player it is a statistic about
  /// other people on the screen they opened to find out about themselves — and
  /// their own state is not in it, so a nearly-full bar reads as "nothing
  /// pending here" to the one person it is pending for. The round status line
  /// above tells them the thing they actually need. For whoever can chase the
  /// picks it is the opposite: a work queue with a deadline, and the names are
  /// the queue. An organiser standing in the pub is exactly who wants it.
  ///
  /// `manage_players` counts as well as the organiser, matching the web — the
  /// delegate does the chasing on their behalf. Keep in step with
  /// `roundPanelHasContent` in `lmslocal-web/src/app/game/[id]/page.tsx`.
  bool get _showPickProgress =>
      _competition!.isOrganiser || (_competition!.managePlayers ?? false);

  Widget _buildRoundStatusSection(RoundInfo round) {
    if (!round.isLocked && _pickStats != null) {
      if (!_showPickProgress) return const SizedBox.shrink();
      return PickStatusCard(
        round: round,
        stats: _pickStats!,
        onTap: () => _showUnpickedPlayersModal(round),
      );
    } else if (round.isLocked && _roundStats != null) {
      return RoundResultsCard(
        round: round,
        stats: _roundStats!,
      );
    }
    return const SizedBox.shrink();
  }

}
