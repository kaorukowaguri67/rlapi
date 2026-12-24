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

## Follow-up measurements

### Production JSON

The follow-up snapshot grew by one distribution row, from 205,171 to
**208,538 raw bytes**. The three read-only SELECTs scanned 43 rows and
reported zero writes. Only aggregate measurements left the Cloudflare tool.

| Payload family | Raw bytes | Unique raw bytes | Interned top-level fields | Independent gzip | Whole-series gzip |
| --- | ---: | ---: | ---: | ---: | ---: |
| Ranking snapshots | 130,693 | 130,693 | 90,469 | 68,007 | 25,049 |
| Distribution snapshots | 73,535 | 73,535 | 31,834 | 24,655 | 7,474 |
| Distribution debug | 4,310 | 4,310 | 4,402 | 1,404 | 1,405 |
| **Total** | **208,538** | **208,538** | **126,705** | **94,066** | **33,928** |

Parse and reserialize produced the same bytes. Field interning and independent
gzip both passed exact reconstruction. Ranking snapshots contained 1,815 entries
over 504 distinct hashes. A shared 32-byte binary hash dictionary plus ordered
numeric JSON pairs totaled **31,687 bytes**, excluding B-tree and manifest overhead.
It reconstructed the original JSON byte for byte. Whole-series gzip is useful for
backups. Independent gzip retains single-snapshot access. No live payload
conversion was applied. Distribution queries use JSON predicates and would need
equivalent indexed metadata before compressed payloads could replace inline JSON.

### Clustered history

The candidate uses a composite `(player, observed_at, id)` primary key in a
`WITHOUT ROWID` table. A unique secondary ID index supports global revision
and append-order queries. The covering variant adds MMR and confirmation time
to the playlist index. SQL timings below select full **decoded** page rows and
include dictionary joins. They exclude network transfer and event inference.

| Matches | Legacy bytes | Numeric bytes | Clustered bytes | Covering bytes | Legacy page p50/p95 µs | Clustered page p50/p95 µs | Covering page p50/p95 µs |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 50 | 24,576 | 32,768 | 32,768 | 32,768 | 8.2 / 104.6 | 8.6 / 79.5 | 8.1 / 93.4 |
| 1,000 | 225,280 | 139,264 | 139,264 | 147,456 | 46.8 / 312.2 | 41.4 / 423.2 | 39.1 / 104.7 |
| 10,000 | 2,158,592 | 1,073,152 | 1,130,496 | 1,208,320 | 699.8 / 1,557.0 | 553.8 / 1,417.4 | 1,297.1 / 2,650.2 |
| 100,000 | 24,825,856 | 11,247,616 | 10,895,360 | 12,197,888 | 8,110.1 / 18,000.5 | 2,867.3 / 6,142.5 | 3,166.0 / 4,772.7 |
| 1,000,000 | 262,541,312 | 128,118,784 | 122,585,088 | 136,556,544 | 6,211.0 / 10,352.6 | 5,039.5 / 8,634.1 | 2,472.0 / 3,364.8 |

At 1M matches, clustering used **53.3% less storage** than legacy and cut
projected-page p50 by **18.9%** in this run. The covering variant cut p50
by **60.2%** against legacy while using more space than the skinny clustered
variant. It varied across scales. Local page median CPU was
6,216.2 µs legacy,
5,043.2 µs clustered and
2,473.8 µs covering.

The clustered plan uses the composite primary key for ordered pages, without
an extra row lookup per history entry. Latest-state queries use the playlist
index. The covering variant avoids the row lookup for the tested latest-state
projection but stores the confirmation timestamp in the index, so confirmation
changes can also write an index entry. The model is three writes per history
insert for all four layouts, one write per confirmation for the skinny layouts
and two for the covering variant. A 1,001-row page has the same history-row
limit plus dictionary lookups in normalized variants. Exact D1 billing for
the candidates was not measured. The normalized schema was benchmarked locally,
and no D1 schema was migrated.

Compressed 1,024-row archive segments held 1M full observations in
**15,122,771 bytes** with the largest segment 15,622
bytes. Encoding took 7.949 CPU seconds and decoding plus record
verification took 4.714 CPU seconds. This is an archive
experiment. It would need segment indexes and predecessor evidence to replace
online history pages.

The clustered shadow is opt-in using `migrate.py --layout clustered`.
Legacy history stays authoritative. Tests cover rollback, global revision
uniqueness, page cursors, incremental responses, confirmations and season
transitions. Use the [query plans and CPU results](../tools/storage-audit/layout-results.json)
to compare candidates. Run `python3 -B tools/storage-audit/layouts.py` to reproduce.

### Encrypted backup and restore

Each synthetic SQL dump was encrypted with an ephemeral GPG recipient using
ZIP and BZIP2. Decryption matched the source SHA-256. Each decrypted dump
loaded into SQLite and passed integrity and row count checks. Restore timings
include those checks. See [full wall and CPU measurements](../tools/storage-audit/backup-results.json).

| Matches | ZIP artifact bytes | BZIP2 artifact bytes | ZIP restore/check s | BZIP2 restore/check s |
| ---: | ---: | ---: | ---: | ---: |
| 50 | 1,556 | 1,513 | 0.001 | 0.003 |
| 1,000 | 16,086 | 11,711 | 0.007 | 0.008 |
| 10,000 | 152,731 | 101,004 | 0.120 | 0.082 |
| 100,000 | 1,524,551 | 998,330 | 1.210 | 1.049 |
| 1,000,000 | 15,438,578 | 10,001,531 | 12.096 | 14.532 |

At 1M matches, ZIP/BZIP2 encryption used 3.59/16.48
CPU seconds. Decryption used 0.83/4.52
CPU seconds. Run `python3 -B tools/storage-audit/backup_benchmark.py` to reproduce.
