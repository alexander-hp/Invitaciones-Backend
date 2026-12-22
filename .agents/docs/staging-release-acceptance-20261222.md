# Staging release acceptance - 22 December 2026

Scope: staging only. No production API, database, distribution, queue or
WhatsApp session changed. Staging is still IP-restricted.

## Deployed versions

- Backend image `velisse-api:24d1b3a`, healthy on 127.0.0.1:4001, `/ready`
  returned 200. Started from verified c29b137 archive, then applied the
  runtime changes of ea100b0 and 24d1b3a. Stripe test, Mailpit and disabled
  WhatsApp confirmed; MongoDB database `velisse_staging`.
- Frontend CloudFront E6Y3O3H11SY4D, `/releases/05e5baf`, Deployed;
  invalidation IQ50XJGCW3BN7DLLVPO80FM56 Completed. Existing bundles
  from 21096b3 retained; only generated navigation manifest changed.
  Browser loaded main.1560541581ce60a4.js; 225 manifest hashes verified
  against S3 for both releases. API and media navigation bypasses the SPA.
- Rollback: prior images and release prefixes retained. Protected staging
  env/Compose copies before c29b137 and subsequent Compose copies before
  ea100b0 and 24d1b3a retained. Restore matching staging compose env and
  image and worker release env together; change only frontend origin path
  with current ETag. Never restore the production configuration.

## Staging acceptance results

- 5 publish/media scenarios passed; ten temporary S3 objects cleaned.
- Mixed workload c29b137: 450 requests, zero HTTP/network failures, zero
  duplicate RSVP records. Five synthetic events, 150 guests each; fixture
  cleanup confirmed. These are phase-specific percentiles, not SLA claims.

| Requests/sec target | Requests | Seconds | p95 ms | p99 ms |
| --- | ---: | ---: | ---: | ---: |
| 2 | 30 | 15 | 168 | 172 |
| 5 | 100 | 20 | 171 | 201 |
| 10 | 200 | 20 | 296 | 696 |
| 1 | 120 | 120 | 168 | 301 |

- Atomic capacity: 5 simultaneous confirmations for 1 spot returned
  201,409,409,409,409; cancellation freed the spot. Mixed normal RSVP,
  guest session and registration competing for 2 spots returned
  201,409,409; attending count remained 2. Fixtures cleaned.
- Consent: rejected unauthorized guests, permitted authorized address,
  verified Mailpit invitation and link, revoked after opt-out (also after
  delete/reimport), invalidated consent on email change; collaborator
  email required permission. Repeated successfully on final 24d1b3a image.
- Browser HTTPS opt-out: valid synthetic link initially exposed two real
  bugs: SPA service worker interception and CORS rejection on same-origin
  form submission with no-referrer. Fixed by ngsw-bypass query, excluding
  API/media paths in frontend navigation policy, and same-origin referrer
  policy on opt-out HTML only. GET confirmation and button POST then
  succeeded; exact synthetic suppression verified in Mongo and removed.
- Local URL/token and generated navigation policy checks passed. Full
  local Mongo integration test could not connect to localhost:27017;
  the guarded remote consent probe exercised the equivalent flows instead.
  The old no-provider smoke probe intentionally refused configured test
  Stripe/Mailpit; do not weaken that guard.

## SES

- DKIM SUCCESS, validated identity; account sandbox 200/day, 1/sec.
- Active staging timer `velisse-staging-ses-feedback.timer`, enabled and
  one-minute interval. Worker release pinned to final staging API image.
  Scoped IAM principal has only receive/delete on staging SQS. Secret
  transferred using verified ephemeral RSA OAEP and stored in systemd
  encrypted credential; plaintext only in protected runtime memory.
- Official SES mailbox simulator bounce + complaint processed (2/0),
  verified both suppression reasons in staging, repeated bounce (1/0)
  confirmed unique record, then removed only two simulator rows. Queue
  and DLQ empty, timer/service successful. Application mail still uses
  Mailpit; test events used explicit staging SES configuration set.

## Remaining production gates

1. Confirm notification emails for SNS and Lightsail; as of rollout
   still PendingConfirmation/PendingVerification. Test actual delivery.
2. Add monitoring for readiness without traffic, disk/RAM, backup age,
   and persistent worker failures. Existing CloudWatch alarms reported OK;
   backup timer remains active. Evaluate 10 RPS p99 before promising an SLA.
3. With separate authorization, deploy and validate production API,
   production feedback worker, HTTPS opt-out and manual support procedure;
   only then request SES production access. Do not activate live mail yet.
4. Complete Stripe Live and Meta business/identity verification, real
   WhatsApp number/test, final payment and go/no-go in production.
