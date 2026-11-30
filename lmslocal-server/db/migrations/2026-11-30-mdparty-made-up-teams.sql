-- =====================================================================================================
-- Matchday Party: made-up teams, attack / defence / form, and one match at a time (2026-11-30)
-- docs/matchday-party.md §2, §4, §5, §7. Touches mdparty_ tables only; nothing else reads them.
--
-- ADDITIVE: new columns and twelve new teams. Nothing is dropped, so code from before this change
-- still runs against it (the new teams carry a rating for it). The twenty real clubs stay in the
-- table, inactive: a finished room still names its teams.
--
-- Run:      node db/write.js --file db/migrations/2026-11-30-mdparty-made-up-teams.sql
-- Undo:     UPDATE mdparty_team SET is_active = (attack IS NULL);   -- the real clubs back, the twelve out
-- =====================================================================================================

-- A team's character (out of five) and its shirt (§2, §4.1). Null for the retired real clubs.
ALTER TABLE mdparty_team ADD COLUMN IF NOT EXISTS attack SMALLINT CHECK (attack BETWEEN 1 AND 5);
ALTER TABLE mdparty_team ADD COLUMN IF NOT EXISTS defence SMALLINT CHECK (defence BETWEEN 1 AND 5);
ALTER TABLE mdparty_team ADD COLUMN IF NOT EXISTS shirt_primary VARCHAR(7);
ALTER TABLE mdparty_team ADD COLUMN IF NOT EXISTS shirt_secondary VARCHAR(7);
ALTER TABLE mdparty_team ADD COLUMN IF NOT EXISTS shirt_pattern VARCHAR(10)
  CHECK (shirt_pattern IN ('plain', 'stripes', 'hoops', 'halves', 'sash'));

-- One match at a time (§5): each match kicks off, and is played, on its own.
ALTER TABLE mdparty_fixture ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;
ALTER TABLE mdparty_fixture ADD COLUMN IF NOT EXISTS play_seed BIGINT;

-- The banker is chosen on the match itself, once a round (§2). Replaces mdparty_submission's
-- banker_fixture_id for new rounds; that column stays for rooms played before.
ALTER TABLE mdparty_prediction ADD COLUMN IF NOT EXISTS is_banker BOOLEAN NOT NULL DEFAULT FALSE;

-- The twelve. Rating is only for code from before this change: 20 + 12 x (attack + defence - 4).
INSERT INTO mdparty_team (name, short_name, rating, attack, defence, shirt_primary, shirt_secondary, shirt_pattern) VALUES
  ('Thundermere',   'THU', 92, 5, 5, '#24406b', '#d1a23a', 'stripes'),
  ('Kettle City',   'KET', 80, 5, 4, '#2b7a74', '#f2f3ec', 'hoops'),
  ('Rocketby',      'ROC', 68, 5, 3, '#dd7a3a', '#24406b', 'sash'),
  ('Ironbury',      'IRO', 68, 3, 5, '#8c938a', '#1c2620', 'halves'),
  ('Biscuit Town',  'BIS', 68, 4, 4, '#d7a865', '#5c3b28', 'hoops'),
  ('Grumbleton',    'GRU', 56, 4, 3, '#5d4693', '#f2f3ec', 'stripes'),
  ('Drizzleford',   'DRI', 56, 3, 4, '#7fb0d6', '#f2f3ec', 'halves'),
  ('Wobbleton',     'WOB', 44, 5, 1, '#e29bb3', '#7d2944', 'stripes'),
  ('Puddlecombe',   'PUD', 44, 3, 3, '#2f6b3f', '#d1a23a', 'hoops'),
  ('Snoozeby',      'SNO', 44, 2, 4, '#24406b', '#f2f3ec', 'hoops'),
  ('Fogbottom',     'FOG', 32, 2, 3, '#f2f3ec', '#8c938a', 'stripes'),
  ('Little Muddle', 'LIT', 20, 2, 2, '#7d2944', '#f2f3ec', 'plain')
ON CONFLICT (name) DO NOTHING;

-- Only the twelve play from now on (§2).
UPDATE mdparty_team SET is_active = (attack IS NOT NULL), updated_at = NOW() WHERE is_active <> (attack IS NOT NULL);
