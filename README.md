# Paksap

Paksap is a React + TypeScript encrypted messaging application with Firebase Authentication, Firestore, WebRTC signalling, and QR-based linked-device pairing.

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
8. Before building Android, run `npx cap sync android`.

## QR linked-device login

The current source includes the PC QR display, mobile camera scanner, explicit approval/rejection, one-time claim, short QR expiry, per-PC key identity, linked-device listing, and device revocation UI. The PC QR code does not contain a Firebase token, browser-binding token, or private key. The mobile account must authenticate with Firebase before scanning and approving a PC.

### Production deployment notes

Railway runs the Express web server and WebSocket signalling. Production startup requires a stable session secret and Firebase Admin credentials. The pairing engine uses a transactional Firestore store; the production guard prevents falling back to process-local sessions. Deployment is not considered verified until credentials, rules, and health checks have been tested against the intended Firebase project.

For Railway, configure:

- `NODE_ENV=production`
- `PAKSAP_SESSION_SECRET` with a random secret of at least 32 characters
- `FIREBASE_SERVICE_ACCOUNT_JSON` (or `FIREBASE_SERVICE_ACCOUNT_JSON_BASE64`) for Firebase Admin token verification; alternatively provide Google Application Default Credentials
- `TURN_URLS`, `TURN_USERNAME`, and `TURN_CREDENTIAL` from a TURN provider for reliable calls across restrictive networks

The web app and the server must use the same Firebase project and named Firestore database as `firebase-applet-config.json`. Keep all service-account and TURN credentials in Railway Variables; never add them to the repository or Vite client variables. Railway uses the `railway.json` build, start, and `/api/health` health-check settings. Inspect `/api/health` after deployment: `qrPairing: false` means QR-linked login is not available, and `turnRelay: false` means calls are STUN-only and may fail across some carrier NATs/firewalls.

Keep the Railway service at one replica for now: WebSocket presence and call signalling are held in process memory. Scaling to multiple replicas requires a shared realtime adapter.

### GitHub and Railway deployment

1. Push this project to your GitHub repository.
2. In Railway, create a project from that GitHub repository.
3. Add the environment variables listed above in Railway Variables.
4. Set `NODE_ENV` to `production`; Railway reads `railway.json`, builds the app, and starts `dist-server/server.mjs`.
5. Wait for the `/api/health` health check to pass before using the public domain.

The repository contains an Android Capacitor project. It does not currently contain an iOS Xcode project or a signed Android release APK/IPA. Android release builds require the Android SDK and signing configuration; iOS builds and signing require macOS with Xcode and Apple signing credentials. Do not publish a download link until a signed release artifact is actually generated and hosted.

## Phone-number authentication status

The current app still uses Firebase Google Sign-In. It does **not** implement phone-number authentication or carrier-based silent verification. A normal browser cannot reliably read a SIM phone number or prove control of it. Silent verification requires a supported carrier/provider integration and, depending on provider, a native Android/iOS application or an approved network flow. Do not fake this by reading device metadata or trusting a typed number. Choose a provider and obtain its server credentials before implementation.

Firebase Phone Authentication is an SMS-OTP flow; it is not silent verification. It should not be substituted if the product requirement is explicitly no SMS.

## Security notes

- HTTPS is required for camera access and secure sessions.
- Configure Express proxy trust only for the actual trusted reverse-proxy topology.
- Never put private keys, Firebase ID tokens, or permanent session credentials in QR payloads.
- Keep the Firebase Admin service account and `PAKSAP_SESSION_SECRET` server-side.
- Review `security_spec.md` before deployment.


## Direct P2P messaging and calling deployment notes

- Text, voice-note, and file messages use authenticated WebRTC DataChannels and are stored in encrypted local IndexedDB history. Message bodies and attachment chunks are not written to Firestore or relayed through the WebSocket server. Both peers must be online and directly connected; there is no offline message queue.
- Firestore remains in use for account/contact metadata and selected conversation settings, including disappearing-message configuration. Deploy the current `firestore.rules` to the same Firebase project and named database used by `firebase-applet-config.json`.
- The WebSocket service is used for authentication, presence, and WebRTC signaling; it does not relay chat payloads or file bytes.
- Cross-network WebRTC calls and file transfers require TURN in addition to public STUN for networks where direct ICE paths cannot be established. Configure `TURN_URLS` with `TURN_SHARED_SECRET` (recommended, time-limited TURN REST credentials), or a provider-specific `TURN_USERNAME` and `TURN_CREDENTIAL` on the signaling server. Guests receive STUN only. Do not put TURN credentials in frontend code.
- QR-linked PC sessions use persistent transactional Firestore storage in production. The production guard in `PairingEngine` is intentionally retained.


