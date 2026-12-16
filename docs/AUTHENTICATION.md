# PAKSAP authentication

## Components

- `src/components/AuthGate.tsx`: Google sign-in, QR generation and polling, guest room entry.
- `src/firebase.ts`: initializes Firebase client auth and the named Firestore database from the web configuration. The web API key identifies the Firebase project; it is not an Admin service-account secret.
- `src/hooks/usePaksapEngine.ts`: Firebase auth-state subscription, account initialization, WebSocket registration, device links and logout.
- `server.ts`: HTTP and WebSocket service; serializes socket messages, checks Firebase or linked-device authorization and routes ephemeral signalling.
- `src/server/pairingEngine.ts`: verifies Firebase ID tokens; creates, scans, approves and atomically claims QR sessions; signs PC session tokens.
- `src/server/firestorePairingStorage.ts`: persistent, transactional pairing/session/device records and rate limiting. Development uses in-memory storage.
- `firestore.rules`: authorization for browser Firestore operations. Server Admin SDK operations bypass rules and must enforce authorization themselves.

## Google login

1. The user uses Google's sign-in interface. Capacitor uses the configured native Firebase plugin; web uses Firebase's Google popup.
2. Firebase returns account identity and handles its own ID/refresh tokens. PAKSAP does not collect a Google password.
3. The client initializes a profile and device identity and obtains a Firebase ID token via `getIdToken()`.
4. Authenticated HTTP calls use `Authorization: Bearer ...`. The WebSocket sends `auth:register` with the ID token over TLS. Server verification checks UID and verified email; production also checks Firebase revocation. Messages that follow registration are processed in order.
5. The server closes expired or revoked sessions during periodic validation. The client reconnects using a fresh Firebase token; logout clears the Firebase SDK session.

## QR linking

1. PC generates an ephemeral key identity and calls `POST /api/pairing/create`. Server returns a one-time random pairing ID/challenge, 90-second expiry and a separate browser-binding token kept in component memory.
2. The QR contains the pairing ID and challenge, not a password, private key, Firebase token or binding token.
3. A verified Firebase account inspects the request, explicitly approves or rejects it and encrypts permitted workspace material for that PC's public key.
4. The original PC polls with the binding token. A transactional claim permits one successful response; the signed linked session bearer token is returned once.
5. Linked token contains a session ID, owner UID, device ID, issue and expiry times. The HMAC signature is checked against the server-only session secret and the persisted session/device records are validated. Its default lifetime is one hour.
6. PC token and ephemeral identity remain in JavaScript memory; refresh requires linking again. A logout or device revocation closes the relevant socket and prevents future authenticated requests.

## Credentials and limits

Store Firebase Admin credentials, PAKSAP session secret and TURN shared secret only in hosting secret variables. Never use VITE_ variables for backend secrets. The client SDK handles its own Firebase token persistence. Authenticated ICE requests may receive time-limited TURN credentials; guests receive public STUN only. Static TURN credentials, if configured instead, are visible to authenticated clients and should be restricted and rotated.

Long-term browser identity keys are currently exportable JWKs stored on the device in localStorage; this is not hardware-backed key storage and does not protect against compromised browsers/scripts. Local message history is encrypted on the device, not a substitute for device security. Verify contact safety numbers out of band. The project has not received an independent cryptographic security audit.

Guest room IDs function as invite secrets and must be shared privately. No password account or silent carrier verification is implemented. Both peers must be online for direct P2P messages; there is no server message queue.
