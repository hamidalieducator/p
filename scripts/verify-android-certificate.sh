#!/usr/bin/env bash
# Extract the single verified certificate from both old and newer apksigner
# output. Multiple distinct certs and ambiguous output fail closed.
set -euo pipefail
: "${1:?apksigner output file required}"
grep -Eq '^Number of signers: 1[[:space:]]*$' "$1"
cert="$(sed -nE 's/^.*Signer[^:]*:?[[:space:]]+certificate SHA-256 digest: *([0-9a-fA-F]{64})[[:space:]]*$/\1/p' "$1" | tr '[:upper:]' '[:lower:]' | sort -u)"
[[ "$cert" =~ ^[a-f0-9]{64}$ ]] || { echo 'Could not identify a unique verified APK signing certificate.' >&2; exit 1; }
printf '%s\n' "$cert"
