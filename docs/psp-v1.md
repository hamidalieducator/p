# PAKSAP Signal Protocol (PSP/1) — initial data transport implementation

PSP/1 ASER is a lossless application-data encoding, not a new cryptographic primitive, radio signal or replacement for WebRTC RTP. It encapsulates the existing message and file packets on the ordered, reliable SCTP DataChannel protected by DTLS. Existing signed AES-GCM message envelopes and authenticated encrypted file chunks remain unchanged upon reconstruction. Existing WebRTC voice and video negotiation remains in use; calling can use direct ICE routes or configured relays. No new paid service is activated.

## Negotiation

A capable endpoint sends the versioned `__paksap_psp:v1` capability control with a random 128-bit session identifier. Binary frames are accepted only following negotiation on that peer channel. An older endpoint continues to receive legacy JSON. Set `VITE_PAKSAP_PSP=0` at client build time to disable the new encoding. Existing offline queues and receipts are unchanged; a reconnection creates fresh framing state.

## Frame specification

All integer fields use network byte order. Fixed header length: 56 bytes. Maximum complete frame: 16 KiB. Maximum reconstructed application packet: 1 MiB (and the configured application size limit). Fields:

| Offset | Bytes | Field |
|---:|---:|---|
| 0 | 4 | Magic PSP1 (0x50535031) |
| 4 | 1 | Version 1 |
| 5 | 1 | Type: 1 control, 2 signed message, 3 encrypted file |
| 6 | 1 | Priority indication: 2 control, 1 message, 0 file |
| 7 | 1 | Encryption context 0: DTLS channel |
| 8 | 16 | Channel session ID |
| 24 | 4 | Packet ID, monotonically allocated |
| 28 | 4 | Stream class (type) |
| 32 | 4 | Frame sequence |
| 36 | 8 | Sender epoch time in milliseconds |
| 44 | 2 | Fragment index (zero based) |
| 46 | 2 | Fragment count |
| 48 | 4 | Fragment payload bytes |
| 52 | 4 | Full encoded packet bytes |
| 56 | variable | Payload fragment |

Payload: four-byte metadata JSON length, UTF-8 JSON metadata, followed by length-prefixed raw binary fields. Type 1 has no binary fields; type 2 has ciphertext, IV, ephemeral public key and signature in that order; type 3 has the encrypted chunk. The original base64url values are reconstructed canonically. All sensitive metadata remains inside the DTLS transport. The priority field is descriptive, not a guarantee of media scheduling. No custom compression of encrypted bytes.

Receivers reject unsupported versions, wrong sessions, malformed/noncanonical fields, invalid lengths, replayed frames, out-of-order fragments and excessive allocation. Reassembly permits at most eight pending packets, bounded jointly to twice the configured maximum packet size, with 60-second expiration. SCTP handles reliable transmission. The existing file and messaging engines handle retry, receipt and persistence; a send has bounded backpressure timeout. A disconnected data channel is cleaned up so a new connection can be negotiated. ICE statistics expose the actual selected direct or relay route.

## Security and performance

The existing WebRTC encrypted transport and PAKSAP application encryption are reused; PSP does not supply independent authenticated mesh forwarding, a new key exchange, end-to-end forward secrecy across every stored message, or independently audited security. Do not expose PSP frames over unauthenticated transports. No bypass of OS permissions, NAT, firewalls or carrier restrictions. No relay participation without explicit consent; mesh routing is not implemented in this release.

Weak-connection media caps: camera 450 kbps, screen share 650 kbps, 15 fps, camera downscale factor 2; existing quality hysteresis is retained.

Local automated verify: `npm run lint && npm test && npm run build` (109 tests passed). `node scripts/benchmark-psp.mjs` measures local codec application bytes and CPU, not full network throughput. On Node 24 Linux, 25 iterations:
| Encrypted chunk | Legacy bytes | PSP bytes | Reduction | Median legacy/PSP roundtrip |
|---|---:|---:|---:|---:|
| 128 KiB + tag | 234312 | 131745 | 43.77% | 23.952 / 18.064 ms |
| 512 KiB + tag | 936359 | 526305 | 43.79% | 88.894 / 70.116 ms |

The legacy file encoding includes nested encoding overhead; this is not a claim that PSP reduces video bandwidth or all traffic by 44%. Browser CI exercises true peer DataChannels, encrypted-chunk reconstruction and a legacy client fallback in one browser environment. International carrier, CGNAT, IPv6, real-device battery, sustained load and restrictive-network test results are not available. Retain the existing call path and use a relay where direct ICE cannot connect. Verify browser CI before release.
