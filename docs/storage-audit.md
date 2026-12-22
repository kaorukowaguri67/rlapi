# rlapi and Nightbot storage audit

Read-only Cloudflare snapshot on 2026-12-22 UTC. No production writes,
migrations, deployments, or exports containing credentials were performed.

## Live D1

| Database | Allocated bytes | 4 KiB pages | Scope |
| --- | ---: | ---: | --- |
| rocketleague-db | 442,368 | 108 | Production |
| rlapi-nightbot-preview | 159,744 | 39 | Isolated Nightbot |
| rocketleague-preview-db | 12,288 | 3 | Empty API preview |

Allocated pages are API bytes divided by D1's page size. D1 rejected
`dbstat`, `page_count` and `freelist_count`. Exact live bytes by table or
index and live free pages are unavailable through this interface. A SQL
dump would reconstruct B-trees and cannot establish their current physical
layout. The local benchmark data includes per-object pages and bytes.

Production had 190 history observations for one player, 76 confirmations
later than the observation timestamp, 7,410 player-label bytes and 1,026
recorded season-label bytes. Using the current inference logic yielded 107
inferred matches, including 101 single-match intervals. These counts are
derived from observations and are not authoritative match records.

| Live payload | Rows | Non-null JSON bytes | Exact duplicate bytes |
| --- | ---: | ---: | ---: |
| Ranking daily snapshots | 18 | 130,693 | 0 |
| Rank distribution daily | 21 | 70,168 | 0 |
| Manual distribution imports | 0 | 0 | 0 |
| Distribution debug attempts | 3 | 4,310 | 0 |
| Nightbot stats cache | 0 | 0 | 0 |
| Nightbot commands | 0 | 0 | 0 |

Measured JSON accounts for 205,171 bytes before row, page and index overhead.
Production also had 40 collector failure rows, five collector health rows,
three peaks, one player, zero rank cache rows and three reset epochs. All other
application tables had four or fewer rows. Nightbot had four replay nonces,
one controls row and one credential slot. Command, alias, usage, policy, cache,
rate limit and refresh/upstream lease tables had zero rows.

Production has two history indexes with different access patterns. The player
prefix index on `rank_cache` overlaps the uniqueness index and the table was
empty. Audit query plans and retention requirements before changing either.
Nightbot's full player index covers revoked commands that its partial uniqueness
index omits. Cache, replay and lease storage implements separate limits and
security invariants. Keep them independent of primary credentials and history.

### Live growth and billing

From December 16 to December 22, daily maximum production size increased
from 241,664 to 442,368 bytes. 42 inferred matches fell in the following six
UTC dates. The observed **4,779 bytes per inferred match** is a whole-database
ratio that includes snapshots, page allocation and other concurrent activity.
It cannot be attributed to one history insert. The controlled benchmark below
isolates history growth.

D1 analytics reported 18,372–34,895 read rows and 4,886–4,928 written rows
per full UTC day over December 17–21. December 22's partial sample reported
15,938 read and 4,082 written rows for production, and 649 read and 253
written rows for Nightbot staging. These are provider analytics at database
level. There is no billed breakdown by match or SQL statement type.

One live history lookup with a subquery selecting the existing player scanned
191 rows for 190 results (0.137 ms SQL). A latest lookup for one playlist
scanned two rows for one result (0.116 ms SQL). Both wrote zero rows. The
collector uses an insert-if-changed followed by a confirmation update. An
unchanged observation can still write the latest confirmation, which narrows
the next inferred interval. Neither that update nor recorded season boundaries
can be removed without altering evidence.

Nightbot preview traffic was setup and validation, so its counters give no
estimate of live chat load. The cold path can touch command and channel counters,
budget and rate-limit rows, cache and lease rows. The warm path avoids the
upstream refresh lease and cache write. Retain cache expiry and lease fences.

## Offline benchmark

SQLite 3.53.1 on Cloud, using 4 KiB pages and deterministic synthetic
history spread across 50 players and three playlists. Each fixture row
represents one simulated recorded match. The normalized variants retain
the original row ID, all nullable fields, observations and confirmations.
JSON payloads use a separate repeated-payload workload with ten distinct
bodies per scale. Run `python3 tools/storage-audit/benchmark.py`.
The [raw results](../tools/storage-audit/results.json) include object pages,
CPU, p50/p95 query latency, query plans, WAL bytes and logical row changes.