## Direct encrypted P2P file attachments

Attachments are sent only over the authenticated WebRTC DataChannel. The sender computes per-chunk SHA-256 hashes, encrypts each 128 KiB chunk with AES-256-GCM, and stores encrypted chunks locally in IndexedDB before transmission. The encrypted manifest (including the file key and chunk hashes) is carried inside the normal end-to-end encrypted, signature-verified message envelope. The receiver accepts chunks only after the corresponding signed file descriptor has been saved locally, stores ciphertext in IndexedDB, and acknowledges each chunk. The sender uses bounded DataChannel buffering, per-chunk acknowledgements, and up to three retries. The sender can resume an interrupted transfer from its local encrypted cache using the **Resume sending** action. The receiver verifies AES-GCM authentication and SHA-256 for every downloaded chunk.

Files are retained as ciphertext in local device storage, not in a cloud attachment bucket or server mailbox. Small files can use the bounded online-only encrypted signaling fallback; larger files use the WebRTC DataChannel. The sender can queue a file locally while the recipient is offline, but actual delivery needs both devices to be connected. Attachments have a 1 TiB (1 TB displayed) protocol ceiling and are constrained by both devices’ available application storage. The legacy signed per-chunk hash format remains through 5 GiB; beyond it, compact v2 manifests authenticate each chunk via AES-GCM with file ID, index, and size bound to the encryption. Resume uses the currently connected receiver’s persisted contiguous chunk checkpoint. Both clients must use the updated app for large attachments. Large downloads stream to disk through a supported browser without allocating a whole-file Blob. Large DataChannel messages are split into bounded frames and reassembled by the peer. Device/browser local storage quota and network stability still apply. A receiver can download only after all chunks have arrived; if the transfer is incomplete, the download reports the missing chunk. Clearing a local chat also clears that conversation's locally cached encrypted file chunks. Expired attachment chunks are removed during an open conversation or on next load.

Run `npm test` for the local crypto, HTTP, WebSocket and transport suite. Run `npm run test:p2p-file` for the file protocol checks. These checks do not replace a real two-device transfer test, especially across restrictive NATs and native Android devices.


## Native platform builds

- Android: the CI workflow builds a debug APK from the checked-in Capacitor Android project. A signed Play Store release still requires Android signing configuration.
- iOS: the macOS CI workflow installs the declared Capacitor iOS platform, generates the Xcode project, and builds an unsigned iOS Simulator `.app`. A signed device IPA/TestFlight release still requires an Apple Developer team, signing certificate, provisioning profile, and App Store Connect configuration.
- Windows: `windows/Paksap.Desktop` is a WPF/WebView2 desktop client. It connects to the deployed PAKSAP HTTPS server URL entered at first launch; it does not host the backend itself. The CI workflow builds a self-contained Windows client, but code signing and installer distribution remain release tasks.

Do not treat simulator/debug/unsigned CI artifacts as production releases.

### Background calls
Opt in from Settings → Device permissions → Notifications on supported secure browsers or installed web apps. Registered first-party account sessions (including Google-linked PAKSAP accounts) can receive a generic Web Push call notification when the page is closed; a known caller’s short-lived offer and ICE are held only in server memory for up to 30 seconds. Push routing stores browser subscription capabilities and keyed hashes of permitted contacts, not messages or attachment bytes. Browser/OS permission, connectivity, session validity, and push delivery apply. On iOS use an installed Home Screen web app. Native Android WebView and iOS native background ringing require platform-specific push integration; screen capture is available only where the platform exposes getDisplayMedia.

### Device-first workspace updates

The workspace menu contains backup/restore, linked devices, ID sharing and bulk contact selection. Contact invitations use a PAKSAP `#connect=PK-…` URL, open the corresponding conversation after authentication, and respect the recipient's blocking settings. OS installation still requires user confirmation. Group owners can remove groups; members can leave; bulk selection works on the device's saved groups. Contact removal preserves locally stored chat history.

Profile images and cover images are resized on the device, stored in the encrypted local workspace and optionally delivered as encrypted updates to known contacts. There is no public media bucket. Updates and removals are eventual, and a peer that stays offline can keep an older cached copy.

