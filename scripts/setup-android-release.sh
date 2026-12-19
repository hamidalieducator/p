#!/usr/bin/env bash
# Run once from the owner's trusted computer, not CI. No key is committed.
set -euo pipefail
umask 077
repo=hamidalieducator/p
alias_name=paksap-release
keydir="${HOME}/.paksap-signing"
keyfile="$keydir/production.p12"
[[ -t 0 ]] || { echo 'Use an interactive terminal on your own trusted computer.' >&2; exit 1; }
command -v gh >/dev/null || { echo 'Install the official GitHub CLI (gh) first: https://cli.github.com/' >&2; exit 1; }
command -v keytool >/dev/null || { echo 'Java JDK keytool must be on your PATH.' >&2; exit 1; }
gh auth status --hostname github.com >/dev/null 2>&1 || {
  echo 'Sign in to your GitHub account with gh auth login, then rerun this script.' >&2; exit 1;
}
[[ "$(gh repo view "$repo" --json viewerPermission --jq .viewerPermission)" == ADMIN ]] || {
  echo 'The signed-in account must be a repository administrator.' >&2; exit 1;
}
# Never create a replacement key when the repository already has one.
pin="$(gh variable list --repo "$repo" --json name,value --jq ' .[] | select(.name == "PAKSAP_ANDROID_SIGNER_SHA256") | .value')"
secret_names="$(gh secret list --repo "$repo" --json name --jq '.[].name')"
if [[ -n "$pin" && ! -f "$keyfile" ]]; then
  echo 'A repository certificate is already pinned. Restore the original local keystore; do not rotate it.' >&2; exit 1
fi
if [[ -z "$pin" ]] && grep -Eq '^PAKSAP_ANDROID_(KEYSTORE_BASE64|KEYSTORE_PASSWORD|KEY_ALIAS)$' <<<"$secret_names"; then
  echo 'Existing signing secrets have no pin. Recover and verify the original signing key before modifying anything.' >&2; exit 1
fi
mkdir -p "$keydir"
chmod 700 "$keydir"
trap 'unset STORE_PASSWORD' EXIT
if [[ ! -f "$keyfile" ]]; then
  echo 'Choose a strong unique release password (at least 20 characters). Save it in your password manager.'
  read -rsp 'Release password: ' STORE_PASSWORD; echo
  read -rsp 'Confirm release password: ' confirmation; echo
  [[ "$STORE_PASSWORD" == "$confirmation" && "${#STORE_PASSWORD}" -ge 20 ]] || { echo 'Password mismatch or too short.' >&2; exit 1; }
  unset confirmation
  export STORE_PASSWORD
  keytool -genkeypair -storetype PKCS12 -keystore "$keyfile" -storepass:env STORE_PASSWORD \
    -keypass:env STORE_PASSWORD -alias "$alias_name" -keyalg RSA -keysize 3072 -validity 10950 -dname 'CN=PAKSAP'
  chmod 600 "$keyfile"
else
  read -rsp 'Existing release password: ' STORE_PASSWORD; echo
  export STORE_PASSWORD
fi
sha="$(keytool -J-Duser.language=en -J-Duser.country=US -list -v -keystore "$keyfile" -storepass:env STORE_PASSWORD -alias "$alias_name" | sed -nE 's/^[[:space:]]*SHA256:[[:space:]]*([0-9A-Fa-f:]+)[[:space:]]*$/\1/p' | tr -d ':' | tr '[:upper:]' '[:lower:]')"
[[ "$sha" =~ ^[a-f0-9]{64}$ ]] || { echo 'Unable to verify signing certificate.' >&2; exit 1; }
if [[ -n "$pin" && "$sha" != "$(printf '%s' "$pin" | tr -d ':' | tr '[:upper:]' '[:lower:]')" ]]; then
  echo 'Local signing key does not match the repository pin. Refusing to change secrets.' >&2; exit 1
fi
echo "Keep a secure independent backup of $keyfile and retain its password separately."
read -rp 'Type BACKED UP after securely backing up the keystore and password: ' backed_up
[[ "$backed_up" == 'BACKED UP' ]] || { echo 'No repository changes made.'; exit 1; }
# Pin first. An interrupted setup can resume only with the same local certificate.
gh variable set PAKSAP_ANDROID_SIGNER_SHA256 --repo "$repo" --body "$sha"
base64 < "$keyfile" | tr -d '\r\n' | gh secret set PAKSAP_ANDROID_KEYSTORE_BASE64 --repo "$repo"
printf '%s' "$STORE_PASSWORD" | gh secret set PAKSAP_ANDROID_KEYSTORE_PASSWORD --repo "$repo"
printf '%s' "$alias_name" | gh secret set PAKSAP_ANDROID_KEY_ALIAS --repo "$repo"
unset STORE_PASSWORD
gh workflow run ci.yml --repo "$repo" --ref free
echo 'Release workflow requested. Check Actions before distributing the APK.'
echo 'APK will be replaced only if all required checks and the exact pinned signer pass.'
