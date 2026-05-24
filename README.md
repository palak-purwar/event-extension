# GA & MOE Event Inspector

**Version 2.0.0**

A Chrome Extension (Manifest V3) developer tool that intercepts and displays **Google Analytics (GA4 / GTM dataLayer)** and **MoEngage** events fired on any webpage in real time.

## On-page inspector (hover-only UI)

Click the extension icon → **Turn on Inspector**.

### When active, you'll see:
- **Blue border** around the page + **colored top stripe**
- A small **pill at the top**: `GA & MOE Inspector` with a pulsing green dot
- **Nothing else** until you hover a CTA

### On hover (only on the element):
- Blue **ring** around the button/link
- **Tooltip** anchored to that CTA showing event names (GTM / GA4 / MoEngage)
- No sidebar, no badge clutter — info appears only where you hover

### Probe mode
Click **Probe** in the top pill (or enable in popup) → click a CTA to capture events that have no HTML tags. Click an event in the probe list to open the **full inspector** (filters, Clear, Export). If DevTools → **GA & MOE** is already open, the event is selected there instead of opening the page dock.

## Testing locally

See [test/README.md](test/README.md) and open `http://localhost:8765/test-page.html` after running:

```bash
python3 -m http.server 8765 --directory test
```

## Features

- **On-page hover UI** — event tooltips appear only on the CTA you hover
- **Active page indicator** — border + top pill so you know inspector is on
- **Click probe** — capture GTM/MoEngage events with no static HTML tags
- **Real-time interception** of:
  - GTM `dataLayer.push()` calls
  - GA4 `gtag('event', …)` and related commands
  - MoEngage SDK methods (`track_event`, `track`, user attributes, etc.)
- **DevTools panel** — open Chrome DevTools → **GA & MOE** tab
- **Page dock** — click a probed event to open the same inspector docked at the bottom of the page (when DevTools is not open)
- **Source filters** — toggle GTM, GA4, and MoEngage independently
- **Search** — filter events by name or payload
- **Pause / Clear / Export** — control the event stream and download JSON
- **Event detail pane** — inspect full payloads and copy JSON

## Installation (unpacked)

1. Open Chrome and go to `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked**
4. Select this folder: `Event Extension`
5. Open any webpage, then open **DevTools** (F12 or Cmd+Option+I)
6. Click the **GA & MOE** panel tab

## How it works

```
Page (MAIN world)          Content bridge           Background              DevTools panel
─────────────────          ──────────────           ──────────              ──────────────
inject.js hooks            bridge.js listens        Stores events           panel.js renders
dataLayer / gtag /         for CustomEvent and      per tab, streams        live event list
MoEngage                   forwards via             to connected            with filters
                           chrome.runtime           devtools ports
```

- **`content/inject.js`** runs in the page's MAIN world at `document_start` so it can wrap native APIs before analytics SDKs initialize.
- **`content/bridge.js`** runs in the isolated content-script world and relays captured events to the service worker.
- **`background.js`** buffers up to 500 events per tab and broadcasts to the DevTools panel.
- **`devtools/` + `panel/`** provide the inspector UI inside Chrome DevTools.

## Intercepted APIs

| Source | What is hooked |
|--------|----------------|
| GTM / dataLayer | `window.dataLayer.push()` — including existing queue on load |
| GA4 / gtag | `window.gtag()` — `event`, `config`, `set`, `consent` |
| MoEngage | `Moengage`, `MoEngage`, `moe`, `_moe` — `track_event`, `track`, user attribute setters, etc. |

## Tips

- Reload the page after installing the extension so hooks attach before SDKs load.
- Use **Pause** to freeze the list while inspecting a specific burst of events.
- Events from iframes are captured when the host permissions allow content scripts in those frames.

## Project structure

```
├── manifest.json
├── background.js
├── content/
│   ├── inject.js      # Page-context hooks
│   └── bridge.js      # Message relay
├── devtools/
│   ├── devtools.html
│   └── devtools.js
├── panel/
│   ├── panel.html / panel.js   # DevTools UI
│   ├── inspector.html          # Side panel / dock UI shell
│   └── panel-ui.js             # Shared inspector logic
├── popup/                      # Extension popup (toggle overlay)
├── content/
│   ├── overlay.js              # On-page hover + probe + dock
│   └── dock-panel.css          # Page dock chrome styles
└── icons/
```

## License

MIT
