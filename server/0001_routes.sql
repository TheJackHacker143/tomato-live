CREATE TABLE batches (
  id TEXT PRIMARY KEY,
  rider_id TEXT NOT NULL REFERENCES actors(id),
  first_order TEXT NOT NULL UNIQUE REFERENCES orders(id),
  second_order TEXT NOT NULL UNIQUE REFERENCES orders(id),
  created_at INTEGER NOT NULL,
  CHECK(first_order <> second_order)
);
--> statement-breakpoint
CREATE INDEX batches_by_rider ON batches(rider_id,created_at);
--> statement-breakpoint
ALTER TABLE offers ADD COLUMN surge INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE offers ADD COLUMN queue_depth INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
CREATE INDEX orders_by_restaurant ON orders(restaurant_id,status,rider_id);
