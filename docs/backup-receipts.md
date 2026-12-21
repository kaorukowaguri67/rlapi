# Backup receipt triage

Check the encrypted artifact step, checksum verification and receipt step separately. Run 50789674697 on 2026-12-21 uploaded a 38,389-byte artifact expiring 2027-01-18. The receipt failed with HTTP 403. The former worker-json label indicated only a JSON media type. The route in this revision has no 403 response.

- [x] Reproduce the ambiguous JSON classification with a synthetic HTTP error.
- [x] Test only fixed diagnostic labels and verify unauthorized requests still fail.
- [ ] Verify WORKER_ORIGIN against the intended HTTPS Worker origin using repository Actions variable access. The connected GitHub integration returned 403 on that read. Never print the bearer token or request headers.
- [ ] After deploying the Worker and monitor, check the next scheduled receipt. For challenge-marked, correlate the UTC timestamp and request path with Cloudflare events. For unmarked-json or unmarked-other, verify the deployed version and routing before attributing the rejection. A marker is a diagnostic hint only.
- [ ] For receipt-route-marked with 401, check that the reporter and Worker use the same dedicated receipt secret. For 503, inspect D1 availability. Keep monitor and credential bridge secrets separate.
- [ ] Confirm the next successful receipt advances collector health. Verify decryption in isolation with the authorized recipient before claiming a production restore.

Rollback can revert either component independently. Older responses will be reported as unmarked. Never send a synthetic success to production or disable access controls for a probe.
