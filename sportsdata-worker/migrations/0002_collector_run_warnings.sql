-- Non-fatal provider notes, such as ESPN 403 challenge/block pages.
ALTER TABLE collector_runs ADD COLUMN warnings TEXT NOT NULL DEFAULT '';
