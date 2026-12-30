# MSOA Inventory service

**Ownership** · Mouhcine Ayar

Stock checks, atomic reservation and idempotent release. Inventory owns its PostgreSQL database and seeds missing products from the product seed. No other service connects to it.

Orders calls Inventory over gRPC for the initial stock decision in LAB4 mode. REST reservation and release still control stock mutations. gRPC listens on port 50051 when `LAB4=1`.

## Run with Docker Compose

```sh
cp .env.example .env      # set INTERNAL_KEY (openssl rand -hex 32) and PGPASSWORD
docker compose up -d --build
curl -fsS http://127.0.0.1:8083/ready
```

PostgreSQL data lives in the named volume `inventory-pgdata` (Compose prefixes it with the project name). It survives `docker compose down` and container recreation. `docker compose down -v` **deletes it**.

`PGDATABASE`, `PGUSER` and `PGPASSWORD` take effect only when the volume is first created.

## Run Node locally

Use Node.js 24+ and npm.

```sh
docker compose up -d postgres
npm ci
npm run start:env
```

## Environment variables

| Variable | Purpose | Default |
|---|---|---|
| `INTERNAL_KEY` | Service-to-service key, at least 32 characters | required |
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` | PostgreSQL connection | `PGHOST` or `DATABASE_URL` required |
| `DATABASE_URL` | Alternative connection string, takes precedence | unset |
| `PG_POOL_MAX` | Connections per service instance | 10 |
| `PORT`, `HOST` | HTTP listener | 8083, 127.0.0.1 |
| `LAB4` | `1` enables gRPC | 0 |
| `INVENTORY_GRPC_ADDRESS` | gRPC listener | 127.0.0.1:50051 |
| `DATA_DIR` | Only used to locate the old SQLite file during migration | backend/data |
| `REGISTRY_URL`, `GATEWAY_INTERNAL_URL`, `ADVERTISE_HOST`, `INSTANCE_ID` | Optional LAB5 discovery | unset |

## API

The [OpenAPI specification](contracts/inventory.openapi.json) and [inventory.proto](contracts/inventory.proto) are unchanged.

- `GET /api/inventory/{id}`
- `POST /api/inventory/check`
- `POST /api/inventory/reserve` and `POST /api/inventory/release` (header `X-Internal-Key`)
- `GET /health` (process is alive), `GET /ready` (database reachable; new)
- gRPC `msoa.inventory.v1.Inventory/CheckStock`

If PostgreSQL is unreachable, data requests return HTTP 503 and gRPC returns `UNAVAILABLE`.

## Database architecture

Each Inventory instance keeps a connection pool to one PostgreSQL primary. The schema is in [inventory-schema.sql](backend/database/inventory-schema.sql) and is applied at startup under an advisory lock.

| Table | Columns | Rules |
|---|---|---|
| `inventory_items` | `product_id` PK, `stock`, `updated_at` | `stock >= 0` |
| `reservations` | `reservation_id` PK, `status`, timestamps | status is `RESERVED` or `RELEASED` |
| `reservation_items` | `reservation_id` FK, `position`, `product_id` FK, `quantity` | PK (`reservation_id`, `product_id`), `quantity > 0`, index on `product_id` |
| `data_migrations` | `name` PK, `applied_at` | prevents a second import |

Product names and prices belong to Catalog, so they are not stored here. There is no separate idempotency table: the `reservations` primary key is the idempotency record.

## Consistency guarantees

- **No overselling.** `UPDATE ... SET stock = stock - q WHERE stock >= q` checks and decrements atomically. A concurrent update of the same row waits, then re-evaluates the condition. `CHECK (stock >= 0)` is a second barrier.
- **All or nothing.** One transaction covers every line; a failing line rolls back the others.
- **Idempotent reserve.** `INSERT ... ON CONFLICT DO NOTHING` on the reservation ID makes duplicates wait for the first request. A repeat with the same payload succeeds without taking stock again; a different payload or a released reservation returns 409.
- **Release once.** `SELECT ... FOR UPDATE` locks the reservation, so stock is restored a single time.
- **Deadlock avoidance.** Product rows are always updated in ascending ID order.
- **Isolation.** `READ COMMITTED` is enough because the writes rely on row locks and conditional updates, not on an earlier read.

`/check` and gRPC `CheckStock` are advisory: stock may change before the reservation. Only `reserve` guarantees it. If a client gets a 503 or a timeout, the commit may still have happened, so it must retry with the **same** `reservationId`.

## Migrate from SQLite

Stop the old service first, back up `inventory.sqlite` (with its `-wal` and `-shm` files), and migrate **before** starting the new service.

```sh
# Local file
npm run migrate:env -- backend/data/inventory.sqlite

