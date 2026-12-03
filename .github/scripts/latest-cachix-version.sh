#!/usr/bin/env bash
# Prints the version of the latest Cachix release.
set -euo pipefail

# The backend has no version endpoint.
# /install serves the installer for the latest version, and the derivation names contain that version.
latest=$(curl -fsS https://cachix.org/api/v1/install \
  | tar -xOf - ./default.nix \
  | sed -nE 's/.*name = "cachix-([0-9]+\.[0-9]+\.[0-9]+)".*/\1/p' \
  | sort -u)
if [ "$(wc -w <<< "$latest")" -ne 1 ]; then
  echo "::error::Expected one version in the installer, found: '$latest'" >&2
  exit 1
fi
echo "$latest"
