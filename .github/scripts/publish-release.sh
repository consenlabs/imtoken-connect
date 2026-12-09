#!/usr/bin/env bash
set -euo pipefail

registry=https://registry.npmjs.org
package_url="$registry/@consenlabs%2fimtoken-connect"
tarball="$RUNNER_TEMP/sdk-release/consenlabs-imtoken-connect-$VERSION.tgz"
integrity="sha512-$(openssl dgst -sha512 -binary "$tarball" | openssl base64 -A)"
if [[ "$integrity" != "$EXPECTED_INTEGRITY" ]]; then
  echo "::error::Downloaded tarball differs from the tested build."
  exit 1
fi

# Read latest and the immutable version from the same registry response.
read_registry() {
  local metadata
  metadata=$(curl --fail --silent --show-error --retry 3 -H 'Cache-Control: no-cache' "$package_url") || return 1
  latest=$(jq -er '.["dist-tags"].latest' <<< "$metadata") || return 1
  published=$(jq -r --arg v "$VERSION" '.versions[$v].dist.integrity // empty' <<< "$metadata") || return 1
}

read_registry
# The candidate is a stable version. A prerelease of the same core sorts below it.
latest_core=${latest%%[-+]*}
newest_core=$(printf '%s\n' "$VERSION" "$latest_core" | sort -V | tail -1)
if [[ -n "$published" ]]; then
  if [[ "$published" != "$integrity" ]]; then
    echo "::error::The registry already has a different tarball for $VERSION."
    exit 1
  fi
  if [[ "$latest" == "$VERSION" || "$newest_core" != "$VERSION" ]]; then
    echo "Already published and verified $VERSION. Current latest is $latest."
    exit 0
  fi
  echo "::error::Version $VERSION exists but latest still points to $latest. Check npm dist-tags."
  exit 1
fi

if [[ "$newest_core" != "$VERSION" ]]; then
  echo "::error::Publishing $VERSION would move latest backwards from $latest."
  exit 1
fi

npm publish "$tarball" --registry="$registry" --access public --tag latest --ignore-scripts

for delay in 0 2 4 8 16; do
  sleep "$delay"
  if read_registry && [[ "$latest" == "$VERSION" && "$published" == "$integrity" ]]; then
    echo "Verified npm latest=$VERSION and tarball integrity=$integrity"
    exit 0
  fi
done
echo "::error::npm accepted the publish, but latest and tarball integrity could not both be verified."
exit 1
