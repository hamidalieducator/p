# PAKSAP — counter-only accounts (release candidate)

Device-first encrypted messaging. The active account implementation does not use Google or Firebase authentication.

## Local development

Requires Node.js 24.12+ and npm 10+. From the extracted repository:

```sh
npm ci
npm run setup:local
npm run dev
```

Open http://localhost:3000. The setup command generates a local deployment signing secret **once** in the ignored `.env` file. Preserve it and the counter database together; never use the test secret for production. Use HTTPS when accessing the app from another device (WebCrypto and camera require a secure origin).

## Account model

- On registration, the device locally creates its encryption/signing keys and unlock credentials. A server endpoint accepts **only** a fresh proof of possession and public keys. It atomically increments the single durable counter and returns a device-held ID certificate. A lost registration response or failed device save can leave an unused number; numbers are never reused. The account number and contact code are the same number (shown as, e.g., `PK-000001`, `PK-000002`).
- Name, username, passphrase-protected credential record, identity keys, full profile, contacts, messages, files, user settings and promotion preferences are kept in encrypted device storage. Passphrases and usernames are never submitted to the server. Local usernames need only be unique on the device.
- During login the device checks the passphrase locally. During network connection it proves ownership of the certified ID with a fresh, one-use signed challenge. A number alone cannot authenticate. The issuer's deployment-wide secret is configuration, not a user record.
- **Only the latest issued number is persisted by the application backend**: one row in `id_counter`. No account database, directory, session database or persistent QR-pairing database is opened in production. SQLite transactions prevent simultaneous allocations of the same number.
- The server necessarily processes temporary routing data in memory: online IDs, public keys, sockets, public display names and opted-in public listings, short-lived sessions, rate limits and signaling. No private credentials, private encryption keys or permanent user directory. RAM state is lost on restart. External hosting access logs and network/relay providers are outside this application's storage guarantee.
- Contact discovery by sequential number accepts a plain numeric ID or the displayed code, for currently online users. Existing contacts keep their keys locally and can queue locally while the peer is offline. All devices must connect for live delivery. No offline server mailbox.
- Profile and promotion preferences are saved on-device; opt-in listings are discoverable only while the owner is connected. A server restart does not change the account number; primary devices reconnect with their certificate and keys.
- Keep an encrypted `.paksap` backup. It now includes the credential vault and full profile and status privacy preferences (not expired/ephemeral status or location data) as well as identity keys and supported workspace/history/attachments. On a different device, restore the file locally, then unlock with the original username and account passphrase. No central password reset or key recovery; if all copies of the key and backup are lost, the number is unrecoverable.
- QR linking uses temporary encrypted pairing state. A server restart requires linked devices to re-link. Remote revocations apply to live sessions, not permanent bans on a copied primary identity certificate. Background wake-up push is disabled because it requires persistent per-device subscriptions. For group-call authentication after a restart, the admin may need to reconnect to republish their public key. Shared retention metadata and deletion notices are volatile: device retention/tombstones remain local, but cross-device policies/notices cannot be guaranteed while peers are offline across server restarts.

## Deployment

Set the following server-only configuration on your persistent host:

- `NODE_ENV=production`
- `PAKSAP_ID_ISSUER_SECRET`: a stable randomly generated high-entropy secret
- `PAKSAP_COUNTER_DB`: absolute path on a durable writable volume (for example `/data/id-counter.sqlite`)
- Optional TURN credentials: `TURN_URLS` and `TURN_SHARED_SECRET` or username/credential; see `.env.example`.

Use one running server replica for real-time routing. Build with `npm run build`, start with `npm start`, and check `/api/health` for `counterOnly: true`, `ownedAccounts: true`, and the TURN capability. All live transport metadata is ephemeral. Never include the issuer secret, counter database, old account data, backup files or logs in Git.

**Do not replace an existing deployment without a migration plan.** The old server-backed accounts use different identities, and their backups do not automatically include the new certificate/credential vault. The new counter defaults to 0 only for a genuinely new installation. For migration preserve the existing highest issued number before issuing any new IDs, and preserve old encrypted backups. With the old service stopped, `npm run migrate:counter -- <old-account-db> <new-counter-db>` copies only the old allocator high-water mark into a fresh counter. This does not migrate the old users or their identities. Never restore a stale counter: doing so can issue duplicate numbers. The counter-only backend refuses to open an old account database path. This revision does not delete or migrate existing user records, and a deployment must not retain the old accounts/pairing database for serving traffic. Decide how to migrate or re-enroll current users before switching.

