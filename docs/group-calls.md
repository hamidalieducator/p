# PAKSAP group calls

## Current implementation

- Authenticated reusable 128-bit room invitations. Anyone who possesses an invite and signs in can join, subject to blocking and capacity checks; there is no server-side permanent group directory or approval system.
- Names and invite codes of saved groups are encrypted in the user's local IndexedDB. No group media or message archive is persisted by the signaling server.
- One active room per account, maximum six simultaneous participants, one audio/video WebRTC connection per remote participant. Join defaults to audio; camera is opt-in and uses a modest resolution and bitrate.
- Up to 500 active group rooms per signaling instance. Empty rooms are discarded. The limit is an abuse/memory safeguard, not a capacity benchmark.
- TURN credentials come from the existing authenticated ICE endpoint. A configured and tested TURN service is required for reliable cross-network media. STUN alone cannot guarantee it.
- Group invitations can be used for future calls. Invite links are bearer capabilities; sharing an invite grants access, so they should only be shared with intended participants. Local removal does not revoke someone else's copy of an invitation.

## Larger groups

A fully connected P2P room has N(N-1)/2 peer connections. Increasing this cap to thousands or millions would overload phones and networks. Larger interactive calls need a regional SFU (selective forwarding unit), bandwidth and resource quotas, group admission/moderation, authentication and E2EE key distribution. A large audience needs a separate broadcast/streaming mode with regional distribution and capacity planning; no guarantee is made of unlimited calls, users or bandwidth.

## Acceptance

Use at least three authenticated devices on separately routed Wi-Fi/mobile connections. Verify join, mute, camera on/off, local and remote audio/video, departure, a later rejoin with the same invitation, block transitions and a full-room rejection. Confirm TURN relay candidates and successful media on restrictive networks. Browser tests cover a local three-party mesh and actual authenticated signaling; they do not replace international testing.