Text edits are allowed before the receiver views the text. Unattempted outbox messages may be changed atomically on the sender device; otherwise a verified response from the recipient is required. Read receipts must be enabled for a remote edit; older clients/legacy messages without known view state do not imply permission to edit. Reactions apply only to verified, non-disappearing text received from another contact, are local-first, and travel as signed encrypted controls. Open a message’s smile button and choose Emoji, Picture (select and preview a supported local image under 20 MB), or Draw (use a finger, mouse or stylus, choose a color and brush size, undo or clear, then send). Custom reactions are resized to static PNG thumbnails of at most 192 pixels per edge and 48,000 encoded characters, with no external image host; a new reaction replaces your previous one and Remove reaction clears it. Both devices need an updated client to display custom images.

### Updates and Promotion

Reels is now a separate navigation tab, with Discover and My reels, independent publishing and viewing privacy, keyword/creator/category search, and a full-viewport auto/manual viewer. Each account can publish up to 100 short clips (60 seconds and 20 MiB each; 1 GiB combined). Uploading a new reel never replaces the previous one. A published reel stays in the first-party account database and is available to authenticated permitted viewers even when its creator is offline. Its original encrypted chunks are persisted, manifests are wrapped using the stable PAKSAP_REEL_STORAGE_SECRET (or PAKSAP_SESSION_SECRET), and the authenticated server enforces audience, contact and block rules on every download. The server can unwrap the media key to authorize playback; these hosted reels are encrypted at rest, not end-to-end private chat content. Caption, category, creator and hashed contact/block membership are retained for the selected Reel privacy and search. Viewer playback buffers remain temporary; access is checked again periodically. Earlier local-only reels remain on their original device until their owner explicitly publishes them. Maintain a stable Reel storage secret and durable database volume, and back up the database; losing either may make hosted media unavailable.

Account sessions do not impose a fixed device limit. My reels follows the account ID across signed-in devices. To open encrypted chats and identity on a new device, restore an original backup rather than rotating the primary identity. The encrypted backup panel supports optional first-party recovery snapshots (five separately retained snapshots, up to 64 MiB each), using the existing authenticated client-side backup encryption and a separate owner-chosen recovery passphrase. The server stores only the encrypted archive and its timestamp/size; it cannot decrypt the archive without the recovery passphrase. Save new snapshots after meaningful changes; this is versioned manual backup/restore, not automatic real-time chat synchronization. Existing larger local backup exports remain available. Local legacy reel attachments are included in device backups. No hosted reel can be recovered if all durable server copies and backups are lost.


Updates privacy has two independent controls: who receives your own status (everyone, saved contacts, one selected contact, or nobody), and whose status you receive (everyone, saved contacts, or nobody). The receiving preference is kept in the encrypted device workspace; switching to a more restrictive preference removes disallowed cached statuses and stops their discovery and attachment requests. Authors' audience settings and blocks are always respected. Already exported copies cannot be recalled.

My Profile includes Personal or Business account use. Business owners may add a name, category, description, optional advertisement, country and city, and choose whether to list it in Promotion searches worldwide, within their business country, within their business city or not at all. Personal accounts and private business profiles are never listed. Promotion browsing is off by default; enable worldwide, country-only or city-only in Promotion privacy. The directory searches opt-in listings by location, category and keyword, includes city suggestions from published listings, and opens normal PAKSAP contact chats. Location is manually entered; worldwide/country/city visibility refers to a selected search area, not verified residency. Exact address, private contacts and the user's physical location are not collected for this purpose.

Unlike end-to-end encrypted chats and device-local statuses, explicitly published business listing details and the PAKSAP contact code are public to eligible authenticated directory searchers and stored in the first-party account database. Viewing settings remain account-private. Businesses and advertisements are self-reported and are not verified or endorsed by PAKSAP. Users must independently verify a business and its offer before paying or sharing information.

The floating video preview can be repositioned using the drag handle or keyboard arrows. Background error banners in the signed-in workspace can be dismissed and automatically disappear after five seconds; account recovery information stays visible until addressed.


### Message requests and safety controls

Unsolicited normal text is placed in a separate Requests inbox. Mark a request or an existing contact as Spam to move their conversation into the quiet Spam inbox. Accepting a request enables ordinary chat, calls and attachments. Declining future messages records a device-local preference separately from the visible block list; explicitly adding the contact by ID again reverses the decline. Unknown requests are limited to text and a bounded number of messages until accepted. Existing encrypted data is preserved.

The sending and receiving clients perform local, rule-based safety checks on text and text edits. High-confidence extremist recruitment and calls for violence are stopped for all contacts; targeted harassment and threats are stopped for unaccepted contacts. Neutral discussion is allowed. This is a limited English-first heuristic, not a comprehensive classifier; it cannot guarantee detection of all languages, coded speech or edited clients, and it does not inspect voice, files or live calls. The server has no plaintext message content and does not receive flagged texts. A recipient rejection does not send a read or delivery receipt.

