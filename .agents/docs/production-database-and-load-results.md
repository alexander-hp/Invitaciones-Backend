# Velisse: preparation and performance (2026-12-22 UTC)

## Atlas production database

- Verified distinct Atlas projects `Velisse-Prod` and `Velisse-Staging`;
  production cluster `velisse-prod`, Free, MongoDB 8.0.40, 512 MB, 500
  connections, no managed backup or autoscaling. No paid tier was added.
- Production database `velisse_prod` on `velisse-prod.4e5khpw.mongodb.net`.
  SCRAM principal `velisse_prod_app` has `readWrite@velisse_prod`, scoped to
  the production cluster. The Atlas allowlist contains only the existing
  Lightsail public IPv4 /32. No ingress exception for this workstation.
- Connection URI saved as systemd encrypted credential
  `/opt/velisse/secrets/mongodb-prod.cred`, name `velisse-mongodb-prod`, mode
  0600. Host-key encryption protects against accidental disclosure but does
  not protect against compromise of the host; move to independently managed
  secret storage when deploying the live API. No URI/password in Git.
- A disposable container using the deployed API image `04bd1bd` connected
  successfully, initialized its 26 models and 161 indexes, and passed
  read/write/cleanup with a temporary marker. The newer Facebook deletion
  model was initialized separately from the branch schema. Final Atlas
  inventory: 27 collections, 165 indexes (including `_id`), zero documents.
  Negative authorization test against another DB name on the prod cluster
  returned AtlasError 8000 with an authorization denial.
- `scripts/prepareProductionDatabase.cjs` reproduces that initialization
  from the current source models. It requires an empty database, exact URI
  target, explicit flag, and encrypted credential via stdin. It creates
  indexes without dropping any existing ones. Run in a trusted container
  with the matching source tree and only the production credential; do not
  mount the staging environment file. Seed only approved system catalog
  data, create the real admin account, and provision independent off-site
  production backup before allowing public writes. No customer, admin, or
  staging records were copied, and the public API was not switched.

## Remote mixed load: real Lightsail + Atlas staging

API image `04bd1bd`, Node 22.24, 2 vCPU, 4 GB RAM, API container 1.5 CPU /
1400 MiB limit, Atlas Free. Five synthetic events, 750 guests, 10 sections
and 100 layers per invitation (18,108 bytes per design). 40% public reads,
20% guest lists, 20% dashboard, 10% editor PATCH (draft), 10% RSVP POST.
Mailpit isolated; Stripe Test; WhatsApp disabled. Existing per-IP production
rate limits left active. Requests originated inside API container, so these
measure HTTP/API + real Atlas network, not CloudFront or browser rendering.

| Target rps / batch | Duration (s) | Requests | p95 (ms) | p99 (ms) | Failures |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 15 | 30 | 286 | 303 | 0 |
| 5 | 20 | 100 | 139 | 199 | 0 |
| 10 | 20 | 200 | 195 | 262 | 0 |
| 1 | 120 | 120 | 68 | 106 | 0 |

450/450 HTTP responses succeeded; 175 seconds total test phases. At 10
rps, per-route p99: public 115 ms, guest list 209 ms, dashboard 262 ms,
draft save 210 ms, RSVP 287 ms. These per-route p99s are maximum observations
for the 20-80 samples per route, not long-term percentile guarantees.
Zero duplicate RSVP groups. Run `854445f673f7` cleanup independently checked:
zero synthetic users, events, invitations, guests, or RSVPs remain. Activity
and event logs scoped to the synthetic event IDs were also deleted. Mailpit
may retain synthetic messages. API `/ready` returned `{"ok":true}` after
load; memory snapshot 143.2 MiB API, 95.45 MiB idle OpenWA, 13.37 MiB Mailpit;
this is a post-load snapshot, not measured peak memory.

Reproduce with `scripts/probeStagingMixedLoad.cjs` in the staging API's
working directory (copy the script into `/app/scripts` first). It refuses
non-staging DB, non-test Stripe or non-Mailpit SMTP. Do not change rate
limits or spoof IPs. Stop on HTTP failures. Wait for the quota window to
reset before rerunning. This is a short validation, not a saturation test.

## Local mixed benchmark

`LOAD_WRITES=true`, `LOAD_SECONDS=8`, `LOAD_CONCURRENCY=5,20,50`,
`node scripts/testLoad.js`: isolated local Mongo, Node 20.11.1, 20 events,
3000 guests, no live providers or production rate limits.

| Concurrent requests | Requests | RPS | p95 ms | p99 ms | RSS MB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | 1542 | 192 | 49.4 | 65.9 | 283 |
| 20 | 1720 | 213 | 189.3 | 202.6 | 315 |
| 50 | 1704 | 209 | 489.3 | 522.5 | 369 |

