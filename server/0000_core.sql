CREATE TABLE actors (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK(role IN ('rider','restaurant','customer','admin')),
  capacity INTEGER NOT NULL DEFAULT 0,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  realm TEXT NOT NULL,
  CHECK((role='rider' AND capacity BETWEEN 1 AND 10) OR (role!='rider' AND capacity=0))
);
--> statement-breakpoint
CREATE TABLE positions (
  rider_id TEXT PRIMARY KEY REFERENCES actors(id),
  realm TEXT NOT NULL,
  lat REAL NOT NULL, lng REAL NOT NULL,
  x REAL NOT NULL, y REAL NOT NULL, z REAL NOT NULL,
  seen_at INTEGER NOT NULL,
  seq INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX spatial ON positions(realm,lat,lng,seen_at);
--> statement-breakpoint
CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES actors(id),
  restaurant_id TEXT NOT NULL REFERENCES actors(id),
  rider_id TEXT REFERENCES actors(id),
  total INTEGER NOT NULL CHECK(total>0),
  status TEXT NOT NULL CHECK(status IN ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
  paid_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  assigned_at INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  drop_lat REAL NOT NULL, drop_lng REAL NOT NULL,
  items TEXT NOT NULL,
  idem_key TEXT NOT NULL,
  request_body TEXT NOT NULL,
  UNIQUE(customer_id,idem_key),
  CHECK(status IN ('PLACED','CANCELLED') OR paid_at IS NOT NULL),
  CHECK(status NOT IN ('PICKED_UP','DELIVERED') OR rider_id IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX work_by_rider ON orders(rider_id,status);
--> statement-breakpoint
CREATE INDEX orders_by_customer ON orders(customer_id,created_at DESC);
--> statement-breakpoint
CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  amount INTEGER NOT NULL,
  received_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE jobs (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  due_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX due_jobs ON jobs(due_at,order_id);
--> statement-breakpoint
CREATE TABLE offers (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  rider_id TEXT NOT NULL REFERENCES actors(id),
  state TEXT NOT NULL CHECK(state IN ('PENDING','EXPIRED','ACCEPTED','CANCELLED')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX one_offer ON offers(order_id) WHERE state IN ('PENDING','ACCEPTED');
--> statement-breakpoint
CREATE INDEX rider_inbox ON offers(rider_id,state,expires_at);
--> statement-breakpoint
CREATE INDEX recent_attempt ON offers(order_id,rider_id,expires_at);
--> statement-breakpoint
CREATE TABLE history (
  order_id TEXT NOT NULL REFERENCES orders(id),
  version INTEGER NOT NULL,
  status TEXT NOT NULL,
  rider_id TEXT,
  paid INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY(order_id,version)
);
--> statement-breakpoint
CREATE TABLE quotas (
  subject TEXT PRIMARY KEY,
  bucket INTEGER NOT NULL,
  used INTEGER NOT NULL
);
