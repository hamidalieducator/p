#!/usr/bin/env bash
# CI only. The preview key is deliberately unusable for public release updates.
set -euo pipefail
umask 077
: "${RUNNER_TEMP:?}"
: "${GITHUB_ENV:?}"
: "${GITHUB_OUTPUT:?}"
keyfile="$RUNNER_TEMP/paksap-release.jks"
key_b64="${ANDROID_KEYSTORE_B64:-}"
password="${ANDROID_KEYSTORE_PASSWORD:-}"
alias="${ANDROID_KEY_ALIAS:-}"
fingerprint="${ANDROID_SIGNER_SHA256:-}"
if [[ -n "$key_b64" || -n "$password" || -n "$alias" || -n "$fingerprint" ]]; then
  if [[ -z "$key_b64" || -z "$password" || -z "$alias" || -z "$fingerprint" ]]; then
    echo 'Incomplete persistent signing configuration. Refusing to publish or substitute a key.' >&2
    exit 1
  fi
  fingerprint="$(printf '%s' "$fingerprint" | tr -d ':' | tr '[:upper:]' '[:lower:]')"
  [[ "$fingerprint" =~ ^[a-f0-9]{64}$ ]] || { echo 'Invalid expected certificate SHA-256.' >&2; exit 1; }
  printf '%s' "$key_b64" | base64 -d > "$keyfile"
  echo 'Configured persistent signing material will be verified against the pinned certificate.'
else
  password="$(openssl rand -hex 24)"
  alias=paksap-preview
  echo "::add-mask::$password"
  keytool -genkeypair -keystore "$keyfile" -storepass "$password" -keypass "$password" -alias "$alias" -keyalg RSA -keysize 3072 -validity 3650 -dname "CN=PAKSAP Preview"
  echo 'No persistent signing material configured. Preview certificate; permanent public APK will not be replaced.'
fi
chmod 600 "$keyfile"
printf 'PAKSAP_ANDROID_KEYSTORE=%s\nPAKSAP_ANDROID_KEYSTORE_PASSWORD=%s\nPAKSAP_ANDROID_KEY_ALIAS=%s\nPAKSAP_ANDROID_EXPECTED_CERT=%s\n' "$keyfile" "$password" "$alias" "$fingerprint" >> "$GITHUB_ENV"