4,966 requests, zero failures, 200 distinct saved RSVP responses, zero
duplicate groups. The benchmark's temporary database was dropped by its
finally block. Local throughput is not a Lightsail capacity estimate.

## Email

- `mail.velisse.kyndrasoft.com` and `soporte@kyndrasoft.com`: Verified.
  Default configuration set `velisse-transactional`; account-level bounce
  and complaint suppression enabled. SES production access remains false,
  200 messages/day and 1/s; sending enabled.
- An initial SMTP send to the verified alias returned 554 Access denied on
  recipient identity. SES sandbox checks recipient identity permissions.
  Updated only the staging SMTP principal inline policy
  `VelisseStagingSesOnly` to allow the two explicit identity resources and
  the configuration set. `ses:FromAddress` remains the exact invitation
  sender, recipient list remains only the verified support alias and success
  simulator; additionally require non-null recipient context. No wildcard.
- Single real test to support alias accepted by SMTP after the fix, subject
  `Velisse: prueba de correo`. Recipient should confirm inbox delivery.
  Mailpit remains configured on staging; no live bulk sends activated.
  AWS documentation: https://docs.aws.amazon.com/ses/latest/dg/getting-started-transactional.html

## Release decision and next gates

Observed success is encouraging, but does not establish 99.9% availability,
maximum capacity, or simultaneous human editor count. Keep the existing
Lightsail plan for initial private beta. Next: 30-60 minute mixed load with
multiple authorized clients, measured CPU/burst credit, memory peak,
free-cluster throughput, realistic image uploads, browser rendering,
publishing, and concurrent RSVP capacity enforcement. Suggested initial
targets: p99 < 500 ms for JSON routes, <1% errors, no sustained CPU credit
depletion, no DB/user data mixing. Set alerts and verify recovery from S3.
Atlas Free can be restrictive as real event data and analytics accumulate;
monitor capacity, and upgrade only based on observed demand and recovery
requirements. Separate production backup and live credentials, SES out of
sandbox with consent/bounce handling, Stripe Live onboarding, and controlled
rollout remain pending. Facebook and WhatsApp can remain disabled for beta.

## Follow-up: 30-minute soak (2026-12-22)

Run `e6330e53a9b2`, same deployed image and isolated staging dataset.

| Target RPS | Period | Requests | p95 ms | p99 ms | Failures |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 30 min | 1800 | 52 | 113 | 0 |
| 10 | 20 s | 200 | 192 | 239 | 0 |

No duplicate RSVP groups; fixture cleanup completed and API readiness
returned 200. All staging containers healthy. Observed peak API memory
221.1 MiB, sampled CPU 31.89%, minimum host available memory 2,469,116 kB.
Lightsail burst credit percentage increased from 33.75% to 35.42%.
These are sampled metrics, not absolute peaks or an availability SLA.

Five parallel editors also exercised 10 signed PNG uploads (1200 x 900,
62,454 bytes), draft isolation, publication and public media retrieval.
All passed, including authenticated byte comparison and anonymous direct
S3 access denial; all 10 test keys deleted. This is an API/storage test,
not a full browser rendering or CDN throughput benchmark.

An independent concurrency probe revealed overselling: three of five
simultaneous confirmations succeeded for one seat. The branch fixes this
with a shared transactional write on the invitation before reading
capacity and saving a response. Regression test passed both standalone
development MongoDB and an isolated MongoDB replica set (one 201 and
four 409 responses; released seat reusable; mixed RSVP endpoints safe).
The corrected image still needs remote deployment and repeat validation.

## Independent backups

Staging encrypted S3 archive was retrieved, checksum verified, decrypted
using its recovery key, re-encrypted for temporary transfer, and restored
in an isolated MongoDB 8 container. 27 collections, 449 documents, 162
indexes, zero failed restores. Temporary recovery resources removed.

Production has a distinct private, versioned bucket and recovery KMS key,
separate writer principal limited to PutObject under daily/, and a 30-day
lifecycle (noncurrent versions 7 days). The Lightsail host has only the
public recovery certificate and encrypted writer credential, not the
private recovery key. The latter is held independently in SSM SecureString.
The systemd timer runs daily near 10:00 UTC, separately from staging.
Two production snapshots uploaded successfully; latest SHA-256 matched
and the archive decrypted and passed gzip integrity validation in CloudShell.
The database was empty, so a populated production restore drill remains.

## SES follow-up

Inbox delivery confirmed by account owner. Consent control, event-level
opt-out and global bounce/complaint suppression tested locally; the
frontend presents an explicit authorization checkbox. Production SES
requires consent regardless of the optional development flag.
SNS topic, encrypted SQS queue and dead-letter queue created in us-east-1,
with SES publishing restricted to the existing configuration set and
queue delivery restricted to that topic. Official SES simulator sends
accepted; permanent bounce and complaint observed in the queue.
See `ses-feedback-runbook.md` for the remaining deployment gates.
Production access remains disabled.
