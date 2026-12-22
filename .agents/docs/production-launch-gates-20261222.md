# Production launch gates - 2026-12-22

## Current accepted configuration

- Protected production beta: backend `fd1549a`, frontend `d379595`, Node 22.24, Atlas `velisse_prod`, independent SMTP/media credentials, readiness and operations monitoring. Staging remains separate. The public `velisse.kyndrasoft.com` distribution serves the landing and privacy/deletion pages; do not overwrite them during SPA deployment.
- Visual editor save/reopen/publication, responsive comparison, public RSVP, media upload/read, direct S3 denial, email consent/opt-out, persistent quotas, duplicate protection and SES simulator acceptance verified. Restored populated production database backup into isolated MongoDB: 29 collections, 614 documents, 169 indexes. Short read-only beta test: 245 requests, zero errors, 10 RPS p99 371 ms. Previous local mixed and staging soak tests are separate; these results do not establish production concurrency capacity or SLA.
- Eight CloudWatch alarms OK, SNS email confirmed. Lightsail email still `PendingVerification`; it requires independent operator confirmation.

## Blocking catalog finding

The production QA account owns three featured seed templates because the first authenticated catalog visitor previously became their owner. Ordinary template update payloads also accepted management fields, and the use endpoint returned arbitrary private templates. A payment-less paid-plan event could accrue commission from the plan list price. Commit `000ca06` addresses those paths and introduces unique system-owned templates and a guarded exact-row migration. Local cross-account, seed concurrency, moderation, migration repeat, persistence and email-quota regression tests passed. **Not deployed yet.**

Upload `backend-beta-000ca06.patch` (SHA-256 `ccb5f35b73a2ced6331631b90df281484f794bfbd04e11e5c20c37c70f7423ba`) to the private beta bucket `deployment-inbox/`. Apply to a fresh copy of `fd1549a`, build from the pinned existing image, run catalog tests in isolated MongoDB, then run migration dry-run against the exact three verified seed IDs with the beta DB guard. Before exposing the new catalog handler, migrate the rows (old owner is synthetic and has no other-owner references); it preserves their IDs and prevents community reward attribution. If dry-run detects commission records or other users' references, stop and review rather than deleting them. Verify the system-key unique index, three official designs, visibility filters, personal template isolation and API readiness. Keep the previous image and its config for rollback, but do not open a vulnerable catalog or reassign official designs to an ordinary account.

Do not clean the synthetic owner before migration. After acceptance, verify exact owner email/ID, event/invitation IDs and absence of unrelated rows; remove only synthetic fixtures and analytics tied to the test account. Preserve official templates, SES scoped/global suppression and operational audit. Do not perform a collection-wide deletion or bucket-wide purge. The synthetic account currently also has three official rows; preserve them until migration is verified.

## Provider and release decisions

| Gate | State | Next action |
| --- | --- | --- |
| Stripe Live | Account activation incomplete, business type requested | Owner completes legal/tax/business verification. Then verify live product/price catalog, webhook signatures and one authorized checkout/refund. Never use test credentials in live configuration. |
| Facebook | App unpublished, business unverified | Owner completes Meta verification and required review. Keep disabled until real callback/login test. |
| Google | Production config disabled | Verify client and allowed HTTPS origin/callback for final domain, then complete login and account-linking test. |
| WhatsApp | Production disabled; number pending | Provision approved number and QR session; test allowed recipient, pass media and fallback before enabling plan benefits. |
| SES | Approved and simulator-restricted | Before lifting restriction, confirm controlled real-send launch, keep opt-out/feedback/quotas on, set conservative daily caps, monitor bounce/complaint rate. No broad send on the previous one-message pilot approval. |
| Recovery | Populated Mongo restore passed | Continue routine restore drills, verify independent media-object and configuration recovery. Daily logical backups of the Atlas shared tier are not point-in-time guaranteed. |
| Public launch | Still IP restricted | Operator selects Free-only limited rollout or paid launch after required providers. Disable/hide unavailable purchase, OAuth and WhatsApp actions; do not promise their availability. |

## Final cutover checklist

1. Verify the final exact images and static manifest; run frozen-version mixed API load and critical browser flows. Record baseline host memory/disk, error rates and database capacity. Confirm backup and revert procedure, customer support presence and operator approval.
2. Keep the existing production-domain certificate and legal pages. Prepare SPA origin plus API/media behaviors, least-privilege OAC and origin secrets, CORS, cookie/auth origin and canonical invitation/unsubscribe URLs. Allowlist while validating the final hostname; keep staging and beta functional. Do not weaken the direct-origin restrictions. Check that the public unsubscribe path for existing emails remains valid; the SPA service worker must not intercept API/media paths.
3. Only after the chosen release gates pass, switch the exact public distribution configuration with fresh ETag, preserve the previous configuration privately, invalidate relevant paths and run HTTPS smoke tests. Verify anonymous public invitations and private resources, register/login, save/publish, RSVP, access/plan gates, signed media and opt-out. Keep automated providers disabled unless separately accepted.
4. Watch error rates, p95/p99, Atlas/host pressure, SES feedback and backup alarms. Roll back to the previous verified release if errors or access controls regress; preserve user data and suppression records. Public DNS/CloudFront and credential modifications must be explicit, narrowly scoped and reversible. No generic "99.9%" availability or paid plan claims from short tests.
