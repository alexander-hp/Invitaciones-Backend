# Staging rollout, SES and alarms (2026-12-22 UTC)

## Verified in AWS

- SES remains in sandbox, sending enabled. Domain DKIM verified; no real
  guest messages sent.
- New configuration set `velisse-transactional-staging` publishes BOUNCE
  and COMPLAINT to `velisse-ses-feedback-staging` SNS topic and encrypted
  SQS queue. A separate encrypted dead-letter queue has 14-day retention;
  five retries. Production has its own existing configuration set and
  queues. SES/SNS and SNS/SQS policies restrict source resources.
- Official bounce and complaint simulator sends for the staging
  configuration set were accepted. Queue count 3 (including validation);
  permanent bounce and complaint content verified and test messages
  removed; both production queues had zero
  messages after the previous simulator cleanup. Do not repeatedly receive
  test messages with zero visibility; this can redrive them to the DLQ.
- IAM principals `velisse-ses-feedback-staging-worker` and
  `velisse-ses-feedback-prod-worker` created with only ReceiveMessage
  and DeleteMessage on their corresponding queue. No access keys created.
- The following seven CloudWatch standard-resolution alarms were created
  in us-east-1, and all actions enabled:

| Alarm | Threshold |
| --- | --- |
| velisse-ses-staging-backlog / prod-backlog | Oldest message >= 300 s, 2 x 5 min |
| velisse-ses-staging-dlq / prod-dlq | >= 1 visible message, 5 min |
| velisse-ses-bounce-rate | >= 3%, 2 x 15 min |
| velisse-ses-complaint-rate | >= 0.05%, 2 x 15 min |
| velisse-staging-cloudfront-5xx | >= 1%, 2 x 5 min |

The prod DLQ alarm entered ALARM due to the previous simulation messages.
Two simulator messages had been moved to the DLQ; the remaining one was
identified as a simulator bounce and deleted. Queue count zero afterward.
The metric may remain in ALARM until the next evaluation.
Three existing Lightsail alarms (CPU >=75%, burst <=20%, health failure)
were updated to enable Email notification without changing thresholds.
All three reported OK. SNS topic `velisse-operations-alerts` and Lightsail
contact use soporte@kyndrasoft.com. Both still await recipient confirmation;
delivery test must follow confirmation. CloudWatch cost: up to USD 0.70/mo
for seven standard alarms outside the shared free tier, plus usage.

## Release artifacts and local checks

Frontend `21096b3`: production Angular build passed (initial 7.57 MB,
estimated transfer 1.05 MB; existing component CSS budget warning).
The previous release archive's ngsw hash table matches all new hashed
assets except index.html and main.1560541581ce60a4.js. New ngsw.json
references the new main. An incremental archive contains these three
files; SHA-256:
`223da72ae36d1a27e9977a6b81b643493c7ab11c96b5ce8f055313c5cc0a558b`.
The full artifact is also available locally (191,964,569 bytes).

Backend application `c29b137`: git archive SHA-256
`1db586efb97fcacd40a6fcb06c6e21608e16132929a35a625e2154fd2a94f6e6`.
Local Docker release build with Node 22 passed; npm ci --omit=dev
reported zero vulnerabilities.

## Deployment gates (not completed yet)

Access to Lightsail browser SSH was blocked by the approval reviewer
because the shared instance is named velisse-prod. Its staging project is
velisse-staging, port 4001, database velisse_staging. The public production
gateway remains in maintenance. Wait for explicit authorization to
connect, and do not use alternative SSH ingress to bypass that decision.
CloudShell file upload also requires Chrome extension local file access.

1. Upload the verified backend archive via the approved transport; use
   `deploy/prepare-staging-release.sh` on the host. It checks hash, staging
   Compose labels, port and environment; builds only a new image.
2. Inspect the current staging project's exact compose working directory,
   config files and env file. Preserve a protected rollback copy. Set
   EMAIL_CONSENT_REQUIRED=true in the staging environment only; pin new
   VELISSE_API_IMAGE in the staging compose variables and update only the API
   (`up -d --no-deps api`). Wait for /ready, check logs. Restore prior
   image and env if readiness fails.
3. Execute `scripts/probeStagingRsvpCapacity.cjs` and
   `scripts/probeStagingConsent.cjs` in the staging container, copying
   scripts into /app/scripts or mounting read-only with the matching image.
   They require exact Atlas host/DB and Mailpit/Stripe Test/WhatsApp disabled.
   Fixtures are removed by exact scoped identifiers in finally blocks.
   Repeat media/publication and mixed load probes (observe quota window).
4. Copy existing S3 frontend release to a new immutable prefix
   releases/21096b3/, retain the old hashed object for existing tabs, overlay
   the three verified changed files (correct content types), and validate
   all new ngsw hashes. Update only staging distribution E6Y3O3H11SY4D
   frontend origin path, with current ETag and preservation of all other
   fields. Check the deployed page, API, consent checkbox and deep links
   from the allowlisted IP. Revert origin path on failure.
5. For the staging worker, provision dedicated SQS credentials securely,
   using the existing host encryption transfer procedure; no plain text
   in terminal output or Git. Install the staging-only runner, service and
   timer; configure immutable release/image in staging-feedback-release.env.
   Verify official bounce and complaint stored in EmailSuppression under
   velisse_staging; acknowledge and remove only simulator suppression rows
   after confirming both. Production queue and DB stay unchanged.
6. Test SNS and Lightsail notification delivery after recipient confirms.
   Add a heartbeat for actual API readiness, disk/RAM and backup freshness
   after deployment (current CloudFront alarm is traffic-dependent).
7. Before SES production access, prove the production worker has the
   production-only secret and queue, public opt-out URL works, and manual
   support suppression and monitoring are active. Do not submit unverified
   compliance claims or activate real sends.

AWS references:
https://docs.aws.amazon.com/ses/latest/dg/event-publishing-add-event-destination-sns.html
https://docs.aws.amazon.com/ses/latest/dg/monitor-sender-reputation.html
https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-available-cloudwatch-metrics.html
https://aws.amazon.com/cloudwatch/pricing/

## Follow-up, 22 December 16:36 UTC

- All ten configured alarms reported OK; email subscriptions still pending.
- Daily stage backup (09:00:40 UTC) and prod backup (10:03:33 UTC)
  arrived in their respective buckets. Both encrypted objects matched
  the SHA-256 metadata; this verifies the automated timer and transfer.
- Staging web remains private. 231 objects copied from releases/4e78e33/
  to releases/21096b3/; old release remains active. Created private
  deployment-inbox/ folder marker for the operator's two archives.
  New frontend must not serve traffic until the updated API and assets pass.
- SES domain verification and DKIM SUCCESS; production access still false.
- Meta basic app settings now persist transparent icon and deletion
  instructions URL after reload. Privacy and deletion URLs return 200.
  Publication remains disabled pending business/identity verification.
