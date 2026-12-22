#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
root=/opt/velisse
release=${VELISSE_STAGING_RELEASE:?Set immutable staging release path}
image=${VELISSE_STAGING_IMAGE:?Set immutable staging API image}
case "$release" in /opt/velisse/releases/backend-[0-9a-f]*) ;; *) exit 2;; esac
case "$image" in velisse-api:[0-9a-f]*) ;; *) exit 2;; esac
test -f "$release/scripts/processSesFeedback.cjs"
test -r "$root/secrets/staging.env"
test -r "${CREDENTIALS_DIRECTORY:?}/sqs"
scratch=$(mktemp /dev/shm/velisse-staging-feedback.XXXXXXXX)
trap 'rm -f -- "$scratch"' EXIT
# Read only the staging URI; do not expose the API JWT, S3 or Stripe credentials.
docker run --rm --network none -v "$root/secrets/staging.env:/qa/staging.env:ro" \
  --entrypoint node "$image" -e 'const d=require("dotenv").parse(require("fs").readFileSync("/qa/staging.env")),u=new URL(d.MONGODB_URI); if(u.hostname!=="velisse-staging.hhjajk0.mongodb.net"||u.pathname!=="/velisse_staging"||d.STRIPE_MODE!=="test"||d.SMTP_HOST!=="velisse-staging-mailpit")process.exit(2);process.stdout.write("MONGODB_URI="+d.MONGODB_URI+"\nJWT_SECRET="+require("crypto").randomBytes(32).toString("hex")+"\n")' > "$scratch"
cat "${CREDENTIALS_DIRECTORY}/sqs" >> "$scratch"
docker run --rm --memory 200m --cpus 0.4 --env-file "$scratch" \
  -e NODE_ENV=production -e AWS_REGION=us-east-1 -e SES_FEEDBACK_DATABASE=velisse_staging \
  -e SES_FEEDBACK_QUEUE_URL=https://sqs.us-east-1.amazonaws.com/206004621859/velisse-ses-feedback-staging \
  -e SES_FEEDBACK_TOPIC_ARN=arn:aws:sns:us-east-1:206004621859:velisse-ses-feedback-staging \
  -e SES_FEEDBACK_SENDER=invitaciones@mail.velisse.kyndrasoft.com \
  -v "$release/scripts/processSesFeedback.cjs:/app/scripts/processSesFeedback.cjs:ro" \
  --entrypoint node "$image" /app/scripts/processSesFeedback.cjs