| Matches | Legacy bytes | Numeric IDs, two indexes | Numeric IDs, one index | One index + latest |
| ---: | ---: | ---: | ---: | ---: |
| 50 | 24,576 | 32,768 | 28,672 | 32,768 |
| 1,000 | 225,280 | 139,264 | 114,688 | 118,784 |
| 10,000 | 2,158,592 | 1,073,152 | 847,872 | 851,968 |
| 100,000 | 24,825,856 | 11,247,616 | 8,466,432 | 8,470,528 |
| 1,000,000 | 262,541,312 | 128,118,784 | 86,020,096 | 86,024,192 |

| Matches | Legacy SQL | Gzip 6 | Bzip2 9 | Numeric SQL | Numeric bzip2 9 | Repeated JSON inline → interned |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 50 | 7,980 | 1,228 | 1,147 | 10,378 | 1,520 | 20,480 → 16,384 |
| 1,000 | 149,655 | 15,987 | 11,313 | 113,982 | 12,336 | 212,992 → 28,672 |
| 10,000 | 1,509,748 | 154,531 | 100,096 | 1,113,385 | 100,779 | 2,056,192 → 106,496 |
| 100,000 | 15,289,771 | 1,545,817 | 954,408 | 11,286,478 | 969,528 | 20,537,344 → 995,328 |
| 1,000,000 | 153,941,425 | 15,637,612 | 9,566,788 | 113,869,228 | 9,655,691 | 205,320,192 → 9,961,472 |

Backup sizes are compressed SQL payloads before the OpenPGP packet overhead.
The encryption test restores and compares bytes with both BZIP2 and ZIP.
The 1M legacy dump plus both compressors used 33.7 seconds of local CPU.

### 1M-match read and write sample

| Variant | Page p50 µs | Latest p50 µs | Aggregate p50 µs | Page CPU µs | Write CPU ms | WAL bytes | Model write rows |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| legacy | 6,034.1 | 8.2 | 19,182.3 | 6,040.2 | 74.39 | 1,128,912 | 200 |
| numeric | 10,609.8 | 7.7 | 24,520.2 | 10,616.1 | 35.33 | 992,952 | 200 |
| one_index | 4,338.1 | 7.8 | 27,043.1 | 4,344.3 | 19.73 | 667,472 | 150 |
| latest | 4,865.6 | 7.7 | 39,624.1 | 4,871.0 | 25.01 | 873,472 | 200 |

Query timings are for native row reads and exclude HTTP, JSON encoding and
dictionary resolution. The API parity test separately exercises the decoded
view through the existing history reader. Local CPU and WAL bytes do not
measure D1 CPU, network latency or billing. The write sample performs 50
appends and 50 confirmations in separate transactions. The model counts
changed rows plus changed history index entries, with existing dictionary
IDs. For an indexed latest lookup the expected scan is one history row.
A latest pointer adds a pointer read and write. With one history index,
the aggregate can visit all 20,000 player rows rather than about 6,667
playlist rows. D1 would need isolated replay to confirm actual billing.

At 1M matches, history grows by about 263 bytes per legacy row and 128
bytes per normalized row, including indexes. Legacy table and indexes were
107,884,544, 55,476,224 and 99,176,448 bytes. The corresponding numeric
objects were 67,006,464, 21,155,840 and 39,936,000 bytes. Normalizing saves
51.2% in this fixture. The additive shadow temporarily needs both layouts.

## Decisions and rollback

- Use BZIP2 for backups on this branch. The encrypted artifact and checksum
  format stay compatible with GPG restore. Set `D1_BACKUP_COMPRESSION=ZIP`
  to restore ZIP output. No production workflow was changed or run.
- Keep both history indexes for a future normalized cutover. The compact
  offline migration retains old tables and verifies row equality in both
  directions. API tests compare full paging, range, incremental and unchanged
  states through the shadow projection. Failed backfills roll back all shadow
  changes. The legacy reader remains canonical and requires no schema rollback.
- Keep latest-state materialization experimental. It saves a lookup path
  only when paired with fewer indexes, and extra writes offset that saving.
  A real implementation would need atomic handling of out-of-order timestamps,
  confirmation changes and ties.
- Keep JSON interning experimental. The synthetic gain relies on repetition.
  Live daily JSON had no exact duplicates. Structural changes would require
  proof that all bytes or fields used by analytics can be reconstructed.

To test migration on an offline restored SQLite snapshot:

```sh
python3 tools/storage-audit/migrate.py snapshot.sqlite shadow.sqlite
```

Continue selecting `mmr_history` or discard the shadow copy to roll back.
There is no online dual-write path or production cutover in this branch.
