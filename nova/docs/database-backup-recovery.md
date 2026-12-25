# Database backup and recovery

PostgreSQL is the only runtime database. Backups use PostgreSQL 17 client tools
(`pg_dump`, `pg_restore`, `psql`) through `scripts/db.mjs` and verify integrity
before a backup is counted as tested.

## 1. Prerequisites

- PostgreSQL 17+ server, and matching (or newer) `pg_dump`/`pg_restore`/`psql`
  binaries. If they are not on `PATH`, set `PG_BIN` to the directory containing
  them.
- `DATABASE_URL` (runtime) and optional `DIRECT_URL` (preferred by backup and
  migrate commands) configured in `.env` or the process environment.
- For `--verify` and restore-testing, the role needs `CREATEDB` to create a
  temporary verification database.
- Optional `BACKUP_ENCRYPTION_KEY` (>= 16 chars, use a high-entropy secret stored
  in a secrets manager) to encrypt backup artifacts with AES-256-GCM.

The `backups/` directory is git-ignored and stores sensitive database dumps;
restrict filesystem permissions and never commit it.

## 2. Create a backup

```bash
# Plain backup without restore verification (manifest restoreVerified=false)
npm run db:backup

# Recommended: restore-test before treating the backup as valid
npm run db:backup -- --verify --label predeploy

# Encrypted backup + restore verification
BACKUP_ENCRYPTION_KEY="$(secret-tool lookup nova backup-key)" \
  npm run db:backup -- --verify --label predeploy
```

Options:

| Flag | Default | Meaning |
| --- | --- | --- |
| `--out-dir <dir>` | `backups/` | Output directory |
| `--label <safe>` | `manual` | Filename label (`A-Za-z0-9_-`) |
| `--retention-days <n>` | `BACKUP_RETENTION_DAYS` or `14` | Delete backups older than `n` days (keeps newest) |
| `--keep-last <n>` | `1` | Always keep the newest `n` backups regardless of age |
| `--verify` | off | Restore into a temporary database and verify schema + exact row counts |
| `--no-prune` | off | Do not delete expired backups during this run |

What happens:

1. Connects and records exact row counts for all 33 Prisma models.
2. Runs `pg_dump --format=custom --compress=6 --no-owner --no-privileges`.
3. Checks the archive TOC with `pg_restore --list` and computes SHA-256.
4. Optionally encrypts the artifact with AES-256-GCM (streaming, scrypt-derived
   key, random salt/IV, auth tag) and removes the temporary plaintext dump.
5. Writes `<backup>.manifest.json` with artifact SHA-256, plaintext payload
   SHA-256, size, timestamps, credential-free target, per-table counts, and
   `restoreVerified`.
6. With `--verify`: creates a temporary database on the same server, runs
   `pg_restore`, verifies all tables/columns/migrations/extensions/indexes and
   exact counts (`db.verify` checks), records `restoreVerified: true` in the
   manifest, and drops the temporary database.
7. Applies retention to older `nova-*.dump` / `.dump.enc` files and manifests.

**Backup counting rule:** a backup is only reported as restore-verified when its
manifest says `restoreVerified: true` after a successful temporary restore. A
backup made without `--verify` is still checksummed but is not a tested restore.

## 3. Restore

Restoring replaces database objects and is intentionally explicit: `--yes` is
required and the target must be named with `--target-url <url>` or
`--into-db <name>` (relative to the server in `DATABASE_URL`). Use a fresh
database for recovery tests; the script creates it if the role has `CREATEDB`.

```bash
# Verify checksum + restore into a fresh database + verify schema/counts
npm run db:restore -- \
  --file backups/nova-nova-<timestamp>-predeploy.dump \
  --target-url postgresql://nova:password@127.0.0.1:5432/nova_recovered \
  --yes

# Encrypted backup: set the original key; --into-db uses the DATABASE_URL server
BACKUP_ENCRYPTION_KEY="..." npm run db:restore -- \
  --file backups/nova-nova-<timestamp>-predeploy.dump.enc \
  --into-db nova_recovered --yes
```

Safety and verification behavior:

- **Checksum required:** if a manifest exists, the artifact SHA-256 is verified
  against it; missing manifest requires `--sha256 <hex>`. A mismatch aborts
  before connecting to the target. Encrypted backups additionally verify the
  decrypted payload against `manifest.payloadSha256` (GCM authentication failure
  or wrong key aborts).
- Runs `pg_restore --no-owner --no-privileges --exit-on-error`; `--clean
  --if-exists` is enabled by default and can be disabled with `--no-clean` for
  restoring into an empty database.
- After restore, connects with Prisma and runs strict schema verification
  (tables, columns/types including `jsonb`, migrations, extensions, performance
  indexes, validity) and compares row counts with the manifest. Use
  `--skip-verify` only for emergency manual recovery and verify afterwards with
  `npm run db:verify`.
- Restores are tested against a fresh target before switching `DATABASE_URL`;
  promote/rename only after `db:verify` passes on the recovered database.

## 4. Off-site and encrypted production storage

- Set `BACKUP_ENCRYPTION_KEY` from a secrets manager so the encrypted `.dump.enc`
  and its manifest can leave the host safely. Keep the key separate from backup
  storage; losing it makes encrypted backups unrecoverable.
- Copy both `<backup>` and `<backup>.manifest.json` to encrypted off-site
  storage (object storage with versioning/object-lock, encrypted backup
  buckets, or an encrypted off-site vault). Enable lifecycle/retention matching
  `BACKUP_RETENTION_DAYS` and protect against deletion.
- For production RPO/PITR beyond the snapshot interval, use managed PostgreSQL
  automated backups/PITR or `pgBackRest`/`pgBackWal` with WAL archiving to
  encrypted off-site storage. This repository's scripts provide logical
  snapshot backups and tested restores; WAL archiving is an infrastructure
  service to configure alongside them.
- Rotate encryption keys and re-encrypt/replicate old backups according to your
  key-management policy; keep the old key available until old artifacts expire.
- Restore-test a backup from off-site storage regularly (quarterly recommended)
  into an isolated database/instance and record the result. Only call a backup
  verified after a successful restore test.

## 5. Docker Compose PostgreSQL

The compose service uses the official `postgres:17` image with the named volume
`postgres-data`, healthcheck, internal network, and loopback-only host binding.
Uploads are in `nova-data`; back those up separately (local volume or S3
versioning). On a host with Docker and repo access:

```bash
docker compose exec -T postgres pg_dump -U nova -d nova -Fc > backup.dump
# or run the toolkit with PG tools installed on the host and DATABASE_URL set:
npm run db:backup -- --verify
```

For encrypted/verifiable off-site backups, prefer running
`node scripts/db.mjs backup --verify` on a host with matching PostgreSQL 17
client tools (or set `PG_BIN`) rather than piping an unverified stream.

## 6. Scheduled verification checklist

1. Run `npm run db:backup -- --verify` (optionally with `BACKUP_ENCRYPTION_KEY`).
2. Confirm the output reports `restoreVerified=true` and `79/79`-style counts
   match the manifest (`db:backup` prints the manifest path and totals).
3. Copy encrypted artifact + manifest off-site; verify checksum at the remote
   location (`sha256sum` against manifest `sha256`).
4. Periodically restore from the off-site copy into a fresh database with
   `npm run db:restore -- --file ... --target-url ... --yes`, then run
   `DATABASE_URL=<recovered> npm run db:verify`.
5. Record the measured restore result; never count an unrestored backup as
   verified.
