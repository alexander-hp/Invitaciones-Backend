# Production launch gates - 2026-12-22

## Current accepted configuration

- Protected production beta: backend `000ca06`, frontend `d379595`, Node 22.24, Atlas `velisse_prod`, independent SMTP/media credentials, readiness and operations monitoring. Staging remains separate (`24d1b3a`). The public `velisse.kyndrasoft.com` distribution serves the landing and privacy/deletion pages; do not overwrite them during SPA deployment.
- Visual editor save/reopen/publication, responsive comparison, public RSVP, media upload/read, direct S3 denial, email consent/opt-out, persistent quotas, duplicate protection and SES simulator acceptance verified. Restored populated production database backup into isolated MongoDB: 29 collections, 614 documents, 169 indexes. Short read-only beta test: 245 requests, zero errors, 10 RPS p99 371 ms. Previous local mixed and staging soak tests are separate; these results do not establish production concurrency capacity or SLA.
- All 15 Velisse CloudWatch alarms OK on the latest AWS check (including 8 operations metrics, SES feedback/rates and staging CloudFront). SNS email confirmed. Lightsail email was last confirmed `PendingVerification`; it requires independent operator confirmation.

## Catalog correction accepted

The production QA account previously owned three featured seed templates because the first authenticated catalog visitor became their owner. Ordinary template update payloads also accepted management fields, and the use endpoint returned arbitrary private templates. A payment-less paid-plan event could accrue commission from the plan list price. Commit `000ca06` addresses those paths and introduces unique system-owned templates and a guarded exact-row migration. **Deployed and accepted.**

The uploaded `backend-beta-000ca06.patch` matched SHA-256 `ccb5f35b73a2ced6331631b90df281484f794bfbd04e11e5c20c37c70f7423ba`. Applied to a fresh release copy and rebuilt from the pinned `fd1549a` image without network. `testVisualTemplateSecurity.cjs` and `testEmailQuota.cjs` passed against isolated MongoDB 8. The guarded migration dry-run found exactly 3 eligible rows and 0 modifications; applied migration modified all 3 and preserved their IDs. Production catalog checks: 3 official, 0 private for QA account, unauthorized edit 404, filtered catalog true, unique system index true, quota allowance 25. Both API readiness probes passed. Previous runner/config saved as `.before-000ca06`; do not restore the insecure catalog or reassign official designs to an ordinary account.

Synthetic fixture cleanup remains pending after acceptance. Verify exact owner email/ID, event/invitation IDs and absence of unrelated rows; remove only synthetic fixtures and analytics tied to the test account. Preserve official templates, SES scoped/global suppression and operational audit. Do not perform a collection-wide deletion or bucket-wide purge.

## Provider and release decisions

| Gate | State | Next action |
| --- | --- | --- |
| Stripe Live | Account activation incomplete, business type requested | Owner completes legal/tax/business verification. Then verify live product/price catalog, webhook signatures and one authorized checkout/refund. Never use test credentials in live configuration. |
| Facebook | Excluded from launch by owner | Keep disabled. No Meta verification required for this release. |
| Google | Independent production client active in beta; owner reports successful Google sign-in and authenticated dashboard observed | Recheck account linking and final hostname, complete OAuth publication before external users. No billing enabled. |
| WhatsApp | Text delivered; singleton failure diagnosed; container restart/reconnect restored ready without QR; old operator credential revoked; synthetic PNG accepted | Confirm image delivery and real pass render, explicitly authorize/deploy/test bounded automatic recovery. Prepared fail-closed pilot allowlist and daily attempt cap in backend; not deployed. General sending requires consent and commercial quotas before activation. |
| Private access | Migrated and accepted: WireGuard handshake, both Caddy dashboards and six beta CloudFront gates; all 28 post-migration assertions pass, external roots 403 | Check dedicated Chrome profile login/Google callback and existing media objects. Retain private access for OpenWA/QA when the customer-facing domain goes live. |
| SES | Approved and simulator-restricted | Before lifting restriction, confirm controlled real-send launch, keep opt-out/feedback/quotas on, set conservative daily caps, monitor bounce/complaint rate. No broad send on the previous one-message pilot approval. |
| Recovery | Populated Mongo restore passed | Continue routine restore drills, verify independent media-object and configuration recovery. Daily logical backups of the Atlas shared tier are not point-in-time guaranteed. |
| Public launch | Still IP restricted | Operator selects Free-only limited rollout or paid launch after required providers. Disable/hide unavailable purchase, OAuth and WhatsApp actions; do not promise their availability. |

## Final cutover checklist

1. Verify the final exact images and static manifest; run frozen-version mixed API load and critical browser flows. Record baseline host memory/disk, error rates and database capacity. Confirm backup and revert procedure, customer support presence and operator approval.
2. Keep the existing production-domain certificate and legal pages. Prepare SPA origin plus API/media behaviors, least-privilege OAC and origin secrets, CORS, cookie/auth origin and canonical invitation/unsubscribe URLs. Allowlist while validating the final hostname; keep staging and beta functional. Do not weaken the direct-origin restrictions. Check that the public unsubscribe path for existing emails remains valid; the SPA service worker must not intercept API/media paths.
3. Only after the chosen release gates pass, switch the exact public distribution configuration with fresh ETag, preserve the previous configuration privately, invalidate relevant paths and run HTTPS smoke tests. Verify anonymous public invitations and private resources, register/login, save/publish, RSVP, access/plan gates, signed media and opt-out. Keep automated providers disabled unless separately accepted.
4. Watch error rates, p95/p99, Atlas/host pressure, SES feedback and backup alarms. Roll back to the previous verified release if errors or access controls regress; preserve user data and suppression records. Public DNS/CloudFront and credential modifications must be explicit, narrowly scoped and reversible. No generic "99.9%" availability or paid plan claims from short tests.
