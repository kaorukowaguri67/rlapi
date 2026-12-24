# Backup receipt triage

Check the encrypted artifact step, checksum verification and receipt step separately. Run 50789674697 on 2026-12-21 uploaded a 38,389-byte artifact expiring 2027-01-18. The receipt failed with HTTP 403. The former worker-json label indicated only a JSON media type. The route in this revision has no 403 response.

- [x] Reproduce the ambiguous JSON classification with a synthetic HTTP error.
- [x] Test only fixed diagnostic labels and verify unauthorized requests still fail.
- [ ] Verify WORKER_ORIGIN against the intended HTTPS Worker origin using repository Actions variable access. The connected GitHub integration returned 403 on that read. Never print the bearer token or request headers.
- [ ] After deploying the Worker and monitor, check the next scheduled receipt. For challenge-marked, correlate the UTC timestamp and request path with Cloudflare events. For unmarked-json or unmarked-other, verify the deployed version and routing before attributing the rejection. A marker is a diagnostic hint only.
- [ ] For receipt-route-marked with 401, check that the reporter and Worker use the same dedicated receipt secret. For 503, inspect D1 availability. Keep monitor and credential bridge secrets separate.
- [ ] Confirm the next successful receipt advances collector health. Verify decryption in isolation with the authorized recipient before claiming a production restore.

Rollback can revert either component independently. Older responses will be reported as unmarked. Never send a synthetic success to production or disable access controls for a probe.

## Recipient verification

On a trusted recipient machine with Python 3.11+, GitHub CLI authenticated for Actions read access, and the recipient key already available to GPG, run the following from the repository root.

```sh
python3 -B tools/verify_d1_artifact.py 17431973270 --restore
```

Omit the final flag for checksum checks only. If a storage redirect is blocked, download the original ZIP from the GitHub run page and insert `--zip /path/to/original.zip` before `--restore`. Both modes check the GitHub digest and encrypted payload checksum. Avoid direct CLI redirect output. Keep the private key and decrypted data out of GitHub, logs and shared machines.

For artifact 17431973270, expect 155 MMR rows, 12 ranking snapshots, 3 peaks and 5 health rows. The isolated SQLite test checks integrity and foreign keys. Compare counts with the original workflow before confirming recovery. The upload expires January 18, 2027. A missing private key requires recovery from the original recipient's secure storage. A replacement key cannot decrypt earlier artifacts.

The default Python HTTP identity received Cloudflare 1010 on the public receipt route. The explicit RLAPI-Observer identity reached the Worker and received the expected 401 without credentials. Check the next real upload and receipt before declaring the Actions 403 resolved.
