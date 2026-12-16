# Paksap

Paksap is a React + TypeScript encrypted messaging application with Firebase Authentication, Firestore, WebRTC signalling, and QR-based linked-device pairing.

**Live web app:** https://paksap-production.up.railway.app/  
**Downloads:** https://paksap-production.up.railway.app/downloads.html

See [Authentication and request flow](docs/AUTHENTICATION.md) for token handling and [Release verification](docs/RELEASE.md) for current readiness.

## Local development

Prerequisites: Node.js 24.12+ and npm 10+.

1. Use Node.js 24.12+ and install dependencies: `npm ci`
2. Copy `.env.example` to `.env` and configure the required local secrets.
3. Configure `firebase-applet-config.json` with the Firebase project's web configuration.
4. Run the application: `npm run dev`
5. Build the web app and Railway server bundle: `npm run build`
6. Type-check: `npm run lint`
7. Run signalling and pairing tests: `npm run test:pairing`
8. The standalone browser-backed Android client builds from `android/`; use `assembleRelease` with a signing configuration.

## QR linked-device login

The current source includes the PC QR display, mobile camera scanner, explicit approval/rejection, one-time claim, short QR expiry, per-PC key identity, linked-device listing, and device revocation UI. The PC QR code does not contain a Firebase token, browser-binding token, or private key. The mobile account must authenticate with Firebase before scanning and approving a PC.

### Production deployment notes

Railway runs the Express web server and WebSocket signalling. Production startup requires a stable session secret and a persistent SQLite database on a Railway volume. Existing Google authentication and Firestore account metadata are preserved; server token verification uses Firebase public signing keys and authenticated end-user account lookup, without a service-account key. Deployment is not considered verified until credentials, rules, and health checks have been tested against the intended Firebase project.

For Railway, configure:

- `NODE_ENV=production`
- `PAKSAP_SESSION_SECRET` with a random secret of at least 32 characters
- `PAKSAP_PAIRING_DB=/data/paksap.sqlite` and a persistent volume mounted at `/data`
- `TURN_URLS`, `TURN_USERNAME`, and `TURN_CREDENTIAL` from a TURN provider for reliable calls across restrictive networks

The web app and the server must use the same Firebase project and named Firestore database as `firebase-applet-config.json`. Keep session and TURN credentials in Railway Variables; never add them to the repository or Vite client variables. Railway uses the `railway.json` build, start, and `/api/health` health-check settings. Inspect `/api/health` after deployment: `qrPairing: false` means QR-linked login is not available, and `turnRelay: false` means calls are STUN-only and may fail across some carrier NATs/firewalls.

Keep the Railway service at one replica for now: WebSocket presence and call signalling are held in process memory. Scaling to multiple replicas requires a shared realtime adapter.

### GitHub and Railway deployment

1. Push this project to your GitHub repository.
2. In Railway, create a project from that GitHub repository.
3. Add the environment variables listed above in Railway Variables.
4. Set `NODE_ENV` to `production`; Railway reads `railway.json`, builds the app, and starts `dist-server/server.mjs`.
5. Wait for the `/api/health` health check to pass before using the public domain.

The downloads page offers the signed Android direct-install preview and Windows desktop preview through GitHub Releases, and Safari home-screen installation for iPhone/iPad. A native App Store or direct-install IPA needs Apple signing and distribution credentials.

## Phone-number authentication status

The current app still uses Firebase Google Sign-In. It does **not** implement phone-number authentication or carrier-based silent verification. A normal browser cannot reliably read a SIM phone number or prove control of it. Silent verification requires a supported carrier/provider integration and, depending on provider, a native Android/iOS application or an approved network flow. Do not fake this by reading device metadata or trusting a typed number. Choose a provider and obtain its server credentials before implementation.

Firebase Phone Authentication is an SMS-OTP flow; it is not silent verification. It should not be substituted if the product requirement is explicitly no SMS.

## Security notes

