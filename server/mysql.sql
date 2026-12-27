CREATE TABLE IF NOT EXISTS actors (
 id VARCHAR(128) PRIMARY KEY, role VARCHAR(16) NOT NULL, capacity INT NOT NULL,
 lat DOUBLE NOT NULL, lng DOUBLE NOT NULL, realm VARCHAR(40) NOT NULL,
 CHECK (role IN ('customer','restaurant','rider','admin')),
 CHECK ((role='rider' AND capacity BETWEEN 1 AND 10) OR (role<>'rider' AND capacity=0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS positions (
 rider_id VARCHAR(128) PRIMARY KEY, realm VARCHAR(40) NOT NULL, lat DOUBLE NOT NULL,
 lng DOUBLE NOT NULL, x DOUBLE NOT NULL, y DOUBLE NOT NULL, z DOUBLE NOT NULL,
 seen_at BIGINT NOT NULL, seq BIGINT NOT NULL, INDEX nearby (realm,lat,lng,seen_at),
 FOREIGN KEY(rider_id) REFERENCES actors(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS orders (
 id VARCHAR(128) PRIMARY KEY, customer_id VARCHAR(128) NOT NULL,
 restaurant_id VARCHAR(128) NOT NULL, rider_id VARCHAR(128),
 total INT NOT NULL CHECK(total>0), status VARCHAR(16) NOT NULL,
 paid_at BIGINT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, assigned_at BIGINT,
 version INT NOT NULL DEFAULT 1, drop_lat DOUBLE NOT NULL, drop_lng DOUBLE NOT NULL,
 items MEDIUMTEXT NOT NULL, idem_key VARCHAR(128) NOT NULL, request_body MEDIUMTEXT NOT NULL,
 UNIQUE KEY idem(customer_id,idem_key), INDEX active_jobs(rider_id,status),
 FOREIGN KEY(customer_id) REFERENCES actors(id), FOREIGN KEY(restaurant_id) REFERENCES actors(id),
 FOREIGN KEY(rider_id) REFERENCES actors(id),
 CHECK(status IN ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
 CHECK(status IN ('PLACED','CANCELLED') OR paid_at IS NOT NULL),
 CHECK(status NOT IN ('PICKED_UP','DELIVERED') OR rider_id IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS jobs (
 order_id VARCHAR(128) PRIMARY KEY, due_at BIGINT NOT NULL, INDEX due(due_at,order_id),
 FOREIGN KEY(order_id) REFERENCES orders(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS offers (
 id VARCHAR(128) PRIMARY KEY, order_id VARCHAR(128) NOT NULL, rider_id VARCHAR(128) NOT NULL,
 state VARCHAR(16) NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL,
 surge INT NOT NULL DEFAULT 0, queue_depth INT NOT NULL DEFAULT 1,
 live_order VARCHAR(128) GENERATED ALWAYS AS
 (CASE WHEN state IN ('PENDING','ACCEPTED') THEN order_id ELSE NULL END) STORED,
 UNIQUE KEY one_live(live_order), INDEX inbox(rider_id,state,expires_at),
 INDEX attempts(order_id,rider_id,expires_at),
 FOREIGN KEY(order_id) REFERENCES orders(id), FOREIGN KEY(rider_id) REFERENCES actors(id),
 CHECK (state IN ('PENDING','ACCEPTED','EXPIRED','CANCELLED'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS history (
 order_id VARCHAR(128) NOT NULL, version INT NOT NULL, status VARCHAR(16) NOT NULL,
 rider_id VARCHAR(128), paid INT NOT NULL, at BIGINT NOT NULL, PRIMARY KEY(order_id,version),
 FOREIGN KEY(order_id) REFERENCES orders(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS payments (
 id VARCHAR(128) PRIMARY KEY, order_id VARCHAR(128) NOT NULL UNIQUE, amount INT NOT NULL,
 received_at BIGINT NOT NULL, FOREIGN KEY(order_id) REFERENCES orders(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS batches (
 id VARCHAR(128) PRIMARY KEY, rider_id VARCHAR(128) NOT NULL, first_order VARCHAR(128) NOT NULL UNIQUE,
 second_order VARCHAR(128) NOT NULL UNIQUE, created_at BIGINT NOT NULL,
 FOREIGN KEY(first_order) REFERENCES orders(id), FOREIGN KEY(second_order) REFERENCES orders(id),
 CHECK(first_order <> second_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS quotas (
 subject VARCHAR(190) PRIMARY KEY, bucket BIGINT NOT NULL, used INT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
