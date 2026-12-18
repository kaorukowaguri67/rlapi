# Independent Rocket League release discovery

This is a read-only companion to the existing tested SDK updater. It polls the official Rocket League news index and documented Steam News API for application 252950, parses patch notes, and compares an explicitly labeled game build (when available) against the live API and repository build. It never downloads executables, examines game memory, intercepts authentication, guesses secrets, or changes production. Absence of an internal build ID is reported as unknown. Steam public patch numbers are not PsyNet build IDs.

The workflow runs every two hours and can run manually. Reports are in the Actions job summary. One source may be unavailable; disagreement is recorded separately rather than silently resolved as compatibility evidence.

The next integration point is a genuinely authorized compatibility metadata source providing the complete game build, feature set and build secret. Until such a source is identified, the existing stable upstream SDK updater remains the only automated source of a complete candidate. The existing tests, exact-head guard, live verification and limited rollback remain in effect. Never publish raw credentials or unverified configuration in the report.
