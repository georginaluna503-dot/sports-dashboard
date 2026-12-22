-- Away-side spread price, paired with spread_odds (home side), so spread CLV
-- can price both sides of the Pinnacle line.
ALTER TABLE sharp_snapshots ADD COLUMN away_spread_odds INTEGER;
