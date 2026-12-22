# Production providers - 2026-12-22

## OpenWA

- S3 `kyndrasoft-velisse-prod-beta-web/deployment-inbox/openwa-produccion-63a5241.zip` verified in CloudShell, SHA-256 `0e96d892f036c576299d29df773bc05753a8015b2b85cf17222fb2fb7723ad90`.
- Attempted exact package installation through the existing Lightsail browser SSH, with output redirected to `/tmp/velisse-openwa-production-result.log`. An expired SSH connection was reconnected; command submission is not proof of deployment. HTTPS at `https://openwa-prod-velisse.kyndrasoft.com/` still fails TLS. Both beta/staging frontends and staging OpenWA returned 200 from the permitted network; external CloudShell staging OpenWA returned 403. Do not claim the production key or session exists. Do not relax the IP gate to fix TLS.
- To inspect without disclosing any keys, run `sudo docker ps -a --filter name=velisse-production-beta-openwa --format '{{.Names}} {{.Status}} {{.Ports}}'`. Inspect the local deployment log privately. The revised script reports the failed stage, uses the existing Chromium CPU override, and checks both APIs. Reuse a production volume, never a staging volume or session.
- The local provisioner test uses mocked filesystem and HTTP, proving creation/repeat behavior, mode 0600 validation, rejection of unexpected sessions and invalid roles, and denial of an administrative route. `testReleaseConfig.js`, `testWhatsAppProviders.js`, `node --check` and `bash -n` passed. This is not a real QR or message delivery test.
- OpenWA's session service resets active statuses to disconnected on restart. The real linked-session acceptance must confirm successful re-start using the persisted profile before automatic sending is enabled. The production API remains disabled. Operator keys are only for the dashboard, and the separate API sending key and webhook token are not yet configured. The staging operator key was inadvertently visible in the existing terminal state during connection; rotate it before relying on it or using staging with a real phone. Do not place it in any artifact or chat.

## Google

- Created `Velisse Auth Production` (`velisse-auth-production`) under the owner's account, without configuring billing. Existing `velisse-auth-test` unchanged. Prepared external audience, name Velisse and existing support contact, awaiting authorization to accept Google's API Services User Data Policy. No production OAuth client or API config until completion.
- The app uses Google Identity Services ID tokens: backend verifies audience, issuer, expiry and verified email. Configure approved production client ID only, never store the Google client secret in Angular. Add beta origin `https://d3qkhrbm36g9qm.cloudfront.net` and final `https://velisse.kyndrasoft.com`. Keep beta access restricted and test actual sign-in/account linking, plus reject cross-environment tokens before opening production.

## Operations

CloudWatch `describe-alarms` returned 15 OK Velisse alarms: both API readiness metrics, memory, disk, both backup ages and feedback workers, SES bounce/complaint rates, both queues and DLQs, and staging CloudFront 5xx. No provider activation, bulk sends, public distribution changes or data deletion were performed in this step.
