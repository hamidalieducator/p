# Paksap Reels: discovery, privacy and revenue
## Product behavior
- Native Paksap reels are separate from status updates: local encrypted library (100 reels, 60 seconds/20 MB each), audience and viewing privacy, online creators, search/filter, current/next encrypted transfer window, and a full-screen blue light/dark player. Video remains on creator devices and is not durably hosted by the server.
- **Reels** launches the genuine top-level Shorts site with a single tap. Web browsers open a new tab using a standard HTTPS link (no opener access or referrer); supported Android and Windows wrappers open their isolated in-app browser. Close the tab or native window to return to Paksap.
- The public button supplies no video IDs, search API key, curated feed, or request to the Paksap discovery API. YouTube selects and delivers the videos and controls playback, recommendations, scrolling, branding, ads and availability. There is no Paksap-imposed limit; the external provider may still impose limits. Auto-advance, search and autoplay depend on the actual provider experience, device and browser.
- Existing personal Paksap reel publishing, privacy and encrypted storage remain accessible through Settings → **Manage saved reels**. The public interface has no separate Discover or personal-reel button. The public button remains subject to the existing Everyone viewing privacy and online checks.
- Previous discovery endpoints and the old embedded player are retained only for compatibility with older clients and bookmarks. The current Reels button never calls them.

## Enable independent revenue
1. The current Reels path requires no YouTube Data API key. The optional **YOUTUBE_DATA_API_KEY** setting is only for legacy embedded discovery clients; never expose it in client code.
2. Set **PAKSAP_REELS_DAILY_SEARCH_LIMIT** to a conservative share of the actual upstream allocation (default 60 uncached search/page requests per rolling 24 hours per process). Maintain a shared cache/rate limiter before expanding replicas; counters reset on process restart. Monitor quota in Google Cloud.
3. Arrange a direct, fixed-fee sponsorship with a real approved advertiser. Configure Railway's **PAKSAP_REELS_SPONSOR** to a JSON object containing name, headline, description, cta, and HTTPS url (limits in src/services/reelsSponsor.ts). Remove the variable to stop the placement. The sponsor card appears separately after advancing through five distinct native videos, at most once per viewing session with a subsequent organic reel available. Only worldwide promotion opt-in and Everyone reel viewing privacy are eligible. No placement appears in a personal library, restricted feed, or external Discover. Users can immediately skip it.
4. There is no ad SDK, forced viewing, user targeting, tracking pixel, payment processor or fabricated income. Sponsors pay Paksap directly under an agreed contract. The external advertiser link sends no referrer. Do not post unauthorized content or conflate embedded-video creator revenue with Paksap revenue. Obtain permission and appropriate privacy/advertising review before any additional paid network integration or measurement.
5. Check /api/health capability flags, and run npm run lint, npm test, npm run build, npm run test:social. Use current signed Android and Windows packages for the isolated live Shorts browser. Validate external video playback and sponsor CTA on actual devices with valid configuration.

Official policies:
- https://developers.google.com/youtube/terms/developer-policies
- https://developers.google.com/youtube/terms/required-minimum-functionality
- https://developers.google.com/youtube/v3/docs/search/list
