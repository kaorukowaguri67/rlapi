# Public replay trajectory test fixture

This file is a 16-frame excerpt of a public Boxcars replay (rlcs.replay), retrieved from the disposable replay engine after successful analysis. Source: collector workflow 48826955814; SHA-256 of original replay: 709c0cde2286a1ae0df40de7d58e650371e103f2b4dbf9c8316ac3d53913fc6e. It preserves the actual anonymous numeric frames (including null team telemetry), not generated movements. It contains no player names, account IDs or credentials. The excerpt begins at the original replay timestamp, not zero. It is used only by browser CI; not embedded in the production binary or available as a website match.

The separate controlled fixture tests exact scores, seeking, malformed data, and status transitions. The real excerpt tests the actual analyzer's schema and rendering of its six anonymous slots. Neither test is a live website deployment.
