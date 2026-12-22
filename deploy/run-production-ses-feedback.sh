#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
root=/opt/velisse
release=${VELISSE_PRODUCTION_RELEASE:?Set immutable production release path}
image=${VELISSE_PRODUCTION_IMAGE:?Set immutable production API image}
[[ "$release" =~ ^/opt/velisse/releases/backend-[0-9a-f]{7,40}$ ]]
[[ "$image" =~ ^velisse-api:[0-9a-f]{7,40}$ ]]
test "${release##*-}" = "${image##*:}"
test -f "$release/scripts/processSesFeedback.cjs"
test -r "${CREDENTIALS_DIRECTORY:?}/sqs"
test -r "$CREDENTIALS_DIRECTORY/velisse-mongodb-prod"
scratch=$(mktemp /dev/shm/velisse-prod-feedback.XXXXXXXX)
trap 'rm -f -- "$scratch"' EXIT
# No staging env, application JWT, provider credentials or production SMTP.
docker run --rm -i --network none --entrypoint node "$image" -e 'const fs=require("fs"),a=require("node:assert/strict"),u=new URL(fs.readFileSync(0,"utf8").trim());a.equal(u.protocol,"mongodb+srv:");a.equal(u.hostname,"velisse-prod.4e5khpw.mongodb.net");a.equal(u.pathname,"/velisse_prod");a.equal(u.username,"velisse_prod_app");process.stdout.write("MONGODB_URI="+u.href+"\nJWT_SECRET="+require("crypto").randomBytes(32).toString("hex")+"\n")' < "$CREDENTIALS_DIRECTORY/velisse-mongodb-prod" > "$scratch"
cat "$CREDENTIALS_DIRECTORY/sqs" >> "$scratch"
docker run --rm --memory 200m --cpus 0.4 --env-file "$scratch" \
  -e NODE_ENV=production -e AWS_REGION=us-east-1 -e SES_FEEDBACK_DATABASE=velisse_prod \
  -e SES_FEEDBACK_QUEUE_URL=https://sqs.us-east-1.amazonaws.com/206004621859/velisse-ses-feedback-prod \
  -e SES_FEEDBACK_TOPIC_ARN=arn:aws:sns:us-east-1:206004621859:velisse-ses-feedback-prod \
  -e SES_FEEDBACK_SENDER=invitaciones@mail.velisse.kyndrasoft.com \
  -v "$release/scripts/processSesFeedback.cjs:/app/scripts/processSesFeedback.cjs:ro" \
  --entrypoint node "$image" /app/scripts/processSesFeedback.cjs