## Verification

```sh
npm run lint
npm run test:device-only
npm test
npm run build
```

The device-only tests check ID allocation, database contents, tampered/signed proofs, restart recovery, local credential encryption, live directory visibility and signaling. Legacy protocol fixtures are preserved for regression tests only; they do not enable the production legacy account path. Real-browser fixtures require Chromium: `npm run test:browser`, `npm run test:social`, `npm run test:offline`. Test on physical Android/iOS devices and sign native releases separately. Passing source tests is not a production security audit or a guarantee of glitch-free operation.

See `DEVICE_ONLY_RELEASE_NOTES.md` for exact verification status and operational limitations.


### Free branch: device-only Reels and transfer
- Persistent service data is bounded to the first/last sequential ID in the counter database. The stable issuer secret is deployment configuration, not a user record. Live routing, account sessions and explicitly advertised directory/Reel metadata are temporary RAM state. No hosted Reel files or backup files are stored.
- On a new device choose **Transfer account or restore backup**. Generate the receiving device code, then enter it on an already signed-in device's backup screen and send the encrypted archive. Restore with the recovery passphrase and unlock the original account. Neither credentials nor archive bytes are sent to the signaling service. This is a user-approved snapshot transfer, not continuously synchronized storage. Direct connections may fail across restrictive networks; use an encrypted backup file instead.
- Reels are separate from status. Multiple categorized Reel files are encrypted and retained on their creator's device (up to 100 clips, 60 seconds and 20 MiB each). The public/contacts index contains only live metadata; after three minutes online viewers can request the current and next video over direct WebRTC. The receiver holds temporary verified buffers only. If every device with the clip goes offline it is unavailable. Own clips are included in encrypted account backups; the backup is limited to 256 MiB and fails rather than silently dropping data.
- YouTube is a labeled separate source, using the official embedded player and direct API requests from the user's browser. Search requires the user's own restricted YouTube Data API key and quota, while pasted HTTPS YouTube links do not. No scraping, downloading or hosting YouTube media. ChatGPT opens the official site using the user's own account.
- Direct P2P file delivery replaces service relay for device-only accounts; normal chat envelopes also wait for direct P2P. Small encrypted status/social signaling, authentication and presence still consume minimal service network/CPU. GitHub builds and web hosting also consume resources. Direct WebRTC STUN or optional TURN providers have their own limits; no guarantee of zero infrastructure load or off-device availability.
- **Production migration gate:** Do not deploy over the old account service until existing users' account identities and data have been safely exported/migrated and the current ID high-water mark has been migrated to a fresh counter-only database. Configure `PAKSAP_COUNTER_DB` on the persistent volume and a stable `PAKSAP_ID_ISSUER_SECRET`. Do not start a fresh counter at zero on a service which has already allocated IDs.

#### Live legacy-account transition
For an already-running legacy installation, mount the **same existing volume** and keep its old `PAKSAP_ACCOUNT_DB` path. Set a **new** `PAKSAP_COUNTER_DB` file on the volume, a stable strong `PAKSAP_ID_ISSUER_SECRET`, and temporarily set `PAKSAP_LEGACY_MIGRATION=1`. The old account database is opened read-only; its allocation high-water mark and the deterministic reserved range for pre-counter profiles initialize the counter atomically. The service fails closed for corrupted, duplicated or incompatible old IDs and never resets an existing counter. Do not run legacy registration and new allocation concurrently against the same installation.
Existing users must choose **Move my old PAKSAP account to device-only storage** on their original device (or after restoring its original identity backup). The bridge checks the old username/passphrase once and requires a signed challenge from the original private key before issuing the certificate, preserving the old UID, number and contact code. The new certificate, credential and profile are saved only on the device. New registrations never send their username/password to the service. No new account rows are written to the legacy file. Old accounts without a registered identity or unable to verify their legacy credentials cannot be automatically migrated; do not delete their local data. After all legacy users have migrated and verified backups, disable `PAKSAP_LEGACY_MIGRATION` and securely retire the legacy database using a separately confirmed retention plan. Existing issued certificates remain usable without the legacy database. Do not roll back to legacy allocation after a new number has been issued.
