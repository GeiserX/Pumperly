SET LOCAL lock_timeout = '10s';

-- Existing prices follow the old source marker until first reconciled.
-- A legacy price with unknown ownership survives partial retailer refreshes.
ALTER TABLE fuel_prices
  ADD COLUMN IF NOT EXISTS use_source_time BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS partition_key TEXT;
