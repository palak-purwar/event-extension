(function (global) {
  const MARKUP = `
    <header class="toolbar">
      <div class="toolbar-left">
        <h1>GA &amp; MOE Event Inspector</h1>
        <span id="status" class="status">Connecting…</span>
      </div>
      <div class="toolbar-right">
        <input id="search" type="search" placeholder="Search events…" aria-label="Search events" />
        <div class="filters" role="group" aria-label="Source filters">
          <label><input type="checkbox" data-source="GTM / dataLayer" checked /> GTM</label>
          <label><input type="checkbox" data-source="GA4 / gtag" checked /> GA4</label>
          <label><input type="checkbox" data-source="MoEngage" checked /> MoEngage</label>
          <label><input type="checkbox" data-source="MoEngage / user" /> MOE User</label>
          <label><input type="checkbox" data-trigger="interaction" checked /> Clicks</label>
          <label><input type="checkbox" data-trigger="pageview" checked /> Page views</label>
        </div>
        <label class="toggle"><input id="pause" type="checkbox" /> Pause</label>
        <button id="clear" type="button">Clear</button>
        <button id="export" type="button">Export JSON</button>
      </div>
    </header>
    <main class="layout">
      <section class="event-list-wrap">
        <div id="empty" class="empty hidden">
          <p>No events captured yet.</p>
          <p class="hint">Navigate a page with GA4, GTM, or MoEngage to see live events here.</p>
        </div>
        <ul id="event-list" class="event-list" aria-live="polite"></ul>
      </section>
      <aside class="detail-pane">
        <div class="detail-header">
          <h2>Event detail</h2>
          <button id="copy-json" type="button" disabled>Copy JSON</button>
        </div>
        <pre id="detail" class="detail">Select an event to inspect its payload.</pre>
      </aside>
    </main>
  `;

  function scopePanelCss(raw) {
    return raw
      .replace(/:root/g, ".gmi-panel-root")
      .replace(/html,\s*body/g, ".gmi-panel-root")
      .replace(/^body\s*\{/m, ".gmi-panel-root {");
  }

  async function loadPanelStyles(styleEl) {
    if (!styleEl) return;
    const href = chrome.runtime.getURL("panel/panel.css");
    try {
      const res = await fetch(href);
      if (res.ok) styleEl.textContent = scopePanelCss(await res.text());
    } catch {
      styleEl.textContent = `
        .gmi-panel-root { display: flex; flex-direction: column; height: 100%; background: #0f1117; color: #e8ecf1; font: 12px/1.4 monospace; }
        .gmi-panel-root .layout { display: grid; grid-template-columns: 1fr 1fr; flex: 1; min-height: 0; }
        .gmi-panel-root .event-list-wrap, .gmi-panel-root .detail { overflow: auto; }
      `;
    }
  }

  function mountInspectorPanel(container, options = {}) {
    const tabId = options.tabId;
    const portName = options.portName || "inspector-panel";
    const injectMarkup = options.injectMarkup === true;
    const styleEl = options.styleEl || null;

    if (injectMarkup) {
      container.classList.add("gmi-panel-root");
      container.innerHTML = MARKUP;
      loadPanelStyles(styleEl);
    } else {
      container.classList.add("gmi-panel-root");
    }

    const state = {
      events: [],
      selectedId: null,
      paused: false,
      search: "",
      sources: new Set(["GTM / dataLayer", "GA4 / gtag", "MoEngage"]),
      triggers: new Set(["interaction", "pageview"]),
      portConnected: false,
    };

    const els = {
      status: container.querySelector("#status"),
      search: container.querySelector("#search"),
      pause: container.querySelector("#pause"),
      clear: container.querySelector("#clear"),
      export: container.querySelector("#export"),
      copyJson: container.querySelector("#copy-json"),
      empty: container.querySelector("#empty"),
      list: container.querySelector("#event-list"),
      detail: container.querySelector("#detail"),
      filters: container.querySelectorAll(".filters input[type='checkbox']"),
    };

    let port = null;
    let disconnectHandler = null;
    const cleanups = [];

    function handlePortMessage(message) {
      if (message.type === "history") {
        state.events = (message.events || []).slice();
        render();
        if (message.selectEvent) applyEventSelection(message.selectEvent);
        setStatus("live", `${state.events.length} events`);
        return;
      }
      if (message.type === "select-event") {
        applyEventSelection(message);
        return;
      }
      if (message.type === "event") {
        if (!state.paused) {
          state.events.push(message.event);
          render(message.event.id);
          setStatus("live", `${state.events.length} events`);
        }
        return;
      }
      if (message.type === "cleared") {
        state.events = [];
        state.selectedId = null;
        render();
        setStatus("live", "0 events");
      }
    }

    function onDisconnect() {
      state.portConnected = false;
      port = null;
      setStatus("", "Disconnected — reopen panel or click Clear");
    }

    function connectPort() {
      if (!tabId) {
        setStatus("", "Missing tab id");
        return false;
      }

      if (port) {
        try {
          port.onMessage.removeListener(handlePortMessage);
          if (disconnectHandler) port.onDisconnect.removeListener(disconnectHandler);
          port.disconnect();
        } catch {
          /* ignore */
        }
        port = null;
        disconnectHandler = null;
      }

      if (chrome.runtime.lastError) {
        void chrome.runtime.lastError;
      }

      try {
        port = chrome.runtime.connect({ name: portName });
      } catch {
        state.portConnected = false;
        setStatus("", "Extension unavailable — reload extension");
        return false;
      }

      if (chrome.runtime.lastError || !port) {
        state.portConnected = false;
        setStatus("", "Extension unavailable — reload extension");
        port = null;
        return false;
      }

      state.portConnected = true;
      disconnectHandler = onDisconnect;
      port.onMessage.addListener(handlePortMessage);
      port.onDisconnect.addListener(disconnectHandler);

      try {
        port.postMessage({ type: "init", tabId });
        setStatus("live", "Connecting…");
      } catch {
        state.portConnected = false;
        port = null;
        disconnectHandler = null;
        return false;
      }

      return true;
    }

    function safePostMessage(message) {
      if (!port || !state.portConnected) connectPort();
      if (!port) return false;
      try {
        port.postMessage(message);
        return true;
      } catch {
        state.portConnected = false;
        port = null;
        if (!connectPort()) return false;
        try {
          port.postMessage(message);
          return true;
        } catch {
          return false;
        }
      }
    }

    function setStatus(liveClass, text) {
      if (!els.status) return;
      els.status.className = liveClass ? `status ${liveClass}` : "status";
      els.status.textContent = text;
    }

    function eventMatchesSourceFilter(source) {
      if (state.sources.has(source)) return true;
      if (state.sources.has("MoEngage") && source === "MoEngage") return true;
      if (state.sources.has("MoEngage / user") && source === "MoEngage / user") return true;
      if (state.sources.has("GTM / dataLayer") && source.startsWith("GTM")) return true;
      if (state.sources.has("GA4 / gtag") && (source.startsWith("GA4") || source.startsWith("GA /"))) return true;
      return false;
    }

    function classifyEventTrigger(event) {
      const kind = String(event.kind || "").toLowerCase();
      const p = event.payload || {};
      const name = displayEventName(event).toLowerCase();
      const method = String(p.method || "").toLowerCase();

      if (p.via === "MOE_AUTOMATED_EVENTS") return "automated";
      if (/session_start|session_end|moe_web_|user_engagement|sdk-detected/i.test(name)) return "automated";

      if (
        kind === "track_page_view" ||
        kind === "trackpageview" ||
        method === "track_page_view" ||
        method === "trackpageview" ||
        /^(page_view|screen_view|pageview|screenview)$/.test(name) ||
        /page_?view|screen_?view|virtual_?page|_page_view|_pageview|page_visit|landing_|_visit$|_landed$|_loaded$/.test(name)
      ) {
        return "pageview";
      }

      return "interaction";
    }

    function getVisibleEvents() {
      return state.events.filter((event) => {
        if (!eventMatchesSourceFilter(event.source)) return false;
        const trigger = classifyEventTrigger(event);
        if (trigger === "automated") return false;
        if (!state.triggers.has(trigger)) return false;
        if (!state.search) return true;
        const haystack = `${event.source} ${event.kind} ${JSON.stringify(event.payload)}`.toLowerCase();
        return haystack.includes(state.search);
      });
    }

    function sourceMatchesShort(fullSource, shortTag) {
      if (!shortTag) return true;
      if (shortTag === "MOE") return fullSource.startsWith("MoEngage");
      if (shortTag === "GA4" || shortTag === "GA") {
        return fullSource.startsWith("GA4") || fullSource.startsWith("GA /");
      }
      if (shortTag === "GTM") return fullSource.startsWith("GTM");
      if (shortTag === "NET") return fullSource.includes("network");
      return fullSource.includes(shortTag);
    }

    function resolveEvent(selection) {
      const eventIds = selection.eventIds || [];
      for (const id of eventIds) {
        const found = state.events.find((event) => event.id === id);
        if (found) return found;
      }

      const nameLower = String(selection.eventName || "").toLowerCase();
      if (!nameLower) return null;

      const matches = state.events.filter((event) => {
        if (displayEventName(event).toLowerCase() !== nameLower) return false;
        return sourceMatchesShort(event.source, selection.eventSource);
      });

      return matches.length > 0 ? matches[matches.length - 1] : null;
    }

    function applyEventSelection(selection) {
      const event = resolveEvent(selection);
      if (!event) return false;

      state.paused = false;
      state.search = "";
      if (els.search) els.search.value = "";

      const trigger = classifyEventTrigger(event);
      if (trigger !== "automated") state.triggers.add(trigger);

      state.selectedId = event.id;
      renderDetail(event);
      render(event.id);

      requestAnimationFrame(() => {
        els.list?.querySelector(".event-item.selected")?.scrollIntoView({ block: "nearest" });
      });

      return true;
    }

    function badgeClass(source) {
      if (source.startsWith("GTM")) return "gtm";
      if (source.startsWith("GA4") || source.startsWith("GA /")) return "ga4";
      if (source === "MoEngage / user") return "moe-user";
      return "moe";
    }

    function formatTime(timestamp) {
      return new Date(timestamp).toLocaleTimeString(undefined, {
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        fractionalSecondDigits: 3,
      });
    }

    function displayEventName(event) {
      const kind = event.kind || "";
      const p = event.payload || {};
      const moeMethods = new Set([
        "track_event", "track", "trackEvent", "track_page_view", "trackPageView", "moe_events", "moeEvents",
      ]);

      if (event.source?.startsWith("MoEngage") || moeMethods.has(kind)) {
        if (event.source === "MoEngage / user") {
          const value = Array.isArray(p.args) ? p.args.map(String).join(", ") : "";
          return value ? `${kind} → ${value}` : kind;
        }
        if (typeof p.eventName === "string") return p.eventName;
        if (typeof p.via === "string" && p.via === "network" && kind) return kind;
        if (Array.isArray(p.args) && typeof p.args[0] === "string") return p.args[0];
        if (Array.isArray(p.args) && p.args[0] && typeof p.args[0] === "object") {
          return p.args[0].event_name || p.args[0].eventName || p.args[0].name || kind;
        }
      }

      if (typeof p.name === "string" && p.name) return p.name;
      if (typeof p.event === "string" && p.event) return p.event;
      return kind;
    }

    function previewPayload(payload) {
      try {
        const text = JSON.stringify(payload);
        return text.length > 120 ? `${text.slice(0, 120)}…` : text;
      } catch {
        return String(payload);
      }
    }

    function render(selectId) {
      const visible = getVisibleEvents();
      els.empty?.classList.toggle("hidden", visible.length > 0);
      if (els.list) els.list.innerHTML = "";

      for (const event of visible.slice().reverse()) {
        const item = document.createElement("li");
        item.className = "event-item";
        if (event.id === state.selectedId) item.classList.add("selected");

        item.innerHTML = `
          <span class="event-time">${formatTime(event.timestamp)}</span>
          <span class="badge ${badgeClass(event.source)}">${event.source.replace(" / ", " ")}</span>
          <div class="event-main">
            <div class="event-kind">${escapeHtml(displayEventName(event))}</div>
            <div class="event-preview">${escapeHtml(previewPayload(event.payload))}</div>
          </div>
        `;

        item.addEventListener("click", () => {
          state.selectedId = event.id;
          renderDetail(event);
          render();
        });

        els.list?.appendChild(item);
      }

      if (selectId) {
        state.selectedId = selectId;
        const selected = state.events.find((event) => event.id === selectId);
        if (selected) renderDetail(selected);
      }
    }

    function renderDetail(event) {
      if (els.detail) els.detail.textContent = JSON.stringify(event, null, 2);
      if (els.copyJson) els.copyJson.disabled = false;
    }

    function escapeHtml(value) {
      return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
    }

    function bind(el, type, handler) {
      if (!el) return;
      el.addEventListener(type, handler);
      cleanups.push(() => el.removeEventListener(type, handler));
    }

    bind(els.search, "input", () => {
      state.search = els.search.value.trim().toLowerCase();
      render();
    });

    bind(els.pause, "change", () => {
      state.paused = els.pause.checked;
      setStatus(state.paused ? "" : "live", state.paused ? "Paused" : `${state.events.length} events`);
    });

    bind(els.clear, "click", () => {
      safePostMessage({ type: "clear", tabId });
    });

    bind(els.export, "click", () => {
      const blob = new Blob([JSON.stringify(getVisibleEvents(), null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `ga-moe-events-tab-${tabId}-${Date.now()}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    });

    bind(els.copyJson, "click", async () => {
      const selected = state.events.find((event) => event.id === state.selectedId);
      if (!selected) return;
      await navigator.clipboard.writeText(JSON.stringify(selected, null, 2));
      els.copyJson.textContent = "Copied!";
      setTimeout(() => {
        els.copyJson.textContent = "Copy JSON";
      }, 1200);
    });

    for (const input of els.filters) {
      bind(input, "change", () => {
        if (input.dataset.source) {
          if (input.checked) state.sources.add(input.dataset.source);
          else state.sources.delete(input.dataset.source);
        }
        if (input.dataset.trigger) {
          if (input.checked) state.triggers.add(input.dataset.trigger);
          else state.triggers.delete(input.dataset.trigger);
        }
        render();
      });
    }

    connectPort();

    const onVisible = () => {
      if (document.visibilityState === "visible" && !state.portConnected) connectPort();
    };
    document.addEventListener("visibilitychange", onVisible);
    cleanups.push(() => document.removeEventListener("visibilitychange", onVisible));

    render();

    return {
      destroy() {
        for (const fn of cleanups) fn();
        cleanups.length = 0;
        if (port) {
          try {
            port.onMessage.removeListener(handlePortMessage);
            if (disconnectHandler) port.onDisconnect.removeListener(disconnectHandler);
            port.disconnect();
          } catch {
            /* ignore */
          }
          port = null;
          disconnectHandler = null;
        }
      },
      applyEventSelection,
      reconnect: connectPort,
      isConnected: () => state.portConnected,
    };
  }

  global.__GMI_PANEL__ = { mountInspectorPanel, loadPanelStyles, scopePanelCss };
})(globalThis);
