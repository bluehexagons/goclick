#!/usr/bin/env bash
# Build and exercise the shipped image with disposable data. Supports Docker or Podman.
set -euo pipefail
cd "$(dirname "$0")/.."
engine="${CONTAINER_ENGINE:-docker}"
smoke_dir="$(mktemp -d)"
image="localhost/goclick-smoke:$(basename "$smoke_dir" | tr '[:upper:]' '[:lower:]')"
container="goclick-smoke-$(basename "$smoke_dir")"
cleanup() {
  "$engine" rm --force "$container" >/dev/null 2>&1 || true
  "$engine" image rm "$image" >/dev/null 2>&1 || true
  rm -rf "$smoke_dir"
}
trap cleanup EXIT
"$engine" build --force-rm -t "$image" .
test "$("$engine" image inspect --format '{{.Config.User}}' "$image")" = nonroot:nonroot
"$engine" run --detach --name "$container" --read-only \
  --tmpfs /tmp --tmpfs /data:rw,mode=1777 \
  -p 127.0.0.1::8080 "$image" > /dev/null
ready=false
base_url=""
for _ in {1..30}; do
  if test "$("$engine" inspect --format '{{.State.Running}}' "$container")" != true; then
    break
  fi
  if address="$("$engine" port "$container" 8080/tcp 2>/dev/null)" && test -n "$address"; then
    address="${address%%$'\n'*}"
    base_url="http://$address"
    if body="$(curl --max-time 2 --fail --silent "$base_url/up")" && [[ "$body" == *'"status":"ok"'* ]]; then
      ready=true
      break
    fi
  fi
  sleep 1
done
if test "$ready" != true; then
  "$engine" logs "$container" >&2
  exit 1
fi
for asset in / /app.js /app.css /admin.js /admin.css /favicon.svg /icons.svg /achievement-icons.svg /language-flags.svg /button-material.svg /button-glow.svg /button-thought.svg /background-grain.svg; do
  curl --max-time 5 --fail --silent --show-error "$base_url$asset" --output "$smoke_dir/asset"
  if ! test -s "$smoke_dir/asset"; then
    printf 'Empty response for %s\n' "$asset" >&2
    exit 1
  fi
done
for endpoint in /api/game /api/admin/storage /admin /admin.html; do
  status="$(curl --max-time 5 --silent --show-error --output "$smoke_dir/response" --write-out '%{http_code}' "$base_url$endpoint")"
  if test "$status" != 401; then
    printf 'Expected 401 for %s, got %s\n' "$endpoint" "$status" >&2
    exit 1
  fi
done
"$engine" stop "$container" > /dev/null
exit_code="$("$engine" inspect --format '{{.State.ExitCode}}' "$container")"
if test "$exit_code" != 0; then
  printf 'Expected exit code 0 on shutdown, got %s\n' "$exit_code" >&2
  "$engine" logs "$container" >&2
  exit 1
fi
printf 'Container smoke passed: nonroot, read-only root, assets, authorization, graceful shutdown.\n'
