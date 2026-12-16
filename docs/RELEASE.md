# PAKSAP release verification — 17 December 2026

Web app: https://paksap-production.up.railway.app/
Downloads: https://paksap-production.up.railway.app/downloads.html

## Verified
- Type-check and production build passed with Node 24.24.
- 49 local tests passed, including both memory and SQLite pairing adapters, durable revocation on restart, account lookup failures, QR replay protection, WebSocket authorization and encrypted transport.
- 4 Firestore emulator security/persistence tests passed in the earlier verified release. The published named-database rules matched the repository.
- Railway production deployment passed its HTTP health check using a 500 MB volume mounted at /data.
- Live browser verification: Google sign-in, account profile, persistent primary-device listing, QR generation, and AES-256-GCM Echo Vault test message.

## Deployment configuration
- One Railway replica; persistent `PAKSAP_PAIRING_DB=/data/paksap.sqlite`, stable random `PAKSAP_SESSION_SECRET`, same Firebase web project and named Firestore database.
- Firebase token verification uses Google signing keys and end-user account status lookup, without a private Admin credential.
- Firestore continues to store account/contact metadata; local encrypted message history and direct WebRTC transfer are preserved.

## Distribution and limitations
The public downloads workflow publishes Android and Windows preview assets after successful verification. Android uses a browser-backed APK, signed with a preview signer unless stable signing secrets are available. Windows uses a self-contained WebView2 client; code signing is not configured. iPhone/iPad can install the PWA from Safari; a native signed IPA requires Apple Developer signing and distribution. Simulator builds are not device-installable.

The live server has STUN but no TURN provider configured. Restrictive networks may prevent media/data connections; real two-device cross-network voice, video and file-transfer testing is outstanding. No independent cryptographic audit or physical-platform compatibility certification has been performed. Local browser keys are not hardware-backed. Do not interpret a successful build or live web smoke test as a guarantee of all platform or network conditions.
