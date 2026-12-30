#!/usr/bin/env bash
# Deploys the CloudFormation stack for one stage. Build @spark/api first.
# Optional: HOSTED_ZONE_ID (required for production), DOMAIN_NAME, APP_CLIENT_ID, SAM_FLAGS.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

zone="${HOSTED_ZONE_ID:-}"
zone="${zone##*/}" # Route 53 also writes it as /hostedzone/Z…
domain="${DOMAIN_NAME:-}"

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
[[ -f api/dist/http/index.mjs ]] || fail "Run npm run build -w @spark/api first"

# Empty values are deliberate: omitting one would keep the previous deploy's value. SAM reads them only when
# the quotes are part of the argument.
# shellcheck disable=SC2086 # SAM_FLAGS holds separate flags.
sam deploy --stack-name "$stack" --s3-prefix "$stack" --region "$AWS_REGION" ${SAM_FLAGS:-} \
  --parameter-overrides "Stage=\"$stage\"" "HostedZoneId=\"$zone\"" "DomainName=\"$domain\"" \
  "AppClientId=\"${APP_CLIENT_ID:-}\""
