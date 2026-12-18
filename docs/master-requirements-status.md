# PAKSAP master prompt: implementation and acceptance ledger

This is an incremental, backward-compatible release candidate, not a completed acceptance of every master requirement. Source review and 109 local automated tests, TypeScript lint and production build passed. Actual browser CI and production deployment must be checked separately. No new paid service, credentials or commercial calling API was activated. The prompt contains IDs 1–130 and 144–152; IDs 131–143 were not supplied.

| Requirement IDs | Status / limits |
|---|---|
| 1–4 | Existing app retained; incremental implementation, not full acceptance of the project. |
| 5–11 | Existing device permissions panel and indicators; OS/browser grants remain under user control. Continuous background permission verification and every native setting not verified. |
| 12–16 | Existing WebRTC media preserved; weak-network caps and PSP data reconnection improvements. Unlimited duration, overseas carriers, 24-hour stability and all interruption recovery not verified. |
| 17–22 | Existing managed groups and peer mesh group calls; conference controls partial. Large-scale SFU, unlimited participants and full scheduling not implemented/validated. Screen share varies by OS. |
| 23–29 | Existing E2EE message/file outbox, receipt and duplicate handling; new PSP framing and automatic reconnection, manual resume UI removed. Background reception is platform-dependent. Both endpoints may need to be online for P2P delivery. |
| 30–37 | Existing manual streaming downloads, new authenticated local attachment previews; granular auto-download/save, bulk downloads, storage lifecycle and all file settings not fully implemented. |
| 38–43 | New quick copy, share, reply with quote, multi-select and text forwarding; existing contact selection and responsive layout. Clear-chat markers, all scrolling/UI cases and full file forwarding incomplete. |
| 44–52 | Existing separate requests/spam/ignore/block controls. No guarantee of persistent numerical badges, universal selection or mark-all-read across all surfaces. |
| 53–68 | Permanent status system not implemented. Persistent media while publishers are offline requires a reachable storage provider and consent/access control, not an unsupported free-device guarantee. |
| 69–76 | Existing encrypted local export/import and Drive backup UI; actual OAuth origin/callback registration, automatic backup schedules and cross-device Drive restore not verified. |
| 77–94 | ChatGPT subscription-based remote hosted integration requires approved official authorization; not implemented. No impersonated login, session scraping, developer-billed API or paid services. |
| 95–99 | Existing encrypted workspace, QR pairing and account/session storage retained; cross-platform sync, revocation behavior at scale and independent security audit incomplete. New contact picture preferences use encrypted local workspace. |
| 100–102 | Existing web, Android, Windows, iOS simulator build pipeline. Native production signing, distribution and other desktop platforms require separate verification. Direct P2P preferred; relay bandwidth cannot be guaranteed free. |
| 103–113 | Local automated and build checks passed; browser CI, real-device/country/network matrix, long calls, battery, load and independent security tests remain acceptance gates. |
| 114–118 | Incremental source and PSP specification/benchmark delivered; verify CI, production commit and public packages before claiming deployment. Full master acceptance not satisfied. |
| 119–130 | New individual hide/restore/custom/reset, global hide default, bulk hide/restore, chat/contact/header/call picture resolution. Local preferences only, not synchronized across linked devices; hiding is visual privacy, not erasure of an existing original. Tests cover precedence, validation and preview security. Status/group surfaces and every update case not implemented. |
| 144–147 | New top-bar avatar opens My Profile, focused profile section and clear photo/cover controls. Linked-device sync not verified. |
| 148–152 | New quick actions, copy control and safe local preview for supported authenticated image/audio/video/plain-text files (24 MiB; text 1 MiB). Other files use existing download flow. Full PDF/Office/AI/live viewer integration not implemented. |

See [PSP/1 specification](psp-v1.md) for the actual protocol, benchmarking and security limits. No worldwide connectivity, zero operating costs, five-billion-user capacity, store signing, production correctness or fully audited cryptography is claimed.
