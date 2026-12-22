#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
revision=${1:?Use the backend commit short hash}
archive=${2:?Use the local verified archive}
sha=${3:?Use the expected SHA-256}
[[ "$revision" =~ ^[a-f0-9]{7,40}$ ]]
[[ "$sha" =~ ^[a-fA-F0-9]{64}$ ]]
printf '%s  %s\n' "${sha,,}" "$archive" | sha256sum -c -
root=/opt/velisse
release="$root/releases/backend-$revision"
image="velisse-api:$revision"
# Verify the destination and currently active staging API before any build.
[[ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' velisse-staging-api-1)" = velisse-staging ]]
[[ "$(docker inspect -f '{{(index (index .HostConfig.PortBindings "4000/tcp") 0).HostPort}}' velisse-staging-api-1)" = 4001 ]]
test -f "$root/secrets/staging.env"
test ! -e "$release"
mkdir "$release"
tar -xzf "$archive" -C "$release"
docker build --tag "$image" "$release"
docker run --rm --network none -v "$root/secrets/staging.env:/qa/staging.env:ro" \
  --entrypoint node "$image" -e 'const d=require("dotenv").parse(require("fs").readFileSync("/qa/staging.env")),u=new URL(d.MONGODB_URI);if(u.hostname!=="velisse-staging.hhjajk0.mongodb.net"||u.pathname!=="/velisse_staging"||d.STRIPE_MODE!=="test"||d.WHATSAPP_PROVIDER!=="disabled"||d.SMTP_HOST!=="velisse-staging-mailpit"||d.SMTP_SERVICE)process.exit(2);console.log("STAGING_ENV_OK")'
echo "STAGING_IMAGE_READY $image"
echo "No running container or configuration was changed."
