# Production beta acceptance and SES pilot - 2026-12-22

## Deployment status

- Backend `24d1b3a` and frontend `05e5baf` were exercised on the IP-restricted beta. No public DNS, staging provider, payment or WhatsApp changes.
- Production SMTP now loads its own encrypted `prod-smtp.cred` only when `/opt/velisse/secrets/enable-beta-smtp-pilot` exists. The runner verifies database, consent, sender, TLS settings and disabled Stripe/WhatsApp. Default SES identity configuration set is `velisse-transactional`.
- `production-ses-pilot-policy.json` permits only the three SES simulator recipients plus `soporte@kyndrasoft.com`, explicitly authorized by the owner for this test. IAM simulation denied `qa@example.test` for both the identity and configuration-set resources. No general recipient permission was granted. To stop pilot SMTP, remove the exact marker and restart `velisse-production-beta.service`; replace the IAM policy with `production-ses-simulator-policy.json` to revoke the real recipient immediately.
- Approval `GRANTED`, 50,000/day, 14/s. SES counter rose from 2 to 3, matching one real pilot email. Do not interpret SES quota as an application send limit; before general launch enforce per-event and per-user quotas, rate limiting, and delivery/idempotency controls. No broad real sending enabled.

## Browser and production verification

- Registered a synthetic organizer `qa-beta-mxz2jonk@example.test`, landed on dashboard, created a Free event for 2027-02-14 and created an invitation using the essential modules. Saved headline/subtitle, selected Classic Vertical, published and loaded the guest-facing invitation over HTTPS.
- Submitted public RSVP using a reserved fictitious phone. Success appeared in the invitation, administrator RSVP tab reported one confirmed person with the test message. Contact-free RSVP was rejected as expected, though the form should clearly label required contact.
- Added the authorized support recipient through Guests, initially without consent. Explicitly captured consent via the edit form, then verified the stored consent and `assertGuestConsent` rejection for a synthetic unconsented recipient without sending a message.
- Sent exactly one real invitation from the Communication individual Email action. UI showed `Email enviado` and 1/25 email usage. Verified receipt in Gmail via the support alias, correct sender and February 14 date, personalized invitation link, and scoped HTTPS opt-out. Link opened and recognized the synthetic support guest. Confirmed opt-out in browser and verified the production suppression record plus `EMAIL_SUPPRESSED` from the consent guard without a second send. Keep the test suppression record scoped to this event; never remove global suppression.
- Eight CloudWatch alarms were OK after the pilot; both API readiness checks passed. SNS email subscription has a real subscription ARN (confirmed), while Lightsail contact still reported PendingVerification. Verify the independent Lightsail email verification before relying on it.

## Regression findings and fixes

1. Public Classic Vertical displayed Saturday February 13 for date-only `2027-02-14T00:00:00.000Z`. Calendar link also used a UTC-midnight timed event instead of an all-day event. Frontend `1f5a931` introduces date-only formatting for the public templates and shared calendar range generation for the covered templates. Backend helper aligns email, WhatsApp and generated pass date display. Timed instants keep their existing formatting. Full event-local timezone data for timed events remains a separate improvement.
2. Starting the Editorial visual design with a published classic invitation failed draft save because the accompanying pass template had layer height below 1 (base and mobile overrides). The editor now bounds pass layer geometry at creation and across all loaded pass drafts before persistence, including device overrides; standalone pass editor applies the same size boundary. Published classic page stayed visible during the failed save. The next step is deployment and repeat of this exact browser flow to verify persistence/reopen and visual publication.

## Tests and pending release

- Frontend TypeScript app and spec compilation passed; optimized Angular build completed (initial 7.57 MB raw, 1.05 MB estimated transfer). Existing style-budget and CommonJS warnings remain. Focused Node test passed date formatting in Mexico City, UTC and Tokyo and 666 pass layers across 36 template/preset combinations. Backend date test passed across the same timezones. No full Karma suite executed.
- Prepared frontend delta ZIP `frontend-beta-1f5a931.zip` (SHA-256 `ac98d29da727fe02ca44330aa114544942b2b4c6f628dcfa37462dced7dfb02e`). It contains the six changed root assets, including index and service-worker manifest. Copy previous beta prefix to new release prefix, upload delta, verify every ngsw hash against S3, then change only the beta frontend origin path. Preserve old chunks for existing service workers. Browser file-upload access was blocked; do not claim this release was deployed until verified.
- Synthetic event `6b2ac8e3e7245866b31e1d5a` and invitation `6b2ac8fae7245866b31e1d6e` are isolated test fixtures for the repeat of the visual save flow. Keep no other real guest data. Remove only these fixtures and their scoped test records after acceptance; avoid additional sends.
