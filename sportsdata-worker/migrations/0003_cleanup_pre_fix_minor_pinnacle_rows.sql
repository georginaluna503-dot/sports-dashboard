-- Remove pre-fix minor-league Pinnacle rows.
-- The Pinnacle league-selection fix was fully live at 2026-12-19T18:40:13.183Z
-- (collector run 44, epoch 1797705613183). Rows captured before that time from
-- minor or non-major leagues are legacy rows from the old selection path.
-- Keep major-league history and every row captured at or after the cutoff.
-- The allowlist matches PINNACLE_MAJOR_LEAGUE_RE in providers.mjs plus the
-- soccer Germany - Bundesliga special case.
DELETE FROM sharp_snapshots
WHERE provider = 'Pinnacle'
  AND captured_at < 1797705613183
  AND NOT (
    upper(trim(league)) IN (
      'NBA', 'WNBA', 'NCAA', 'NCAAB', 'NCAAF', 'NFL', 'NHL', 'MLB',
      'PREMIER LEAGUE', 'CHAMPIONS LEAGUE', 'EUROPA LEAGUE', 'CONFERENCE LEAGUE',
      'SPAIN - LA LIGA', 'ITALY - SERIE A', 'FRANCE - LIGUE 1'
    )
    OR (lower(trim(sport)) = 'soccer' AND upper(trim(league)) = 'GERMANY - BUNDESLIGA')
  );