- HTTPS is required for camera access and secure sessions.
- Configure Express proxy trust only for the actual trusted reverse-proxy topology.
- Never put private keys, Firebase ID tokens, or permanent session credentials in QR payloads.
- Keep `PAKSAP_SESSION_SECRET` server-side; no Firebase Admin key is needed by the deployed service.
- Review `security_spec.md` before deployment.


## Direct P2P messaging and calling deployment notes

- Text, voice-note, and file messages use authenticated WebRTC DataChannels and are stored in encrypted local IndexedDB history. Message bodies and attachment chunks are not written to Firestore or relayed through the WebSocket server. Both peers must be online and directly connected; there is no offline message queue.
- Firestore remains in use for account/contact metadata and selected conversation settings, including disappearing-message configuration. Deploy the current `firestore.rules` to the same Firebase project and named database used by `firebase-applet-config.json`.
- The WebSocket service is used for authentication, presence, and WebRTC signaling; it does not relay chat payloads or file bytes.
- Cross-network WebRTC calls and file transfers require TURN in addition to public STUN for networks where direct ICE paths cannot be established. Configure `TURN_URLS` with `TURN_SHARED_SECRET` (recommended, time-limited TURN REST credentials), or a provider-specific `TURN_USERNAME` and `TURN_CREDENTIAL` on the signaling server. Guests receive STUN only. Do not put TURN credentials in frontend code.
- QR-linked PC sessions use persistent transactional SQLite storage in production. The production guard in `PairingEngine` is intentionally retained.


## Direct encrypted P2P file attachments

Attachments are sent only over the authenticated WebRTC DataChannel. The sender computes per-chunk SHA-256 hashes, encrypts each 128 KiB chunk with AES-256-GCM, and stores encrypted chunks locally in IndexedDB before transmission. The encrypted manifest (including the file key and chunk hashes) is carried inside the normal end-to-end encrypted, signature-verified message envelope. The receiver accepts chunks only after the corresponding signed file descriptor has been saved locally, stores ciphertext in IndexedDB, and acknowledges each chunk. The sender uses bounded DataChannel buffering, per-chunk acknowledgements, and up to three retries. The sender can resume an interrupted transfer from its local encrypted cache using the **Resume sending** action. The receiver verifies AES-GCM authentication and SHA-256 for every downloaded chunk.

There is no Firebase Storage, Supabase Storage, cloud attachment bucket, or server-side file relay in this transfer path. Both devices must be online and directly connected; files are not queued for offline delivery. The current 128 KiB chunk protocol caps a single transfer at 6,000 chunks (about 750 MiB). Large DataChannel messages are split into bounded frames and reassembled by the peer. Device/browser local storage quota and network stability still apply. A receiver can download only after all chunks have arrived; if the transfer is incomplete, the download reports the missing chunk. Clearing a local chat also clears that conversation's locally cached encrypted file chunks. Expired attachment chunks are removed during an open conversation or on next load.

Run `npm test` for the local crypto, HTTP, WebSocket and transport suite. Run `npm run test:p2p-file` for the file protocol checks. These checks do not replace a real two-device transfer test, especially across restrictive NATs and native Android devices.


## Native platform builds

- Android: CI builds and verifies a signed browser-backed APK. The direct-install preview signer is temporary unless a persistent release keystore is supplied; store releases require stable signing.
- iOS: the macOS CI workflow installs the declared Capacitor iOS platform, generates the Xcode project, and builds an unsigned iOS Simulator `.app`. A signed device IPA/TestFlight release still requires an Apple Developer team, signing certificate, provisioning profile, and App Store Connect configuration.
- Windows: `windows/Paksap.Desktop` is a WPF/WebView2 desktop client. It connects to the deployed PAKSAP HTTPS server URL preconfigured at first launch; it does not host the backend itself. The CI workflow builds a self-contained Windows client, but code signing and installer distribution remain release tasks.

The preview distribution is not a certified or store-signed native release. iOS home-screen installation uses the web application.
