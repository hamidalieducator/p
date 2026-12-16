# Release verification — 17 December 2026

Status: tested development release / deployment candidate. Not a certified production release.

## Verified in a clean Node 24.24 environment

- `npm ci`: dependency install completed.
- `npm run lint`: TypeScript semantic check passed.
- `npm run build`: Vite client and esbuild server passed. Server output is isolated in `dist-server/` and not shipped as a web asset.
- `npm test`: 40 local tests passed, zero failures. Includes crypto, QR replay/expiry/revocation, storage, HTTP/WebSocket auth and direct file-transfer protocol.
- Firestore emulator: 4 tests passed, zero failures, including transactions across storage adapters and rejection of unauthorized device operations.
- `npm run release:readiness`: static checks passed.

## Repairs in this release

Ordered signalling requests prevent requests racing ahead of verification. Socket queues and message rate are bounded, malformed JSON objects are ignored, Firebase and linked-device sessions are periodically revalidated, and Firebase revocation checks are enabled in production. Anonymous callers cannot fetch TURN credentials. QR initialization/claim races are handled, sensitive API responses are not cached and obsolete WebSocket chat forwarding was removed. Existing visual assets are optimized, misleading status copy removed, and test/dev commands avoid a CLI IPC dependency.

## Provision before deploying

1. Authorize Railway and Firebase resources for this project; do not substitute dummy credential values.
2. Set Railway Node 24.12+ and one replica. Configure the environment variables in `.env.example` as secret variables, including real Firebase Admin credentials and a random stable PAKSAP session secret.
3. Deploy Firestore security rules to the named database using `firebase deploy --config firebase.production.json --only firestore:rules --project YOUR_PROJECT_ID` after verifying the target is correct. Configure Google provider and the deployed HTTPS host in Firebase Authentication authorized domains.
4. Configure TURN (time-limited credentials preferred). Check the GitHub Actions verification workflow and Railway build.
5. Verify /api/health and run a real Google sign-in, cross-device QR linking, single-use claim, revocation, P2P messaging/files/voice/video and reconnect checks across separate networks.
6. Enable `PAKSAP_DEPLOY_ENABLED=true` repository variable only after the Railway deployment configuration is ready and the pipeline has verified the source. Its GitHub workflow also requires the Railway token/project/environment/service secrets.

## Outstanding verification

Live Firebase and Railway were not accessible during this repair. No hosted login URL or production smoke-test evidence exists. The Android/iOS/Windows signing and distribution pipelines have not been run here. Native mobile builds still need native Google authentication configuration and a reachable HTTPS backend (bundled local assets alone do not host that backend). Physical device/browser interoperability, TURN, independent cryptographic audit, dependency advisories and full usability/accessibility audit remain outstanding. PAKSAP uses process-local presence/signalling, so one replica is required. Browser private keys are not hardware-backed. Guest call rooms are invitation-based, and guest connectivity uses STUN only. The web build emits a non-fatal large-chunk warning.
