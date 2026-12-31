# shellcheck shell=bash
# Sourced by the other scripts. Reads the stage argument and the region.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

stage="${1:-}"
case "$stage" in
  staging | production) ;;
  *) echo "Usage: $0 staging|production" >&2; exit 2 ;;
esac
: "${AWS_REGION:?Set AWS_REGION to the region of the shared user pool}"
export AWS_REGION AWS_DEFAULT_REGION="$AWS_REGION" AWS_PAGER=''
stack="spark-$stage"

# The Spotify prototype is private, so production never gets it, neither in the build nor in the security policy.
# See docs/spotify.md.
spotify=''
[[ "$stage" == production ]] || spotify="${SPOTIFY_CLIENT_ID:-}"

fail() { echo "$*" >&2; exit 1; }

load_outputs() {
  outputs=$(aws cloudformation describe-stacks --stack-name "$stack" --query 'Stacks[0].Outputs' --output json)
}
output() { jq -er --arg key "$1" '.[] | select(.OutputKey == $key).OutputValue' <<<"$outputs" || fail "$stack has no output $1"; }
