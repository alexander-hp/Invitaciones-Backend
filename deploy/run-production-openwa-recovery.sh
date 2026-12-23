#!/usr/bin/env bash
# Called by a timer. Attempt at most one session start per container generation.
set -Eeuo pipefail
umask 077
root=/opt/velisse
container=velisse-production-beta-openwa-1
state=/var/lib/velisse-openwa-recovery
test "$(id -u)" = 0
test "$(docker inspect "$container" --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}')" = velisse-production-beta_openwa-data
test "$(docker inspect "$container" --format '{{.State.Status}}')" = running
curl -fsS --max-time 8 -o /dev/null http://127.0.0.1:2786/api/health
install -d -m 700 "$state"
exec 9>"$state/lock"
flock -n 9 || exit 0
generation=$(docker inspect "$container" --format '{{.Id}}:{{.State.StartedAt}}')
test -n "$generation"
previous=$(cat "$state/generation" 2>/dev/null || true)
args=()
if [[ -z "$previous" ]]; then
  # Initial enrollment is read-only; do not override an intentionally stopped session.
  printf '%s\n' "$generation" > "$state/generation.next"
  mv "$state/generation.next" "$state/generation"
elif [[ "$generation" != "$previous" ]]; then
  # Mark before starting: a timeout cannot trigger another start on the next tick.
  printf '%s\n' "$generation" > "$state/generation.next"
  mv "$state/generation.next" "$state/generation"
  args=(--start-new-generation)
fi
output=$(docker exec -i "$container" node - "${args[@]}" < "$root/recover-production-openwa.cjs")
printf '%s\n' "$output"
grep -qx 'SESSION_STATUS=ready' <<< "$output"