# Old Docker volume msoa-inventory-data
docker compose build inventory
docker compose run --rm -v msoa-inventory-data:/data inventory \
  node backend/migration/sqlite-to-postgres.mjs /data/inventory.sqlite
```

The script copies products and reservations in one transaction, compares them with the source and rolls back on any difference. Unknown documents abort the run. After a success, running it again changes nothing. SQLite is opened read-only.

If the new service already started and seeded PostgreSQL, stock may differ and the run fails. Add `--overwrite` only if PostgreSQL holds nothing you need; it is refused when reservations exist.

## Test

The tests **drop the Inventory tables**, so give them their own database.

```sh
docker compose up -d postgres
docker compose exec postgres createdb -U inventory inventory_test
TEST_DATABASE_URL=postgres://inventory:YOUR_PASSWORD@127.0.0.1:5432/inventory_test npm test
```

Ports 8283 and 50251 must be free.

## Kubernetes (LAB7)

[postgres.yaml](kubernetes/postgres.yaml) adds one PostgreSQL StatefulSet with a 1 GiB volume. Build the new image, load it into the cluster, then:

```sh
kubectl -n NAMESPACE create secret generic inventory-postgres --from-literal=PGPASSWORD="$(openssl rand -hex 24)"
kubectl -n NAMESPACE scale deployment/inventory --replicas=0
kubectl -n NAMESPACE apply -f kubernetes/postgres.yaml
kubectl -n NAMESPACE rollout status statefulset/inventory-postgres
# Only if the old PVC holds SQLite data:
kubectl -n NAMESPACE apply -f kubernetes/migrate-job.yaml
kubectl -n NAMESPACE wait --for=condition=complete job/inventory-migrate --timeout=120s
kubectl -n NAMESPACE apply -f kubernetes/deployment.yaml -f kubernetes/service.yaml
```

Replicas previously shared one SQLite volume; they now share PostgreSQL. The old PVC is kept for migration and rollback.

## LAB 8: data management

### Why PostgreSQL

Reservations are multi-row, all-or-nothing operations on shared counters. PostgreSQL provides ACID transactions, row-level locks, foreign keys and check constraints, and it serves several Inventory replicas over the network. SQLite is an embedded file database with one writer at a time, and sharing its file between replicas is fragile.

### Limitations and trade-offs

- A database server must be deployed, secured, backed up and upgraded.
- Writes go to one primary; scaling writes horizontally needs extra design such as sharding.
- A popular product is a hot row: its reservations run one after another.
- Each backend connection uses memory, so pool sizes must be limited.
- Network latency and partial failures are new failure modes.

### Replication strategy

**Chosen for production, not implemented here:** single-primary physical streaming replication with **synchronous** commit to at least one of two standbys (`synchronous_standby_names = 'ANY 1 (s1, s2)'`, `synchronous_commit = on`).

A single primary keeps one authority for stock. Multi-primary replication could let two nodes sell the last unit. Asynchronous replication is faster, but a failover can lose acknowledged reservations and sell the same stock again. Synchronous replication adds write latency, and writes block if no eligible standby is available. Two standbys reduce that risk. Automatic failover also needs a tool such as Patroni and fencing of the old primary.

### Strong versus eventual consistency

Strong consistency (primary only): reserve, release, idempotency lookups and the stock check inside a reservation.

Eventual consistency is acceptable for: stock shown while browsing, dashboards, analytics and reports. These could read an asynchronous replica. Today every read goes to the primary. Note that `synchronous_commit = on` does not make a commit immediately visible on a standby; that needs `remote_apply`.

### CAP analysis

CAP applies when a network partition occurs: a replicated system must give up consistency or availability. For stock writes, Inventory chooses **consistency (CP)**: a rejected or delayed order is better than selling an item that does not exist. With the current single instance there is no replication; if PostgreSQL is unreachable, requests fail with 503.

### Implemented versus future

| Implemented | Not implemented |
|---|---|
| PostgreSQL, one instance, persistent volume | Replication, automatic failover, high availability |
| Transactions, constraints, idempotency | Read replicas |
| SQLite migration with validation | Automated backups and point-in-time recovery |
| Readiness check, startup retry | TLS to the database, separate least-privilege roles |
| | Schema migration versioning, reservation expiry |

Source revision · [Maaskk/msoa-ecommerce at e070962](https://github.com/Maaskk/msoa-ecommerce/tree/e0709620a13ad5895b2a9d53760a76800b852d0d)

## Labs

See the [lab index](labs/README.md).

## Lab 9

Security and autoscaling for this service are described in [docs/LAB9.md](docs/LAB9.md). Set `LAB9=1` to enable JWT and mTLS.
