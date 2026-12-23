#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
root=/opt/velisse
runtime=/run/velisse-production-beta
install -d -m 700 "$runtime"
scratch=$(mktemp "$runtime/api.env.XXXXXX")
trap 'rm -f "$scratch"' EXIT
systemd-creds decrypt --name=beta-env "$root/secrets/production-beta.env.cred" - > "$scratch"
systemd-creds decrypt --name=prod-media "$root/secrets/prod-media.cred" - >> "$scratch"
if [[ -f "$root/secrets/enable-beta-smtp-pilot" ]]; then
  systemd-creds decrypt --name=prod-smtp "$root/secrets/prod-smtp.cred" - >> "$scratch"
  printf '\nSMTP_HOST=email-smtp.us-east-1.amazonaws.com\nSMTP_PORT=465\nSMTP_SECURE=true\nSMTP_REQUIRE_TLS=true\n' >> "$scratch"
fi
if [[ -f "$root/production-google-client-id" ]]; then
  google_client_id=$(<"$root/production-google-client-id")
  [[ "$google_client_id" =~ ^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$ ]]
  printf '\nGOOGLE_CLIENT_ID=%s\n' "$google_client_id" >> "$scratch"
fi
printf '\nPRIVATE_MEDIA_ENABLED=true\nCLIENT_URL=https://velisse.kyndrasoft.com\nFRONTEND_URL=https://velisse.kyndrasoft.com\nPUBLIC_BASE_URL=https://velisse.kyndrasoft.com\nEXTERNAL_ALLOWED_ORIGINS=https://d3qkhrbm36g9qm.cloudfront.net\nPRIVATE_MEDIA_API_BASE_URL=https://velisse.kyndrasoft.com/api\nMEDIA_LEGACY_BASE_URLS=https://d3qkhrbm36g9qm.cloudfront.net/media,https://d3qkhrbm36g9qm.cloudfront.net/api/assets/file,https://api-velisse.kyndrasoft.com/api/assets/file\nMEDIA_PUBLIC_BASE_URL=\n' >> "$scratch"
docker run --rm --network none --env-file "$scratch" --entrypoint node velisse-api:dbda022 -e 'const a=require("node:assert/strict"),e=process.env,u=new URL(e.MONGODB_URI);a.equal(u.hostname,"velisse-prod.4e5khpw.mongodb.net");a.equal(u.pathname,"/velisse_prod");a.equal(u.username,"velisse_prod_app");a.equal(e.EMAIL_CONSENT_REQUIRED,"true");a.equal(e.WHATSAPP_PROVIDER,"disabled");a.equal(e.AWS_S3_BUCKET,"kyndrasoft-velisse-prod-media");a.equal(e.PRIVATE_MEDIA_ENABLED,"true");a.equal(e.API_PUBLIC_BASE_URL,"https://api-velisse.kyndrasoft.com/api");a.equal(e.PRIVATE_MEDIA_API_BASE_URL,"https://velisse.kyndrasoft.com/api");for(const k of ["CLIENT_URL","FRONTEND_URL","PUBLIC_BASE_URL"])a.equal(e[k],"https://velisse.kyndrasoft.com");a.equal(e.EXTERNAL_ALLOWED_ORIGINS,"https://d3qkhrbm36g9qm.cloudfront.net");a(!e.STRIPE_SECRET_KEY&&!e.SMTP_SERVICE&&!e.RESEND_API_KEY);a(e.JWT_SECRET.length>=32);if(e.SMTP_HOST){a.equal(e.SMTP_HOST,"email-smtp.us-east-1.amazonaws.com");a.equal(e.SMTP_PORT,"465");a.equal(e.SMTP_SECURE,"true");a.equal(e.SMTP_REQUIRE_TLS,"true");a.equal(e.EMAIL_FROM,"Velisse <invitaciones@mail.velisse.kyndrasoft.com>");a.equal(e.EMAIL_REPLY_TO,"soporte@kyndrasoft.com");a(e.SMTP_USER&&e.SMTP_PASS)}'
if [[ ${1:-} == --check-only ]]; then echo PASS_PROD_PRIVATE_MEDIA_ENV; exit 0; fi
mv "$scratch" "$runtime/api.env"
docker compose -p velisse-production-beta --env-file /opt/velisse/production-beta-media-dbda022.env -f /opt/velisse/releases/backend-dbda022/deploy/compose.velisse.yml up -d --no-deps --wait --wait-timeout 120 api
