# PAKSAP group calls

- Managed groups are created and stored in encrypted local history. The creator is the admin, with a local roster and settings for name, description, add/remove contacts, approve leave requests, resync and delete. Member devices keep their own encrypted copy.
- Authenticated encrypted updates and removal notices are queued on the admin's device. Delivery requires both devices to be connected at the same time. No durable server mailbox or group directory exists. Failed queue creation can be retried from group settings; deleted groups retain any notices that could not be queued so the admin can retry them.
- A member-specific signed ticket controls entry to a managed call room. On removal, the admin rotates the room identity; obsolete tickets cannot access the new room. Offline members may still have stale copies and old rooms until they receive the update.
- Legacy reusable bearer invite links remain available; they have no admin roster and should be shared only with intended participants.
- Group roster capacity: 256 local members; maximum six simultaneous call participants and one active room per account. Up to 500 active rooms per signaling instance. These safeguards are not capacity benchmarks.
- Group call media uses WebRTC direct links with encryption; microphone consent is required on join and camera is opt-in. TURN credentials are brokered through the authenticated ICE endpoint. Reliable cross-network media requires configured and tested TURN connectivity.
- No group chat or group file archive is implemented by this managed group call feature. Existing one-to-one chats and backups are separate.

## Larger groups

A fully connected P2P room has N(N-1)/2 peer connections. Increasing this cap to thousands or millions would overload phones and networks. Larger interactive calls need regional SFU infrastructure, bandwidth and resource quotas, admission/moderation, authentication and E2EE key distribution. Large audiences need separate broadcast/streaming modes; no guarantee of unlimited calls or users is made.

## Acceptance

Verify creator/admin controls, local persistence, encrypted membership updates, removal and room rotation, invalid/replayed group updates, signed ticket binding, and adding members after reconnect. Test at least three authenticated devices on separately routed Wi-Fi/mobile connections: audio/video, mute, camera, departure, later rejoin and capacity limits. Browser tests cover a local three-party mesh and authenticated signaling; they do not replace international testing.

### Relay acceptance gate

The CI browser fixture runs eight authenticated media calls over an isolated TURN service, two callers in both directions, audio-only and video, and UDP/TCP to the TURN listener. Each test forces relay-only ICE, checks selected relayed candidates, inbound audio samples/packets in both directions, decoded and rendered video where applicable, matching call safety codes, and hangup signaling. The test relay is not a production service. A passing fixture does not prove internet or international reachability; a production relay must be configured and tested on separate physical networks before making that claim.
