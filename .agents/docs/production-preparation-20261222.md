# Production preparation and monitoring - 22 December 2026

## Current operation

Staging API `24d1b3a` remains healthy on 127.0.0.1:4001. The production
API remains unpublished (HTTP 503); no process listens on port 4000.
The production web distribution E21TPFL3JKC64O is deployed with a private
S3 origin; landing/privacy/deletion URLs return HTTP 200. The bucket
contains only the legal/landing files, not the Angular application yet.

Instance snapshot: 3,832 MiB total, 2,916 MiB available, root disk 18% used.
Ten existing alarms OK (seven CloudWatch, three Lightsail). Latest daily
staging and production backups were 28,521 and 3,788 bytes respectively,
uploaded at 09:00:40 and 10:03:33 UTC. Both daily timers are active.
Full restore from the latest encrypted backup is still a release gate.

SNS email subscription confirmed; message published with subject
`Velisse: prueba de alerta` (operator inbox confirmation pending).
Lightsail email status still PendingVerification despite operator having
confirmed the received email. Do not claim notification delivery until
verified.

## Production SES worker - deployed and tested

Operator authorized production feedback setup and simulator-only testing.
Existing IAM user `velisse-ses-feedback-prod-worker` permits exactly
ReceiveMessage/DeleteMessage on `velisse-ses-feedback-prod`; dedicated
encrypted credential was installed with verified ephemeral RSA OAEP and
systemd credential name `sqs`. Mongo credential uses the existing
`velisse-mongodb-prod` systemd credential. Neither secret is in Git.

`velisse-production-ses-feedback.service` and `.timer` installed; image
`velisse-api:24d1b3a` pinned; timer active/enabled; only production DB and
production SQS destination are used. Production DB hostname/name/account
checked before every execution. No SMTP or Stripe credentials are supplied.
Empty poll succeeded; real SES simulator bounce/complaint processed 2/0,
both exact records verified in production. Repeated bounce processed 1/0,
unique record count remained one per simulator address. Only two exact
simulator records were cleaned. Prod queue, DLQ and staging queue empty.
Staging readiness and test Stripe/Mailpit configuration unchanged.

SES DKIM and support alias verified; sandbox remains 200/day, 1/sec, account
suppression for permanent bounce and complaint enabled. Do not request
production access until the public opt-out endpoint and production SMTP
configuration are ready; stage tests and worker tests are now complete.

## Health metrics - prepared, not yet activated

`deploy/monitor-velisse.py`, service, timer, IAM policy and alarm script
are versioned. Seven fixed metrics on a five-minute schedule: staging
readiness, memory, disk, both SES worker completion heartbeats, and
latest S3 backup age for each environment. Alarms on two consecutive
bad/missing samples, threshold memory 85%, disk 80%, backup age 30 hours.
The dedicated monitoring credential creation was blocked pending explicit
authorization; do not reuse unrelated AWS credentials. Estimated gross
monthly charge for seven custom metrics/standard alarms is USD 2.80 before
free allowances (CloudWatch pricing). No new alarm billed or created yet.

Install the monitor credential encrypted under name `monitor`, use the
exact least-privilege policy in `staging-monitor-policy.json`, install
script and units, run a manual cycle, then enable timer and create alarms.
Verify all seven data points, then validate an alert through an approved
test (no induced outage). CloudWatch dimensions are `Host=velisse-prod`.
Never expose the AWS secret in command-line arguments or logs.

## Remaining production gates

- Production-only private media bucket and OAC, CORS for exact public
  frontend origin, dedicated app role; assess private guest assets vs
  public invitation assets and quota enforcement. Do not repurpose web or
  staging media bucket. Test anonymous S3 denial and intended CDN reads.
- Prepare production API env with independent JWT, exact production Mongo,
  live Stripe credentials/products/webhooks, SMTP credentials and enforced
  consent. No staging env inheritance. Use updated `auditReleaseConfig.js`
  and `testReleaseConfig.js` prior to enabling ingress. These are static
  checks, not substitutes for provider and application tests.
- Deploy current Angular release to a new prefix, preserve existing legal
  pages, verify service-worker navigation rules, public API and validated
  opt-out via HTTPS. Keep maintenance gate until approved release.
- Complete SES production request and delivery test, Stripe Live approval,
  verified OAuth origins, admin setup and final recovery drill. WhatsApp
  and Facebook can remain disabled during beta if disclosed to customers.
- New local monitor/policy and release-config tests passed; public media
  security checks and Stripe account/mode/catalog tests passed. Full local
  Mongo integration suite unavailable (localhost:27017 timed out); local
  Docker access unavailable. Remote simulator and readiness tests succeeded.

References: https://aws.amazon.com/cloudwatch/pricing/ and
https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html.
