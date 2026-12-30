-- Inventory owns this database. Safe to run on every startup.
CREATE TABLE IF NOT EXISTS inventory_items (
  product_id BIGINT PRIMARY KEY CHECK (product_id > 0),
  stock      BIGINT NOT NULL CHECK (stock >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The primary key is the idempotency record for reserve and release.
CREATE TABLE IF NOT EXISTS reservations (
  reservation_id TEXT PRIMARY KEY,
  status         TEXT NOT NULL CHECK (status IN ('RESERVED', 'RELEASED')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- position keeps the request's line order, which the payload comparison depends on.
CREATE TABLE IF NOT EXISTS reservation_items (
  reservation_id TEXT    NOT NULL REFERENCES reservations (reservation_id) ON DELETE CASCADE,
  position       INTEGER NOT NULL CHECK (position >= 0),
  product_id     BIGINT  NOT NULL REFERENCES inventory_items (product_id),
  quantity       BIGINT  NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (reservation_id, product_id),
  UNIQUE (reservation_id, position)
);

CREATE INDEX IF NOT EXISTS reservation_items_product_idx ON reservation_items (product_id);

-- One row per completed one-time data migration.
CREATE TABLE IF NOT EXISTS data_migrations (
  name       TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
