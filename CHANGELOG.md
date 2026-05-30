# Changelog

All notable changes to **GA & MOE Event Inspector** are documented here.

## [2.2.0] — 2026-05-21

Universal multi-vendor event capture.

### Added
- Pluggable hook registry (`content/hooks/`) for SDK and network interception
- SDK hooks: Segment, Amplitude, Mixpanel, PostHog, Meta Pixel, Adobe Launch, RudderStack, Snowplow, Heap, TikTok, Pinterest, LinkedIn, Hotjar
- Network parsers for major vendor endpoints plus generic **Other / network** fallback
- Auto-heuristic wrapping for custom globals (`Custom / {name}`) with `track`, `capture`, or `logEvent`
- New source filters and badge colors in DevTools / dock inspector

## [2.1.13] — 2026-05-21

Probe panel reliability and CSV test suite.

### Added
- **Test Suite** tab in popup with CSV expectations upload, session runner, and HTML report
- Event matcher (`panel/event-match.js`) for pass/fail validation against captured events

### Fixed
- Probe session events no longer reset when re-arming on hover or click
- Relay duplicate ingestion and legitimate repeat commerce events (e.g. multi-add to cart)
- Occurrence bucketing merges MOE + GTM rows for the same fire while keeping separate product adds
- Probe panel lists newest events first

## [2.0.0] — 2026-05-24

First versioned release.

### Added
- On-page **hover inspector** with CTA tooltips and draggable/hideable top bar
- **Probe mode** — click CTAs to capture fired GTM / GA4 / MoEngage events
- Probe results anchored to the clicked element; last-probe banner fallback
- **Docked page inspector** (bottom half of viewport) with full filters, Clear, Export
- Shared **panel UI** (`panel-ui.js`) used by DevTools, side panel, and page dock
- Click probe event → open inspector with that event selected
- DevTools-first flow: uses GA & MOE DevTools tab when already open
- MOE page-view detection improvements and multi-source event badges

### Fixed
- Probe tooltip persisting over the inspector when dock opens
- Chrome blocking extension pages in iframes (inline panel UI instead)
- Event list desync from shared array reference between background and panel
- Stale dock panel connections after reconnect

### Technical
- Manifest V3, Chrome extension service worker event buffer (500 events/tab)
- Content scripts: inject (MAIN), bridge, overlay, gtm-parser
- DevTools panel + optional side panel inspector
