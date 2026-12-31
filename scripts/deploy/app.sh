#!/usr/bin/env bash
# Builds the app against a deployed stack and publishes it.
# Optional: SPOTIFY_CLIENT_ID, the same as for stack.sh.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_outputs
bucket="s3://$(output AppBucketName)"
distribution=$(output DistributionId)
client=$(output AppClientId)

# A relative API URL works on the custom domain and on cloudfront.net alike.
VITE_API_URL=/api VITE_AUTH_REGION="$AWS_REGION" VITE_AUTH_CLIENT_ID="$client" VITE_AUTH_MODE='' VITE_SPOTIFY_CLIENT_ID="$spotify" npm run build -w @spark/app

dist=app/dist
[[ -f $dist/index.html ]] || fail "The build wrote no index.html"
# Entry points keep their names between builds, so browsers must recheck them.
entries=(index.html sw.js registerSW.js manifest.json manifest.webmanifest)
exclude=() include=()
for name in "${entries[@]}"; do
  exclude+=(--exclude "$name")
  include+=(--include "$name")
done

# Content-hashed files first, then what refers to them, and removals last. A visitor never gets an index.html
# whose scripts are missing.
aws s3 sync $dist/assets "$bucket/assets" --only-show-errors --cache-control 'public, max-age=31536000, immutable'
aws s3 sync $dist "$bucket" --only-show-errors --exclude 'assets/*' --exclude 'sprites/*' "${exclude[@]}" --cache-control 'public, max-age=3600'
# Sprites keep their names too. Copied, not synced, so that unchanged ones also get the header.
aws s3 cp $dist/sprites "$bucket/sprites" --recursive --only-show-errors --cache-control no-cache
aws s3 cp $dist "$bucket" --recursive --only-show-errors --exclude '*' "${include[@]}" --cache-control no-cache
# Sizes already match, so this only deletes.
aws s3 sync $dist "$bucket" --only-show-errors --size-only --delete

id=$(aws cloudfront create-invalidation --distribution-id "$distribution" --paths '/*' --query Invalidation.Id --output text)
aws cloudfront wait invalidation-completed --distribution-id "$distribution" --id "$id"
