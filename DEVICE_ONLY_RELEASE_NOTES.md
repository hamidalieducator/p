# PAKSAP sequential device-only account release candidate

## Implementation
This is based on the most recent available PAKSAP working copy, which included custom picture/drawing reactions, independent update-viewing privacy, and opt-in business promotion. It changes the active server account path rather than creating a separate demonstration app.

- Counter transaction with a persistent one-row SQLite database; 128-bit unsigned allocation, decimal display, no ID reuse after normal restart.
- Local passphrase-encrypted account credentials (PBKDF2-SHA256, 600,000 iterations; AES-256-GCM) plus encrypted device identity, profile, contacts and workspace records.
- A server-authenticated certificate binds each number to its device signing/exchange public keys. Fresh challenge signatures prevent ID spoofing and replay; the certificate and private keys travel only in encrypted user-controlled backups.
- No HTTP endpoint receives the username or passphrase from the new client. Legacy register/login/key-recovery endpoints return 410. No Firebase account authentication is active. No production persistent profile, pairing, login, promotion or retention store is opened.
- Discovery, promotions, presence, relay signaling and linked session data are temporary in-memory operations. Online-only discovery by number. Existing protocols continue to use local encrypted workspace and outbox.
- New backups contain local credential/profile records, promotion preferences and privacy preferences. Transient status/location and expired/after-seen content are deliberately excluded.

## Validation completed locally
- TypeScript type-check.
- Production Vite and server bundle build.
- Full Node automated suite: **180 passed, 0 failed** (including four device-only tests).
- New tests: actual HTTP challenge/allocation/connect endpoints, replay rejection, atomic increasing allocations, certificate forgery and replay rejection, account and profile loss from server on restart with same client identity reclaiming its ID, exact disk table contents, rejection of old database paths, legacy credential endpoint denial, connection authentication for 2 users, RTC signal forwarding, public listing visibility only while connected, and local credential encryption/wrong-passphrase/tampering checks.
- Production bundled server startup, home page HTTP 200, counter-only health, and legacy endpoint HTTP 410.
- Migration smoke test: copied high-water mark 42, confirmed only `id_counter` existed and next allocation was 43.
- Browser test fixtures were adapted to the new registration and restore flow. **They were not executed in this environment** because the installed Chromium launcher had no working browser binary. Real web UI, native devices, camera/microphone, TURN across networks, real backup/restore across separate devices, and store-signed app builds remain release gates.
- The legacy protocol fixtures and compatibility source remain for testing, not as active production account storage.

## Important operational limitations
A counter-only persistent dataset cannot also be a persistent directory, account recovery service, offline delivery mailbox, push subscription registry or permanent revocation database. Primary device login/reconnect can be reconstructed from its local certificate and key. Linked QR sessions need relinking after a server restart. Public business listings and previously unknown contacts are discoverable only while their owners are online. Group access may need the admin online after a restart. Permanent remote revocation of copied primary private keys is not possible without adding durable revocation state; do not share private backups. Cross-device retention policies and receipts are limited by transient delivery, and offline notifications requiring server push registrations are not enabled. Sequential IDs can be enumerated, so rate limits, online-only lookup and cryptographic identity checks are important. Hosting-provider logs, backups, network observers and optional relays require their own privacy controls.

No production records were deleted or migrated. The migration utility moves only the highest allocated number; old accounts with pre-certificate identities need a separate migration/re-enrollment plan before this can safely replace an existing installation. Preserve the current production counter and the new stable issuer secret together; a rolled-back counter can cause duplicate numbers and a lost signing secret invalidates previously issued certificates. The application code must not contain the secret or database.

## Release control
This is a source release candidate, not a deployed update, audited security product or signed native release. See README.md for local setup, counter migration, deployment configuration and further tests. GitHub main was not replaced: the remotely exposed baseline differed from this later local working copy and an overwrite could discard later changes or break the live service.

The CI workflow also gates on the offline-browser regression and runs on free and isolated device-only/** testing branches; the production deployment workflow still targets main only. Real Chromium and native SDKs are not available in the editing environment, so CI execution and physical-device testing remain outstanding.


The Free update includes first/last counter fields, direct encrypted archive transfer, multiple local Reels, independent Reel privacy, online-only searchable Reel discovery and YouTube's official player. See the Free branch section of README for explicit operational limits. No production migration or deployment is claimed by this release note.

A temporary, read-only legacy migration bridge is available for existing installations. It verifies the old passphrase and original signing key once, preserves the legacy UID, contact code and account number, and reserves pre-counter IDs deterministically. No legacy rows are written. The bridge must be disabled after migration to achieve counter-only persistent storage.
