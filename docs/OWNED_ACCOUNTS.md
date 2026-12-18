# First-party accounts: staging and acceptance

This is an opt-in account path, not an automatic migration. The existing
Google/Firebase path stays available by default for existing accounts.

## Staging

Use the project's supported Node runtime (Node 24) and run the normal install,
lint, test and build scripts. For isolated local development set
`PAKSAP_ACCOUNT_DB` to an **absolute** path outside the Git checkout, e.g.
`/tmp/paksap-staging/accounts.sqlite`, and `PAKSAP_OWNED_ONLY=1` to test without
legacy authentication. Run `npm run dev` or build and run `npm start`.
For deployed staging, use HTTPS and configure both `PAKSAP_ACCOUNT_DB` and
`PAKSAP_PAIRING_DB` on the persistent Railway volume using distinct filenames.
Keep the database and SQLite WAL files private. Follow the existing session-secret
and deployment configuration. Do not set these flags on a production service
without a backup, migration plan and verified clients.

The account service stores only usernames, display names, salted password
hashes, hashed session tokens, public identity keys, connection codes, limited
public profile details and rate-limit state. There is no server message or file spool. Direct WebRTC transfers are preferred;
while a data channel is unavailable, short encrypted text envelopes and receipt
metadata may be relayed through authenticated, online-only WebSockets. No relay
content is persisted. Private identity material, contacts, block
lists, settings, call history and queued delivery data use encrypted local
storage. An undelivered item stays on its sender's device; it can only arrive
after the sender and receiver become mutually reachable. Closing the app or
losing the device can delay delivery indefinitely. Some network configurations
need a TURN relay for WebRTC; this feature is not a promise of cost-free global
reachability or native background operation.

## Repeatable browser verification

Run `npm run test:browser` with a working Chromium or Google Chrome executable
(`CHROME_BIN` can point to a specific executable). The runner starts isolated
loopback-only staging, creates a first-party account, publishes signed public keys, verifies a signed per-socket challenge,
checks encrypted IndexedDB history and workspace through reload, exercises a real
WebRTC DataChannel in the browser fixture, verifies decryption and receipts, and
logs out. It does not replace two independent devices or a native UI test.

## Acceptance gates before release

- Confirm both owned-only and legacy-compatible modes, persistence through a
  server restart, login/logout/expiry, duplicate usernames and rate limiting.
- On two separate real browsers create accounts, exchange connection codes,
  verify fingerprints, add each other, send text and an attachment, and confirm
  encrypted local history, delivery receipts and duplicate suppression.
- Disconnect the recipient; queue text and files, reload the sender, reconnect
  both, and verify exact file contents, retry and delivery states. Test removal,
  re-adding, blocking, privacy and simultaneous tabs. Validate calling across
  distinct networks as well as on one network.
- Test Android/iOS lifecycle, QR pairing and Windows/browser clients; building
  or installing an app is not proof of successful cross-device communication.
- Audit device-session binding for linked devices and receipt authenticity.
  Primary owned WebSockets require the registered identity key to sign a
  per-socket challenge; captured registrations cannot authenticate new sockets. Provide secure opt-in encrypted backup/recovery and a migration
  path for existing Firebase accounts without changing their fingerprints.
- Verify signing, platform distribution and public release downloads separately.

There is no email/password recovery or automatic key recovery in this pilot.
An existing owned account cannot silently regenerate identity keys on another
device. QR-linked device behaviour requires separate validation. An offline browser restart currently requires connectivity to restore the login session.
Google-linked PAKSAP accounts use a verified Google-provider Firebase ID token
exchange, not Firestore profile reads. Existing legacy accounts are separate;
no identity or old contact migration occurs automatically. Android’s new
standalone WebView client supports first-party sign-in and QR linking; embedded
Google authentication is not enabled.
The old Firebase SDK remains in the bundle for compatibility; owned-only mode
disables legacy server authentication, not every legacy code dependency.

## Current username-only sessions and device-owned recovery

The current public app accepts PAKSAP usernames and passphrases only; the
older Google provider endpoint is intentionally disabled. There is no fixed
per-account session or total account-count quota. A new login on a different
browser/device does not evict older logins. One browser profile has one current
account cookie, and switching accounts preserves each account's separate
encrypted vault. Sessions are independently revocable and are renewed on
active devices, with a maximum 30-day lease. Passphrases are never saved by
PAKSAP in browser storage or included in a backup. The service stores salted
password hashes and token hashes; the browser retains the secure session cookie.
Temporary per-IP burst limits, failed-login throttling and a bounded KDF queue
still protect the service from abuse and overload.

An encrypted .paksap file carries the device's saved chats, available
attachments, local workspace, identity and wallpaper. Restore that file using
its original recovery passphrase, then sign into the original account using its
username/passphrase. Existing users may choose their account passphrase as
the backup passphrase, although a separate strong passphrase is recommended.
On a clean device the archive restores the saved snapshot; replacing a
different existing local snapshot requires signing into the account and
explicit confirmation. It never restores expired or after-seen messages, active
session tokens, or unrelated accounts. Older backups that omitted wallpaper
cannot recover wallpaper they never contained. The current backup format has
a 256 MiB limit (32 MiB native Android export); it fails rather than silently
discarding files to fit. Account recovery does not replace the central account
directory or password verification.

The persistent single-node SQLite deployment is not a five-billion-user
capacity guarantee. Local-first storage removes server message/attachment
storage growth, not the need for a durable account directory, hashed
credentials/session records, authenticated signaling capacity and relay
bandwidth. Before scaling to very large populations, use a sharded or
distributed transactional account directory, indexed/paginated sessions,
distributed abuse controls, stateless authentication nodes and regional
signaling/TURN capacity, with tested backups, disaster recovery and staged load
tests. Do not provision or claim that capacity based on removal of a quota.
