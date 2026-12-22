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
docker run --rm --network none --env-file "$scratch" --entrypoint node velisse-api:24d1b3a -e 'const a=require("node:assert/strict"),u=new URL(process.env.MONGODB_URI);a.equal(u.hostname,"velisse-prod.4e5khpw.mongodb.net");a.equal(u.pathname,"/velisse_prod");a.equal(u.username,"velisse_prod_app");a.equal(process.env.EMAIL_CONSENT_REQUIRED,"true");a.equal(process.env.WHATSAPP_PROVIDER,"disabled");a.equal(process.env.AWS_S3_BUCKET,"kyndrasoft-velisse-prod-media");a(!process.env.STRIPE_SECRET_KEY&&!process.env.SMTP_HOST&&!process.env.SMTP_SERVICE&&!process.env.RESEND_API_KEY);a(process.env.JWT_SECRET.length>=32)'
mv "$scratch" "$runtime/api.env"
docker compose -p velisse-production-beta --env-file /opt/velisse/production-beta-compose.env -f /opt/velisse/releases/backend-24d1b3a/deploy/compose.velisse.yml up -d --no-deps --wait --wait-timeout 120 api
