-- Store the spread handicap line taken on CLV signals so closing CLV uses
-- handicap line movement, not only price movement.
ALTER TABLE clv_signals ADD COLUMN taken_line REAL;
