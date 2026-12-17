# Android distribution

## Website install

Users can choose the signed APK (Android 8 or newer) or the browser-managed home-screen app.
A website cannot silently install an APK. Android controls the package installer, unknown-source
approval and Play Protect. Never disable those protections. The web installation prompt is
optional and browser-controlled, opens in standalone display mode, and does not require an APK.
If the button cannot open an install prompt, use the browser menu.

## Safe release signing

The 1.1–1.3 preview APKs used disposable build certificates. Android requires matching
signatures for updates. Do not uninstall an older copy until all local history, attachments,
contacts and identity keys are in a verified recoverable encrypted backup. A stable signer
cannot retroactively make an earlier disposable signer compatible.

Before replacing the public APK, create **one** production Android keystore on an owner's
trusted computer and securely back it up. Retain this keystore and its unique password
independently of GitHub. Do not add any key or password to source, logs, or public artifacts.

Configure GitHub Actions repository secrets:
- PAKSAP_ANDROID_KEYSTORE_BASE64: the base64 form of the backed-up keystore;
- PAKSAP_ANDROID_KEYSTORE_PASSWORD: the keystore and key password;
- PAKSAP_ANDROID_KEY_ALIAS: key alias.

Configure repository variable PAKSAP_ANDROID_SIGNER_SHA256 to the certificate SHA-256 from
`keytool -list -v -keystore <keystore> -alias <alias>` (remove colons). The CI verifies the
actual APK certificate against that value; incomplete or inconsistent signing must fail.
Pull-request builds use a disposable preview key and are never published. Main builds without
permanent signing generate test artifacts but never replace the public download.

Android App Bundle (.aab) is built for a future Google Play distribution. It must be signed
with an appropriate stable upload key when submitting to the Play Console. Distributing
through Google Play requires developer registration, verification, required testing and review.
The CI artifact is not an installed app, not a store release, and is not Google-certified.

## Install failure on a particular phone

Identify the exact phone/Android version, whether any prior PAKSAP is installed, and the
installer error. If a security scan blocks installation, resolve through developer verification
or the Play Protect developer appeal process; do not instruct users to disable security.
If an existing preview has a different signature, recover and verify a backup first. Test
clean installs and same-certificate upgrades on real devices before public rollout.

## Free permanent release and migration

PAKSAP 1.5 assigns permanent signed builds the Android package `com.paksap.messenger`.
Temporary test builds use `com.paksap.messenger.preview` and never replace a public APK.
The older package `com.paksap.app` can remain installed while users migrate. This avoids an
Android conflicting-signature update error, but these packages cannot share private Android
storage. Export and verify the encrypted backup in the old app, then restore it into the
new one. Do not delete the old copy before verifying recovery.

On the owner's trusted computer, install the official GitHub CLI and a Java JDK if needed.
Use Git Bash on Windows (or Bash on Linux/macOS), sign in with `gh auth login`, and from the
latest checked-out main branch run:

    bash scripts/setup-android-release.sh

This uses the local keystore and a unique password entered privately in the terminal. The
script refuses to replace an already pinned certificate. After confirming a recoverable
independent backup, it configures the repository's encrypted Actions secrets and starts
the main release workflow. The owner must retain the encrypted keystore and password;
do not upload them to chat, put them in a Git repository or publish them. On Windows use a
private local user profile, not a shared or synced folder. The script does not disable
Play Protect, change device settings, or cost money. Manual dispatch can publish only
after the same certificate verification and build checks as an ordinary main push.

For an APK blocked by Play Protect, the owner can investigate Google's developer appeal
process. Depending on future Android developer verification rollout, widespread distribution
may require verification; the website installable web app remains an option without an APK.
