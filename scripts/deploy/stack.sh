#!/usr/bin/env bash
# Deploys the CloudFormation stack for one stage. Build @spark/api and @spark/mcp first.
# Optional: HOSTED_ZONE_ID (required for production), DOMAIN_NAME, APP_CLIENT_ID, MCP_CALLBACK_URLS, SAM_FLAGS.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

zone="${HOSTED_ZONE_ID:-}"
zone="${zone##*/}" # Route 53 also writes it as /hostedzone/Z…
domain="${DOMAIN_NAME:-}"
# Comma-separated. Empty turns MCP off.
callbacks="${MCP_CALLBACK_URLS:-}"
callbacks="${callbacks//[[:space:]]/}"

if [[ -z "$zone" ]]; then
  # Deploying without the zone would take the domain away from a stack that already has one.
  [[ "$stage" != production ]] || fail "HOSTED_ZONE_ID is not set. Production needs it"
  [[ -z "$domain" ]] || fail "DOMAIN_NAME needs HOSTED_ZONE_ID"
else
  [[ "$AWS_REGION" == us-east-1 ]] || fail "A custom domain needs the stack in us-east-1, where CloudFront reads certificates"
  if [[ -z "$domain" ]]; then
    apex=$(aws route53 get-hosted-zone --id "$zone" --query HostedZone.Name --output text)
    prefix=spark
    [[ "$stage" == production ]] || prefix=spark-staging
    domain="$prefix.${apex%.}"
  fi
fi
# SAM packages both functions, also when MCP is off.
[[ -f api/dist/http/index.mjs && -f mcp/dist/mcp/index.mjs ]] || fail "Run npm run build -w @spark/api -w @spark/mcp first"

# A stack whose first create failed holds nothing and blocks every later deploy until it is deleted.
status=$(aws cloudformation describe-stacks --stack-name "$stack" --query 'Stacks[0].StackStatus' --output text 2>/dev/null || true)
if [[ "$status" == ROLLBACK_COMPLETE ]]; then
  echo "Deleting $stack, left in ROLLBACK_COMPLETE by a failed first deploy"
  aws cloudformation delete-stack --stack-name "$stack"
  aws cloudformation wait stack-delete-complete --stack-name "$stack"
fi

# Empty values are deliberate: omitting one would keep the previous deploy's value. SAM reads them only when
# the quotes are part of the argument.
# shellcheck disable=SC2086 # SAM_FLAGS holds separate flags.
sam deploy --stack-name "$stack" --s3-prefix "$stack" --region "$AWS_REGION" ${SAM_FLAGS:-} \
  --parameter-overrides "Stage=\"$stage\"" "HostedZoneId=\"$zone\"" "DomainName=\"$domain\"" \
  "AppClientId=\"${APP_CLIENT_ID:-}\"" "McpCallbackUrls=\"$callbacks\""
