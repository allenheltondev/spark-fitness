#!/usr/bin/env bash
# Checks that a deployed stage answers. Sends no credentials.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_outputs
app=$(output AppUrl)
api=$(output ApiUrl)

# A new domain can take a few minutes to resolve.
get() { curl -sS --max-time 15 --retry "${SMOKE_RETRIES:-20}" --retry-delay 10 --retry-all-errors "$@"; }

for path in / /calendar; do
  body=$(get -f "$app$path")
  [[ "$body" == *'<div id="root">'* ]] || fail "$app$path is not the app"
done
health=$(get -f "$api/health")
[[ "$health" != *'<html'* ]] || fail "$api/health answered with the app"
# Also shows that API errors reach the browser unchanged.
status=$(get -o /dev/null -w '%{http_code}' "$api/me")
[[ "$status" == 401 ]] || fail "$api/me without a token answered $status, not 401"
echo "$app and $api answer"

mcp=$(jq -r '.[] | select(.OutputKey == "McpUrl").OutputValue' <<<"$outputs")
if [[ -n "$mcp" ]]; then
  metadata="$app/.well-known/oauth-protected-resource/mcp"
  resource=$(get -f "$metadata" | jq -r .resource)
  [[ "$resource" == "$mcp" ]] || fail "$metadata names $resource, not $mcp"
  headers=$(get -o /dev/null -D - -X POST "$mcp" -H 'content-type: application/json' -d '{}')
  [[ "$headers" == HTTP/*' 401'* ]] || fail "$mcp without a token did not answer 401"
  # MCP clients can also find the metadata by its path, so a renamed header is not fatal.
  grep -qi '^www-authenticate: Bearer .*resource_metadata=' <<<"$headers" || echo "Warning: $mcp lost its WWW-Authenticate header on the way" >&2
  echo "$mcp answers"
fi

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then echo "url=$app" >>"$GITHUB_OUTPUT"; fi
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  # shellcheck disable=SC2016 # Markdown code quotes, not a command.
  printf '### Spark %s\n\n- App: %s\n- API: %s\n- Commit: `%s`\n' "$stage" "$app" "$api" "$(git rev-parse HEAD)" >>"$GITHUB_STEP_SUMMARY"
fi
