import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// A route the app was asked to open before it was able to.
///
/// Two things ask: a `lmslocal.co.uk/join/<code>` link, and a tapped push notification.
/// Both can arrive when there is no signed-in user to open them for — a cold start whose
/// auth check has not finished, an expired session bouncing to `/login`, or someone who
/// signed out. On the web the target survives in the URL; the app has no URL to come back
/// to, so without somewhere to put it the request is simply lost. §8 of
/// docs/player-onboarding.md calls that the worst kind of drop-off for a join link, and a
/// notification is no better: the player did what they were asked and landed nowhere.
///
/// Deliberately in memory only. This is worth surviving a sign-in, not an app restart. A
/// destination persisted to disk would reopen days later over whatever the player actually
/// opened the app to do.
///
/// ONE EXCEPTION, the forced update (added 2026-11-29). An invite link that meets the
/// update screen was lost: the updated app starts from the store's Open button or the
/// icon, not the link, so the player landed on a dashboard without the game they were
/// sent. Both players first invited to a Matchday competition had to find the link and
/// tap it again. [holdThroughUpdate] writes that one route to disk; [restoreAfterUpdate]
/// brings it back only on a DIFFERENT build (the update really happened) and within a
/// day, so it cannot ambush a later, unrelated launch.
class PendingDestination {
  static String? _route;

  static const _heldRouteKey = 'update_held_route';
  static const _heldAtKey = 'update_held_at';
  static const _heldBuildKey = 'update_held_build';
  static const _heldFor = Duration(hours: 24);

  /// Remember a route to open once there is a session to open it with.
  ///
  /// Last one wins: if two notifications are tapped before sign-in completes, the player
  /// most recently expressed interest in the second.
  static void remember(String route) {
    _route = route;
  }

  /// Read and clear. Always taken rather than peeked, so a route can only ever fire once —
  /// otherwise a competition the player looked at and left would ambush them on every
  /// future sign-in.
  static String? take() {
    final route = _route;
    _route = null;
    return route;
  }

  /// Keep [route] on disk through a forced update. Called by the version gate when it
  /// blocks a build that was opening an invite.
  static Future<void> holdThroughUpdate(String route) async {
    final prefs = await SharedPreferences.getInstance();
    final build = (await PackageInfo.fromPlatform()).buildNumber;
    await prefs.setString(_heldRouteKey, route);
    await prefs.setInt(_heldAtKey, DateTime.now().millisecondsSinceEpoch);
    await prefs.setString(_heldBuildKey, build);
  }

  /// At launch: put a route held through an update back in memory, for the splash or
  /// login page to spend. Left on disk while the build is unchanged - the player reopened
  /// the old build without updating, and the gate will block it again.
  static Future<void> restoreAfterUpdate(SharedPreferences prefs) async {
    final route = prefs.getString(_heldRouteKey);
    if (route == null) return;
    final heldAt = DateTime.fromMillisecondsSinceEpoch(prefs.getInt(_heldAtKey) ?? 0);
    final stale = DateTime.now().difference(heldAt) > _heldFor;
    final build = (await PackageInfo.fromPlatform()).buildNumber;
    if (!stale && prefs.getString(_heldBuildKey) == build) return;

    await prefs.remove(_heldRouteKey);
    await prefs.remove(_heldAtKey);
    await prefs.remove(_heldBuildKey);
    // A notification that opened this launch is more recent: it wins.
    if (!stale) _route ??= route;
  }
}
