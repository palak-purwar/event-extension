(function () {
  if (!globalThis.__GMI__?.guardScript("overlay")) return;

  const PROBE_WINDOW_MS = 6000;

const INTERNAL_EVENTS = new Set([
  "gtm.js",
  "gtm.dom",
  "gtm.load",
  "gtm.init",
  "gtm.historyChange",
  "gtm.scroll",
  "sdk-detected",
  "gtag-config",
  "gtag-set",
  "gtag-consent",
  "gtag-js",
  "push",
  "config",
  "set",
  "consent",
]);

const MOE_METHOD_KINDS = new Set([
  "track_event", "track", "trackEvent", "track_page_view", "trackPageView", "moe_events", "moeEvents",
]);

const MOE_USER_METHODS = new Set([
  "add_user_attribute", "add_unique_user_attribute", "setUserAttribute",
  "add_first_name", "setFirstName", "add_last_name", "setLastName",
  "add_email", "setEmailId", "add_mobile", "setMobileNumber",
  "add_user_name", "setUserName", "add_gender", "setGender",
  "add_birthday", "setBirthDate", "setAlias", "destroy_session", "logoutUser",
  "identifyUser", "update_unique_user_id", "updateUniqueUserId",
]);

const GA4_NOISE_KINDS = new Set([
  "config", "set", "consent", "js", "gtag-config", "gtag-set", "gtag-consent", "gtag-js", "push",
]);
const RELAY_EVENT = "__ga_moe_inspector_relay__";
const GTM_RULES_RELAY = "__ga_moe_gtm_rules_relay__";

const CTA_SELECTOR = [
  "button",
  "a[href]",
  'input[type="submit"]',
  'input[type="button"]',
  '[role="button"]',
  '[role="link"]',
  "[onclick]",
  "[data-gtm-event]",
  "[data-gtm-click]",
  "[data-track]",
  "[data-track-event]",
  "[data-analytics]",
  "[data-event]",
  "[data-moe-event]",
  "[data-gtag-event]",
  "summary",
  "label[for]",
].join(",");

const state = {
  active: false,
  probeMode: false,
  elements: [],
  gtmRules: [],
  hoverTarget: null,
  probeTarget: null,
  probeEvents: [],
  probeTimer: null,
  probeLabel: "",
  frameUrl: location.href,
  probeArmedAt: 0,
  probeStartUrl: "",
  probeNavigated: false,
  barHidden: false,
  barPos: null,
  lastProbeAnchor: null,
  lastPersisted: { active: null, probeMode: null },
};

let host = null;
let shadow = null;
let ui = {};
let domObserver = null;
let mouseMoveRaf = 0;

let dockHost = null;
let dockShadow = null;
let dockUi = {};
let dockLayoutStyle = null;

const dockState = {
  open: false,
  heightRatio: 0.5,
  tabId: null,
  panelController: null,
};

function init() {
  if (host) return;

  host = document.createElement("div");
  host.id = "ga-moe-inspector-root";
  shadow = host.attachShadow({ mode: "closed" });

  const style = document.createElement("style");
  style.id = "gmi-styles";
  shadow.appendChild(style);

  const root = document.createElement("div");
  root.className = "gmi-root";
  root.innerHTML = `
    <div class="gmi-bar hidden" id="bar">
      <button type="button" class="gmi-bar-drag" id="bar-drag" title="Drag to move">⠿</button>
      <div class="gmi-bar-left">
        <span class="gmi-pulse"></span>
        <span class="gmi-bar-title">GA &amp; MOE</span>
        <span class="gmi-bar-hint" id="bar-hint">Hover CTAs to preview events</span>
        <span class="gmi-bar-frame hidden" id="bar-frame"></span>
      </div>
      <div class="gmi-bar-actions">
        <button type="button" id="btn-probe" title="Click CTAs to capture fired events">Probe</button>
        <button type="button" id="btn-minimize" title="Hide bar">−</button>
        <button type="button" id="btn-close" title="Turn off inspector">Off</button>
      </div>
    </div>
    <button type="button" class="gmi-bar-pill hidden" id="bar-pill" data-action="show-bar" title="Show inspector">GA &amp; MOE</button>
    <div class="gmi-hover-ring hidden" id="hover-ring"></div>
    <div class="gmi-tooltip hidden" id="tooltip"></div>
    <div class="gmi-toast hidden" id="toast"></div>
    <div class="gmi-probe-banner hidden" id="probe-banner"></div>
  `;
  shadow.appendChild(root);

  ui = {
    root,
    bar: root.querySelector("#bar"),
    hoverRing: root.querySelector("#hover-ring"),
    tooltip: root.querySelector("#tooltip"),
    toast: root.querySelector("#toast"),
    btnProbe: root.querySelector("#btn-probe"),
    btnMinimize: root.querySelector("#btn-minimize"),
    btnClose: root.querySelector("#btn-close"),
    barDrag: root.querySelector("#bar-drag"),
    barPill: root.querySelector("#bar-pill"),
    barHint: root.querySelector("#bar-hint"),
    barFrame: root.querySelector("#bar-frame"),
    probeBanner: root.querySelector("#probe-banner"),
    style,
  };

  ui.btnClose.addEventListener("click", () => setActive(false));
  ui.btnMinimize.addEventListener("click", () => setBarHidden(true));
  ui.btnProbe.addEventListener("click", () => setProbeMode(!state.probeMode));
  initBarDrag();
  loadBarState();

  document.addEventListener("scroll", onLayoutChange, true);
  window.addEventListener("resize", onLayoutChange);
  document.addEventListener("mousemove", onDocumentMouseMove, true);
  document.addEventListener("pointerdown", onProbeArm, true);
  document.addEventListener("click", onDocumentClick, true);
  document.addEventListener(RELAY_EVENT, onTrackedEvent, true);
  document.addEventListener(GTM_RULES_RELAY, onGtmRules, true);
  window.addEventListener("pagehide", onPageHide, true);

  document.documentElement.appendChild(host);
  ui.style.textContent = fallbackStyles();
  loadStyles();

  shadow.addEventListener("click", onShadowClick, true);

  syncFromBackground();
  updateFrameBadge();
  restoreLastProbeBanner();
}

function updateFrameBadge() {
  if (window.self === window.top) {
    ui.barFrame.classList.add("hidden");
    return;
  }
  ui.barFrame.classList.remove("hidden");
  ui.barFrame.textContent = "iframe";
}

function onGtmRules(event) {
  state.gtmRules = event.detail?.rules || [];
}

function syncFromBackground() {
  globalThis.__GMI__.sendMessage({ type: "get-overlay-sync" }, (resp) => {
    if (chrome.runtime.lastError || !resp) return;
    if (resp.active) setActive(true, { remote: true });
    if (resp.probeMode) setProbeMode(true, { remote: true });
  });
}

function matchGtmRules(el) {
  const text = (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ");
  const href = el.getAttribute("href") || "";
  const events = [];

  for (const rule of state.gtmRules) {
    if (rule.loose) continue;
    let hit = false;
    if (rule.clickId && el.id === rule.clickId) hit = true;
    if (rule.clickClasses && [...el.classList].some((c) => c.includes(rule.clickClasses) || rule.clickClasses.includes(c))) hit = true;
    if (rule.clickText && text && text.toLowerCase().includes(String(rule.clickText).toLowerCase())) hit = true;
    if (rule.clickUrl && href && href.includes(rule.clickUrl)) hit = true;
    if (rule.selector) {
      try {
        if (el.matches(rule.selector)) hit = true;
      } catch {
        /* ignore */
      }
    }
    if (hit) {
      events.push({
        source: "GTM / predicted",
        kind: rule.eventName,
        type: "predicted",
        detail: { containerId: rule.containerId },
      });
    }
  }
  return events;
}

function getAllEventsForElement(el) {
  const staticEvents = extractStaticEvents(el);
  const predictedEvents = matchGtmRules(el);
  const probedEvents = getStoredProbeEvents(el);
  return mergeEventLists(staticEvents, predictedEvents, probedEvents);
}

async function loadStyles() {
  const href = chrome.runtime.getURL("content/overlay-shadow.css");
  try {
    const res = await fetch(href);
    if (res.ok) {
      ui.style.textContent = await res.text();
      return;
    }
  } catch {
    /* use fallback */
  }
}

function fallbackStyles() {
  return [
    ".gmi-root,.gmi-root *{box-sizing:border-box}",
    ".gmi-root{color:#e8ecf1;font-family:system-ui,sans-serif}",
    ".gmi-root button{font:inherit;color:inherit;background:#1a1f28;border:1px solid #3d4654}",
    ".gmi-bar{pointer-events:auto;position:fixed;top:10px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:8px;padding:7px 10px;background:#12151c;border:1px solid #4285f4;border-radius:999px;box-shadow:0 4px 24px rgba(0,0,0,.45)}",
    ".gmi-bar-left{display:flex;align-items:center;gap:8px;min-width:0}",
    ".gmi-pulse{width:8px;height:8px;border-radius:50%;background:#81c995}",
    ".gmi-bar-title{font-size:12px;font-weight:700;color:#f3f4f6;white-space:nowrap}",
    ".gmi-bar-hint{font-size:11px;color:#9aa4b2;white-space:nowrap;max-width:280px;overflow:hidden;text-overflow:ellipsis}",
    ".gmi-bar-actions{display:flex;gap:6px;flex-shrink:0}",
    ".gmi-bar-actions button,.gmi-bar-drag,.gmi-bar-pill,.gmi-probe-event-btn,.gmi-probe-dismiss{cursor:pointer}",
    ".gmi-bar-actions button{border-radius:999px;padding:5px 12px;font-size:11px;font-weight:600}",
    ".gmi-bar-actions button.active{background:#1a2744;border-color:#4285f4;color:#8ab4ff}",
    ".gmi-bar-drag{background:transparent;border:none;color:#9aa4b2;padding:4px 6px}",
    ".gmi-bar-pill{pointer-events:auto;position:fixed;bottom:16px;left:16px;z-index:2147483647;background:#12151c;border:1px solid #4285f4;color:#8ab4ff;border-radius:999px;padding:8px 14px;font-size:11px;font-weight:700}",
    ".gmi-hover-ring{position:absolute;border:2px solid #4285f4;background:rgba(66,133,244,.12);border-radius:6px;pointer-events:none}",
    ".gmi-tooltip{position:absolute;pointer-events:none;min-width:240px;max-width:360px;padding:10px 12px;background:#12151c;border:1px solid #3d4654;border-radius:10px;box-shadow:0 12px 36px rgba(0,0,0,.6);color:#e8ecf1;overflow:hidden}",
    ".gmi-tooltip.gmi-tooltip-probe{pointer-events:auto;border-color:#4285f4}",
    ".gmi-tooltip-head,.gmi-probe-banner-head{background:#1a1f28;border:1px solid #2b3240;border-radius:8px;padding:8px 10px;margin-bottom:8px}",
    ".gmi-tooltip-title-row{display:flex;align-items:center;gap:6px;min-width:0}",
    ".gmi-tooltip-title{font-size:12px;font-weight:700;color:#f3f4f6;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".gmi-probe-banner-title{font-size:12px;font-weight:700;color:#f3f4f6;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".gmi-probe-route-compact{margin-top:4px;padding:4px 8px;background:#1f2430;border:1px solid #3d4654;border-radius:6px;font-family:ui-monospace,monospace;font-size:9px;color:#8ab4ff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".gmi-tooltip-events,.gmi-probe-banner-body{display:flex;flex-direction:column;gap:6px}",
    ".gmi-tooltip-row,.gmi-probe-row{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;color:#c9d1d9}",
    ".gmi-probe-row{padding:6px 8px;background:#1a1f28;border:1px solid #2b3240;border-radius:8px}",
    ".gmi-probe-name{font-weight:600;font-size:12px;color:#f3f4f6;word-break:break-word}",
    ".gmi-probe-event-btn{width:100%;text-align:left;cursor:pointer;pointer-events:auto;font:inherit;color:inherit}",
    ".gmi-probe-event-btn:hover{background:#1f2a3d;border-color:#4285f4}",
    ".gmi-probe-tags{display:flex;flex-wrap:wrap;gap:4px;justify-content:flex-end}",
    ".gmi-tag{font-size:9px;padding:2px 6px;border-radius:999px;font-weight:700;text-transform:uppercase;flex-shrink:0}",
    ".gmi-tag.gtm{background:rgba(52,168,83,.22);color:#81c995}",
    ".gmi-tag.ga4{background:rgba(66,133,244,.22);color:#8ab4ff}",
    ".gmi-tag.moe{background:rgba(255,107,53,.22);color:#ffb899}",
    ".gmi-tooltip-empty{font-size:11px;color:#9aa4b2;font-style:italic}",
    ".gmi-probe-banner{pointer-events:auto;position:fixed;bottom:16px;right:16px;width:min(92vw,340px);max-height:min(50vh,360px);padding:10px 12px;background:#12151c;border:1px solid #4285f4;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.55);color:#e8ecf1;z-index:2147483647;overflow:hidden;display:flex;flex-direction:column}",
    ".gmi-probe-banner-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-shrink:0}",
    ".gmi-probe-banner-head-text{min-width:0;flex:1}",
    ".gmi-probe-dismiss{background:transparent;border:none;color:#9aa4b2;font-size:18px;line-height:1;padding:0 2px}",
    ".gmi-probe-banner-body{overflow-y:auto;min-height:0;flex:1}",
    ".gmi-toast{position:absolute;pointer-events:none;padding:6px 10px;background:#1a472a;border:1px solid #34a853;border-radius:8px;font-size:11px;font-weight:600;color:#81c995}",
    ".hidden{display:none!important}",
  ].join("");
}

function setActive(active, { remote = false } = {}) {
  if (state.active === active && remote) return;

  state.active = active;
  if (!host) init();

  if (!globalThis.__GMI__.isRuntimeValid()) {
    showRuntimeInvalidated();
    return;
  }

  document.documentElement.classList.toggle("gmi-inspector-active", active);
  ui.bar.classList.toggle("hidden", !active || state.barHidden);
  ui.barPill?.classList.toggle("hidden", !active || !state.barHidden);

  if (active) {
    applyBarPosition();
    ui.barHint.textContent = state.gtmRules.length
      ? "Hover CTAs — GTM rules loaded"
      : "Hover CTAs — loading GTM rules…";
    startDomObserver();
  } else {
    setProbeMode(false, { remote: true });
    hideHover({ force: true });
    hideToast();
    stopDomObserver();
  }

  if (!remote) persistTabState();
}

function setProbeMode(on, { remote = false } = {}) {
  if (state.probeMode === on && remote) return;

  state.probeMode = on;
  if (!host) return;

  ui.btnProbe.classList.toggle("active", on);
  document.documentElement.classList.toggle("gmi-probe-mode", on);
  ui.barHint.textContent = on
    ? "Click any element — works on links & navigation CTAs"
    : state.gtmRules.length
      ? "Hover CTAs — events shown without clicking"
      : "Hover buttons & CTAs to preview events";

  if (!remote) persistTabState();
}

function persistTabState() {
  if (
    state.lastPersisted.active === state.active &&
    state.lastPersisted.probeMode === state.probeMode
  ) {
    return;
  }

  state.lastPersisted = { active: state.active, probeMode: state.probeMode };

  if (!globalThis.__GMI__.sendMessage({
    type: "register-overlay-state",
    active: state.active,
    probeMode: state.probeMode,
  })) {
    showRuntimeInvalidated();
  }
}

function truncateText(text, max = 44) {
  if (!text) return "";
  const clean = String(text).trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

function applyBarPosition() {
  if (!ui.bar) return;
  if (state.barPos?.left != null && state.barPos?.top != null) {
    ui.bar.style.left = `${state.barPos.left}px`;
    ui.bar.style.top = `${state.barPos.top}px`;
    ui.bar.style.transform = "none";
  } else {
    ui.bar.style.left = "50%";
    ui.bar.style.top = "10px";
    ui.bar.style.transform = "translateX(-50%)";
  }
}

function persistBarState() {
  chrome.storage.local.set({
    gmiBarState: {
      hidden: state.barHidden,
      top: state.barPos?.top ?? null,
      left: state.barPos?.left ?? null,
    },
  });
}

function loadBarState() {
  chrome.storage.local.get(["gmiBarState"], (data) => {
    if (chrome.runtime.lastError || !data.gmiBarState) return;
    const saved = data.gmiBarState;
    if (saved.top != null && saved.left != null) {
      state.barPos = { top: saved.top, left: saved.left };
    }
    if (saved.hidden) setBarHidden(true, { persist: false });
    applyBarPosition();
  });
}

function setBarHidden(hidden, { persist = true } = {}) {
  state.barHidden = hidden;
  if (!ui.bar) return;
  ui.bar.classList.toggle("hidden", hidden || !state.active);
  ui.barPill?.classList.toggle("hidden", !hidden || !state.active);
  if (persist) persistBarState();
}

function initBarDrag() {
  if (!ui.barDrag || !ui.bar) return;

  let dragging = false;
  let startX = 0;
  let startY = 0;
  let startLeft = 0;
  let startTop = 0;

  ui.barDrag.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    event.stopPropagation();
    dragging = true;
    ui.barDrag.setPointerCapture(event.pointerId);
    const rect = ui.bar.getBoundingClientRect();
    startX = event.clientX;
    startY = event.clientY;
    startLeft = rect.left;
    startTop = rect.top;
    ui.bar.style.transform = "none";
    ui.bar.style.left = `${startLeft}px`;
    ui.bar.style.top = `${startTop}px`;
    ui.bar.classList.add("gmi-bar-dragging");
  });

  ui.barDrag.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    const nextLeft = Math.max(8, Math.min(startLeft + dx, window.innerWidth - ui.bar.offsetWidth - 8));
    const nextTop = Math.max(8, Math.min(startTop + dy, window.innerHeight - ui.bar.offsetHeight - 8));
    ui.bar.style.left = `${nextLeft}px`;
    ui.bar.style.top = `${nextTop}px`;
  });

  const finishDrag = (event) => {
    if (!dragging) return;
    dragging = false;
    ui.bar.classList.remove("gmi-bar-dragging");
    try {
      ui.barDrag.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    const rect = ui.bar.getBoundingClientRect();
    state.barPos = { top: rect.top, left: rect.left };
    persistBarState();
  };

  ui.barDrag.addEventListener("pointerup", finishDrag);
  ui.barDrag.addEventListener("pointercancel", finishDrag);
}

function showRuntimeInvalidated() {
  if (!host) init();
  ui.bar.classList.remove("hidden");
  ui.barHint.textContent = "Extension updated — refresh this page (Cmd+Shift+R)";
  document.documentElement.classList.remove("gmi-inspector-active");
}

function startDomObserver() {
  if (domObserver) return;
  domObserver = new MutationObserver(() => {
    if (!state.active || !state.hoverTarget) return;
    clearTimeout(domObserver._timer);
    domObserver._timer = setTimeout(refreshHoverTarget, 1200);
  });
  domObserver.observe(document.body || document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "style", "hidden", "disabled"],
  });
}

function stopDomObserver() {
  if (!domObserver) return;
  domObserver.disconnect();
  clearTimeout(domObserver._timer);
  domObserver = null;
}

function refreshHoverTarget() {
  if (!state.active || !state.hoverTarget) return;
  if (!document.contains(state.hoverTarget)) {
    hideHover({ force: true });
    return;
  }
  showHover(state.hoverTarget);
}

function isDockOpen() {
  return dockState.open;
}

function dismissProbeUi() {
  if (state.probeTimer) {
    clearTimeout(state.probeTimer);
    state.probeTimer = null;
  }
  clearTimeout(showProbeBanner._timer);
  hideHover({ force: true });
  hideProbeBanner();
  ui.hoverRing?.classList.add("hidden");
  ui.toast?.classList.add("hidden");
}

function onDocumentMouseMove(event) {
  if (!state.active || isInspectorUi(event) || isDockOpen()) return;

  if (isProbeWindowActive() || isProbeResultTooltipActive()) {
    const anchor = state.probeTarget || state.lastProbeAnchor;
    if (anchor && document.contains(anchor)) {
      showProbeRing(anchor);
    }
    return;
  }

  const el = event.target instanceof Element ? findCtaElement(event.target) : null;
  if (el === state.hoverTarget) {
    scheduleTooltipPosition(el);
    return;
  }

  state.hoverTarget = el;
  if (el) showHover(el);
  else hideHover();
}

function scheduleTooltipPosition(el) {
  if (!el) return;
  if (mouseMoveRaf) return;
  mouseMoveRaf = requestAnimationFrame(() => {
    mouseMoveRaf = 0;
    positionTooltip(el);
  });
}

function extractMoeEventName(payload) {
  if (!payload) return null;
  if (typeof payload.eventName === "string") return payload.eventName;
  if (Array.isArray(payload.args) && payload.args[0] != null) {
    const first = payload.args[0];
    if (typeof first === "string") return first;
    if (typeof first === "object") {
      return first.event_name || first.eventName || first.name || first.event || null;
    }
  }
  return null;
}

function isMoeUserEvent(event) {
  const source = event.source || "";
  if (source === "MoEngage / user") return true;

  const p = event.detail || event.payload || {};
  if (p.category === "user") return true;

  const method = p.method || event.kind || "";
  return MOE_USER_METHODS.has(String(method).split(".").pop());
}

function eventDisplayName(event) {
  const kind = event.kind || "";
  const p = event.detail || event.payload || {};

  if (isMoeUserEvent(event)) {
    const value = Array.isArray(p.args) ? p.args.map(String).join(", ") : "";
    return value ? `${kind} → ${value}` : kind;
  }

  if (event.source?.startsWith("MoEngage") || MOE_METHOD_KINDS.has(kind)) {
    const moeName = extractMoeEventName(p) || (typeof p.eventName === "string" ? p.eventName : null);
    if (moeName) return moeName;
    if (kind === "track_page_view" || kind === "trackPageView") return "page_view";
  }

  if (kind && !INTERNAL_EVENTS.has(kind) && !MOE_METHOD_KINDS.has(kind)) return kind;

  if (typeof p.event === "string" && p.event) return p.event;
  if (typeof p.name === "string" && p.name) return p.name;
  if (typeof p.en === "string" && p.en) return p.en;
  if (Array.isArray(p.args) && p.args[0] && typeof p.args[0] === "string") return p.args[0];
  if (p["1"]) return String(p["1"]);
  if (p[1]) return String(p[1]);

  return kind || "unknown";
}

function urlsMatch(a, b) {
  if (!a || !b) return a === b;
  try {
    const ua = new URL(a, location.href);
    const ub = new URL(b, location.href);
    return ua.origin + ua.pathname === ub.origin + ub.pathname;
  } catch {
    return a === b;
  }
}

function getProbeContext() {
  return {
    armedAt: state.probeArmedAt,
    startUrl: state.probeStartUrl || state.frameUrl,
    navigated: state.probeNavigated,
  };
}

function isMoePageViewEvent(event) {
  const p = event.detail || event.payload || {};
  const name = eventDisplayName(event).toLowerCase();
  const kind = String(event.kind || "").toLowerCase();
  const method = String(p.method || "").toLowerCase();

  if (method === "track_page_view" || method === "trackpageview") return true;
  if (kind === "track_page_view" || kind === "trackpageview" || kind === "page_view") return true;
  if (/^(page_view|screen_view|pageview|screenview)$/.test(name)) return true;
  if (/page_?view|screen_?view|virtual_?page|_page_view|_pageview|page_visit|page_load|page_open|landing_|route_change|navigation|_visit$|_landed$|_loaded$/.test(name)) {
    return true;
  }
  if (event.source?.startsWith("MoEngage") && /view|page|visit|screen|route|landed|loaded/.test(name)) {
    return !/session_start|session_end|user_engagement|push_token|notification|sdk-detected/.test(name);
  }
  return false;
}

function isAutomatedNoise(event) {
  const name = eventDisplayName(event).toLowerCase();
  if (isMoePageViewEvent(event)) return false;
  if (/session_start|session_end|user_engagement|sdk-detected|push_token|notification/i.test(name)) return true;
  if (/^moe_web_/.test(name) && !/view|page|visit|screen/.test(name)) return true;
  const p = event.detail || event.payload || {};
  return p.via === "MOE_AUTOMATED_EVENTS" && !isMoePageViewEvent(event);
}

function classifyEventTrigger(event, ctx = null) {
  const p = event.detail || event.payload || {};
  const name = eventDisplayName(event).toLowerCase();
  const kind = String(event.kind || "").toLowerCase();
  const method = String(p.method || "").toLowerCase();

  if (isMoePageViewEvent(event)) return "pageview";
  if (isAutomatedNoise(event)) return "automated";

  const pageNamePattern =
    /^(page_view|screen_view|pageview|screenview)$/.test(name) ||
    /page_?view|screen_?view|virtual_?page|_page_view|_pageview|page_visit|landing_|_visit$|_landed$|_loaded$/.test(name);
  const pageMethod = method === "track_page_view" || method === "trackpageview" || kind === "track_page_view" || kind === "trackpageview";

  if (pageNamePattern || pageMethod) return "pageview";

  const capturedAt = event.capturedAt || p.timestamp || 0;
  const pageUrl = event.pageUrl || p.url || p.page_url || "";
  if (ctx?.startUrl && pageUrl && !urlsMatch(ctx.startUrl, pageUrl)) return "pageview";
  if (ctx?.navigated && capturedAt && ctx.armedAt && capturedAt - ctx.armedAt > 600) {
    if (event.source?.startsWith("MoEngage")) return "pageview";
    if (event.source?.startsWith("GA4") || event.source?.startsWith("GTM")) return "pageview";
  }

  return "interaction";
}

function withProbeTriggers(events, ctx = getProbeContext()) {
  return events.map((event) => ({
    ...event,
    trigger: event.trigger || classifyEventTrigger(event, ctx),
  }));
}

function splitProbeEvents(events, { ctx = getProbeContext() } = {}) {
  const classified = withProbeTriggers(events, ctx);
  const interactions = classified.filter((event) => event.trigger === "interaction");
  const pageviews = classified.filter((event) => event.trigger === "pageview");
  return { interactions, pageviews, classified };
}

function collectEventIds(event) {
  const ids = new Set();
  if (event.id) ids.add(event.id);
  if (Array.isArray(event.eventIds)) {
    for (const id of event.eventIds) if (id) ids.add(id);
  }
  return ids;
}

function renderProbeEventList(interactions, pageviews, { emptyLabel = "Waiting for events…" } = {}) {
  const clicks = collapseEventsByName(interactions);
  const pages = collapseEventsByName(pageviews);
  const rows = [
    ...clicks.slice(0, 8).map((event) => renderProbeEventRow(event, "⚡")),
    ...pages.slice(0, 8).map((event) => renderProbeEventRow(event, "◎")),
  ].slice(0, 10);

  if (rows.length === 0) {
    return `<div class="gmi-tooltip-empty">${escapeHtml(emptyLabel)}</div>`;
  }
  return rows.join("");
}

function buildProbeContent(probe, { live = false } = {}) {
  const events = live ? state.probeEvents : hydrateProbeEvents(probe.events, probe);
  const probeCtx = {
    armedAt: probe.armedAt || probe.at || 0,
    startUrl: probe.fromUrl || probe.frameUrl || "",
    navigated: !!(probe.toUrl && probe.fromUrl && !urlsMatch(probe.fromUrl, probe.toUrl)),
  };
  const { interactions, pageviews } = splitProbeEvents(events, { ctx: probeCtx });
  const body = renderProbeEventList(interactions, pageviews, {
    emptyLabel: live ? "Waiting for events…" : "No useful events captured",
  });

  return {
    body,
    probeCtx,
    navigated: probeCtx.navigated,
    fromUrl: shortPageUrl(probe.fromUrl || probe.frameUrl),
    toUrl: shortPageUrl(probe.toUrl || location.href),
    hasResults: interactions.length > 0 || pageviews.length > 0,
  };
}

function renderCompactRoute(fromUrl, toUrl, navigated) {
  if (!navigated || !fromUrl || !toUrl) return "";
  return `<div class="gmi-probe-route-compact" title="${escapeHtml(fromUrl)} → ${escapeHtml(toUrl)}">${escapeHtml(fromUrl)} → ${escapeHtml(toUrl)}</div>`;
}

function showProbeAtElement(el, probe, { live = false } = {}) {
  if (isDockOpen()) return;
  if (!ui.tooltip) return;

  hideProbeBanner();
  const { body, navigated, fromUrl, toUrl } = buildProbeContent(probe, { live });
  const title = truncateText(probe.label || (live ? "Probing…" : "Last probe"), 48);

  ui.tooltip.innerHTML = `
    <div class="gmi-tooltip-head">
      <div class="gmi-tooltip-title-row">
        ${live ? '<span class="gmi-probe-live-dot"></span>' : ""}
        <div class="gmi-tooltip-title">${escapeHtml(title)}</div>
      </div>
      ${renderCompactRoute(fromUrl, toUrl, navigated)}
    </div>
    <div class="gmi-tooltip-events">${body}</div>
  `;
  ui.tooltip.classList.add("gmi-tooltip-probe");
  ui.tooltip.classList.remove("hidden");
  ui.tooltip._probeData = { ...probe, _live: live };

  if (el && document.contains(el)) {
    showProbeRing(el);
    requestAnimationFrame(() => positionTooltip(el, { preferBelow: true }));
  }
}

function showLiveProbeAtTarget() {
  if (isDockOpen()) return;
  const el = state.probeTarget;
  if (el && document.contains(el)) {
    showProbeAtElement(el, buildProbeBannerPayload(), { live: true });
    return;
  }
  if (state.probeEvents.length > 0) {
    showProbeBannerDocked(buildProbeBannerPayload(), { live: true });
  }
}

function showLastProbeNearAnchor(probe) {
  if (isDockOpen()) return;
  const el = state.lastProbeAnchor;
  if (el && document.contains(el)) {
    showProbeAtElement(el, probe, { live: false });
    clearTimeout(showProbeBanner._timer);
    showProbeBanner._timer = setTimeout(() => {
      ui.tooltip.classList.add("hidden");
      ui.hoverRing.classList.add("hidden");
    }, 20000);
    return;
  }
  showProbeBannerDocked(probe, { live: false });
}

function shortPageUrl(url) {
  if (!url) return "";
  try {
    const u = new URL(url);
    const path = u.pathname.length > 36 ? `${u.pathname.slice(0, 33)}…` : u.pathname;
    return `${u.hostname}${path}`;
  } catch {
    return url.length > 48 ? `${url.slice(0, 45)}…` : url;
  }
}

function isUsefulEvent(event) {
  if (isMoeUserEvent(event)) return false;

  const kind = event.kind || "";
  if (GA4_NOISE_KINDS.has(kind)) return false;

  const name = eventDisplayName(event);
  if (event.type === "predicted") return !!name;
  return name && !INTERNAL_EVENTS.has(name) && name !== "unknown" && name !== "push";
}

function sourcePriority(source = "") {
  if (source.startsWith("GA4 / gtag")) return 1;
  if (source === "MoEngage") return 2;
  if (source.startsWith("GTM")) return 3;
  if (source.startsWith("GA4 / network")) return 4;
  if (source.startsWith("GA /")) return 5;
  return 6;
}

function canonicalEventName(event) {
  return eventDisplayName(event).toLowerCase();
}

function eventSourceTags(event) {
  if (event.sourcesLabel) {
    return event.sourcesLabel.split(" · ").map((tag) => tag.trim()).filter(Boolean);
  }
  if (event.sources instanceof Set) return [...event.sources];
  if (Array.isArray(event.sources)) return event.sources;
  return [shortSource(event.source)];
}

function collapseEventsByName(events) {
  const grouped = new Map();

  for (const event of events) {
    if (!isUsefulEvent(event)) continue;

    const name = eventDisplayName(event);
    const key = canonicalEventName(event);
    const current = grouped.get(key);

    if (!current) {
      grouped.set(key, {
        ...event,
        kind: name,
        sources: new Set(eventSourceTags(event)),
        eventIds: collectEventIds(event),
      });
      continue;
    }

    for (const tag of eventSourceTags(event)) current.sources.add(tag);
    for (const id of collectEventIds(event)) {
      if (!current.eventIds) current.eventIds = new Set();
      current.eventIds.add(id);
    }
    if (sourcePriority(event.source) < sourcePriority(current.source)) {
      current.source = event.source;
      current.detail = event.detail || event.payload;
    }
  }

  return [...grouped.values()].map((event) => ({
    ...event,
    eventIds: [...(event.eventIds instanceof Set ? event.eventIds : collectEventIds(event))],
    sourcesLabel: sortSourceTags([...event.sources]).join(" · "),
  }));
}

function sortSourceTags(tags) {
  return [...tags].sort((a, b) => shortTagPriority(a) - shortTagPriority(b));
}

function shortTagPriority(tag) {
  if (tag === "GA4") return 1;
  if (tag === "GA") return 2;
  if (tag === "MOE") return 3;
  if (tag.startsWith("GTM")) return 4;
  if (tag === "NET") return 5;
  return 6;
}

function tagClassForShort(tag) {
  if (tag.startsWith("GTM")) return "gtm";
  if (tag === "GA4" || tag === "GA" || tag === "NET") return "ga4";
  if (tag === "MOE") return "moe";
  return "none";
}

function renderSourceTags(event) {
  const tags = sortSourceTags([...new Set(eventSourceTags(event))]);
  if (tags.length === 0) {
    const label = shortSource(event.source);
    return `<span class="gmi-tag ${tagClassForShort(label)}">${escapeHtml(label)}</span>`;
  }
  if (tags.length === 1) {
    return `<span class="gmi-tag ${tagClassForShort(tags[0])}">${escapeHtml(tags[0])}</span>`;
  }
  return `<span class="gmi-probe-tags">${tags.map((tag) => `<span class="gmi-tag ${tagClassForShort(tag)}">${escapeHtml(tag)}</span>`).join("")}</span>`;
}

function formatProbeSummary(events) {
  const names = collapseEventsByName(events).map((event) => eventDisplayName(event));
  if (names.length === 0) return null;
  if (names.length <= 4) return names.join(", ");
  return `${names.slice(0, 3).join(", ")} +${names.length - 3} more`;
}

function renderProbeEventRow(event, prefix = "⚡") {
  const name = eventDisplayName(event);
  const ids = [...collectEventIds(event)];
  const source = event.source || "";
  return `<button type="button" class="gmi-tooltip-row gmi-probe-row gmi-probe-event-btn" data-action="open-event" data-event-ids="${escapeHtml(ids.join(","))}" data-event-name="${escapeHtml(name)}" data-event-source="${escapeHtml(source)}" title="Inspect event"><span class="gmi-probe-name">${prefix} ${escapeHtml(name)}</span>${renderSourceTags(event)}</button>`;
}

function renderConciseProbeRows(events) {
  const { interactions, pageviews } = splitProbeEvents(events);
  return renderProbeEventList(interactions, pageviews);
}

function sortEventsByUsefulness(events) {
  return [...events].sort((a, b) => {
    const aUseful = isUsefulEvent(a) ? 1 : 0;
    const bUseful = isUsefulEvent(b) ? 1 : 0;
    return bUseful - aUseful;
  });
}

function renderEventRows(events, { probing = false } = {}) {
  if (probing) return renderConciseProbeRows(events);

  const sorted = sortEventsByUsefulness(events);
  const useful = sorted.filter(isUsefulEvent);
  const display = useful.length > 0 ? useful : sorted;

  if (display.length === 0) {
    return `<div class="gmi-tooltip-empty">No events found — GTM rules still loading, or use Probe to confirm</div>`;
  }

  const probed = display.filter((event) => event.type === "probed");
  const rest = display.filter((event) => event.type !== "probed");
  const { interactions, pageviews } = splitProbeEvents(probed);
  const merged = [
    ...rest,
    ...collapseEventsByName(interactions),
    ...collapseEventsByName(pageviews),
  ];

  return merged
    .slice(0, 8)
    .map((e) => {
      const name = eventDisplayName(e);
      const internal = INTERNAL_EVENTS.has(name);
      const prefix = e.type === "probed" ? "⚡ " : e.type === "predicted" ? "◆ " : "";
      const dim = internal ? " gmi-row-internal" : "";
      const sourceHtml = e.type === "probed" && (e.sourcesLabel || e.sources)
        ? renderSourceTags(e)
        : `<span class="gmi-tag ${tagClass(e.source)}">${escapeHtml(shortSource(e.source))}</span>`;
      return `<div class="gmi-tooltip-row${dim}">${sourceHtml}<span>${prefix}${escapeHtml(name)}</span></div>`;
    })
    .join("");
}

function showProbeRing(el) {
  if (isDockOpen()) return;
  if (!el || !document.contains(el)) return;

  const rect = el.getBoundingClientRect();
  ui.hoverRing.classList.remove("hidden");
  ui.hoverRing.style.top = `${rect.top - 3}px`;
  ui.hoverRing.style.left = `${rect.left - 3}px`;
  ui.hoverRing.style.width = `${rect.width + 6}px`;
  ui.hoverRing.style.height = `${rect.height + 6}px`;
}

function showHover(el, { probing = false } = {}) {
  if (isDockOpen()) return;

  if (probing || isProbeWindowActive()) {
    if (state.probeTarget && document.contains(state.probeTarget)) {
      showLiveProbeAtTarget();
    } else if (state.probeEvents.length > 0) {
      showProbeBannerDocked(buildProbeBannerPayload(), { live: true });
    }
    return;
  }

  if (!el || !document.contains(el)) return;

  const item = ensureElementItem(el);
  const rect = el.getBoundingClientRect();

  ui.hoverRing.classList.remove("hidden");
  ui.hoverRing.style.top = `${rect.top - 3}px`;
  ui.hoverRing.style.left = `${rect.left - 3}px`;
  ui.hoverRing.style.width = `${rect.width + 6}px`;
  ui.hoverRing.style.height = `${rect.height + 6}px`;

  const title = item.label;
  const probeEvents = probing && state.probeEvents.length > 0
    ? state.probeEvents
    : item.allEvents;
  const eventsHtml = renderEventRows(probeEvents, { probing });

  ui.tooltip.innerHTML = `
    <div class="gmi-tooltip-title">${escapeHtml(title)}</div>
    <div class="gmi-tooltip-events">${eventsHtml}</div>
  `;
  ui.tooltip.classList.toggle("gmi-tooltip-probe", false);
  ui.tooltip.classList.remove("hidden");
  requestAnimationFrame(() => positionTooltip(el));
}

function positionTooltip(el, { preferBelow = false } = {}) {
  if (!el || ui.tooltip.classList.contains("hidden")) return;

  const rect = el.getBoundingClientRect();
  const tip = ui.tooltip.getBoundingClientRect();
  const gap = 10;
  const margin = 8;
  const headerClearance = 56;

  let top = preferBelow ? rect.bottom + gap : rect.top - tip.height - gap;
  let left = rect.left + rect.width / 2 - tip.width / 2;

  if (preferBelow && top + tip.height > window.innerHeight - margin) {
    top = rect.top - tip.height - gap;
  }
  if (!preferBelow && top < headerClearance) {
    top = rect.bottom + gap;
  }
  if (top < headerClearance && rect.bottom + gap + tip.height <= window.innerHeight - margin) {
    top = rect.bottom + gap;
  }

  top = Math.max(margin, Math.min(top, window.innerHeight - tip.height - margin));
  left = Math.max(margin, Math.min(left, window.innerWidth - tip.width - margin));

  ui.tooltip.style.top = `${top}px`;
  ui.tooltip.style.left = `${left}px`;
}

function isProbeResultTooltipActive() {
  return !!(ui.tooltip?._probeData && !ui.tooltip.classList.contains("hidden"));
}

function hideHover({ force = false } = {}) {
  if (!force && (isProbeWindowActive() || isProbeResultTooltipActive())) return;
  state.hoverTarget = null;
  ui.hoverRing.classList.add("hidden");
  ui.tooltip.classList.add("hidden");
  ui.tooltip.classList.remove("gmi-tooltip-probe");
  delete ui.tooltip._probeData;
}

function onLayoutChange() {
  if (!state.active || isDockOpen()) return;
  if (isProbeWindowActive()) {
    showLiveProbeAtTarget();
    return;
  }
  if (isProbeResultTooltipActive()) {
    const anchor = state.lastProbeAnchor || state.probeTarget;
    if (anchor && document.contains(anchor)) {
      showProbeRing(anchor);
      positionTooltip(anchor, { preferBelow: true });
    }
    return;
  }
  if (!state.hoverTarget) return;
  showHover(state.hoverTarget);
}

function onProbeArm(event) {
  if (!state.active || !state.probeMode || isInspectorUi(event)) return;

  const el = event.target instanceof Element ? findProbeTarget(event.target) : null;
  if (!el) return;

  armProbe(el);
}

function onDocumentClick(event) {
  if (!state.active || !state.probeMode || isInspectorUi(event)) return;

  const el = event.target instanceof Element ? findProbeTarget(event.target) : null;
  if (!el) return;

  if (state.probeTarget !== el) armProbe(el);
}

function armProbe(el) {
  const sameEl = state.probeTarget === el;
  const rearmWindow = Date.now() - state.probeArmedAt < 800;

  state.probeTarget = el;
  state.probeLabel = getElementLabel(el);
  state.frameUrl = location.href;
  state.probeArmedAt = Date.now();
  assignElementId(el);

  if (!sameEl || !rearmWindow) {
    state.probeEvents = [];
    state.probeStartUrl = location.href;
    state.probeNavigated = false;
    globalThis.__GMI__.sendMessage({
      type: "probe-arm",
      label: state.probeLabel,
      frameUrl: location.href,
      fromUrl: location.href,
    });
  }

  if (state.probeTimer) clearTimeout(state.probeTimer);
  state.probeTimer = setTimeout(finalizeProbe, PROBE_WINDOW_MS);

  showLiveProbeAtTarget();
  hideToast();
}

function onPageHide() {
  if (!state.probeLabel && !state.probeTarget) return;
  globalThis.__GMI__.sendMessage({
    type: "probe-end",
    saveResult: true,
    label: state.probeLabel,
    frameUrl: location.href,
    fromUrl: state.probeStartUrl || state.frameUrl,
    toUrl: location.href,
  });
}

function onShadowClick(event) {
  const action = event.target.closest("[data-action]")?.dataset.action;
  if (!action) return;

  if (action === "open-event") {
    const btn = event.target.closest("[data-action='open-event']");
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    openEventInDevtools({
      eventIds: (btn.dataset.eventIds || "").split(",").filter(Boolean),
      eventName: btn.dataset.eventName || "",
      eventSource: btn.dataset.eventSource || "",
    });
    return;
  }

  if (action === "show-bar") {
    setBarHidden(false);
    return;
  }

  if (action === "dismiss-probe-banner") {
    hideProbeBanner();
    chrome.storage.session.remove("lastProbe");
  }
}

function buildProbeBannerPayload(extra = {}) {
  return {
    label: state.probeLabel,
    fromUrl: state.probeStartUrl || state.frameUrl,
    toUrl: location.href,
    armedAt: state.probeArmedAt,
    events: state.probeEvents,
    at: Date.now(),
    ...extra,
  };
}

function hydrateProbeEvents(events, probeMeta = {}) {
  const ctx = {
    armedAt: probeMeta.armedAt || probeMeta.at || 0,
    startUrl: probeMeta.fromUrl || probeMeta.frameUrl || "",
    navigated: !!(probeMeta.toUrl && probeMeta.fromUrl && !urlsMatch(probeMeta.fromUrl, probeMeta.toUrl)),
  };

  return (events || []).map((raw) => {
    const event = {
      id: raw.id,
      source: raw.source,
      kind: raw.kind,
      type: "probed",
      detail: raw.payload || raw.detail,
      capturedAt: raw.timestamp || raw.capturedAt || probeMeta.at || Date.now(),
      pageUrl: raw.pageUrl || raw.url || probeMeta.toUrl || probeMeta.fromUrl || "",
      trigger: raw.trigger,
    };
    event.trigger = event.trigger || classifyEventTrigger(event, ctx);
    return event;
  }).filter((event) => isUsefulEvent(event) && event.trigger !== "automated");
}

function restoreLastProbeBanner() {
  if (window.self !== window.top) return;
  chrome.storage.session.get(["lastProbe"], (data) => {
    if (chrome.runtime.lastError || !data.lastProbe) return;
    const probe = data.lastProbe;
    if (Date.now() - probe.at > 45000) {
      chrome.storage.session.remove("lastProbe");
      return;
    }
    showProbeBanner(probe);
    chrome.storage.session.remove("lastProbe");
  });
}

function showProbeBanner(probe) {
  showProbeBannerDocked(probe, { live: false });
}

function showProbeBannerDocked(probe, { live = false } = {}) {
  if (isDockOpen()) return;
  if (!ui.probeBanner) return;

  ui.tooltip?.classList.add("hidden");
  ui.hoverRing?.classList.add("hidden");

  const { body, navigated, fromUrl, toUrl } = buildProbeContent(probe, { live });
  const title = live
    ? truncateText(probe.label ? `Probing: ${probe.label}` : "Probing…", 52)
    : truncateText(probe.label ? `Last probe: ${probe.label}` : "Last probe", 52);

  ui.probeBanner.innerHTML = `
    <div class="gmi-probe-banner-head">
      <div class="gmi-probe-banner-head-text">
        <div class="gmi-probe-banner-title">${escapeHtml(title)}</div>
        ${renderCompactRoute(fromUrl, toUrl, navigated)}
      </div>
      ${live ? "" : `<button type="button" class="gmi-probe-dismiss" data-action="dismiss-probe-banner" title="Dismiss">×</button>`}
    </div>
    <div class="gmi-probe-banner-body">${body}</div>
  `;

  ui.probeBanner._probeData = { ...probe, _live: live };
  ui.probeBanner.classList.toggle("gmi-probe-panel-live", live);
  ui.probeBanner.classList.remove("hidden");

  if (live) {
    clearTimeout(showProbeBanner._timer);
  } else {
    clearTimeout(showProbeBanner._timer);
    showProbeBanner._timer = setTimeout(hideProbeBanner, 20000);
  }
}

function hideProbeBanner() {
  if (!ui.probeBanner) return;
  ui.probeBanner.classList.add("hidden");
  ui.probeBanner.classList.remove("gmi-probe-panel-live");
}

function onTrackedEvent(event) {
  const detail = event.detail;
  if (!detail) return;
  ingestTrackedEvent(detail);
}

function isProbeWindowActive() {
  return state.active && state.probeMode && state.probeArmedAt
    && Date.now() - state.probeArmedAt < PROBE_WINDOW_MS;
}

function refreshProbeDisplay() {
  if (isDockOpen()) return;
  showLiveProbeAtTarget();
}

function ingestTrackedEvent(raw) {
  if (!isProbeWindowActive()) return;
  if (isMoeUserEvent(raw)) return;

  if (state.probeStartUrl && !urlsMatch(state.probeStartUrl, location.href)) {
    state.probeNavigated = true;
  }

  const tracked = normalizeTrackedEvent(raw);
  if (!isUsefulEvent(tracked)) return;
  if (tracked.trigger === "automated") return;

  state.probeEvents.push(tracked);

  if (state.probeTarget && document.contains(state.probeTarget)) {
    storeProbeEvent(state.probeTarget, tracked);
    const item = ensureElementItem(state.probeTarget);
    item.probedEvents = getStoredProbeEvents(state.probeTarget);
    item.allEvents = getAllEventsForElement(state.probeTarget);
  }

  refreshProbeDisplay();
}

function normalizeTrackedEvent(raw) {
  const event = {
    id: raw.id,
    source: raw.source,
    kind: raw.kind,
    type: "probed",
    detail: raw.payload ?? raw.detail,
    capturedAt: raw.timestamp || Date.now(),
    pageUrl: location.href,
  };
  event.trigger = classifyEventTrigger(event, getProbeContext());
  return event;
}

function initDockInspector() {
  if (dockHost) return;

  dockHost = document.createElement("div");
  dockHost.id = "ga-moe-dock-host";
  dockShadow = dockHost.attachShadow({ mode: "closed" });

  const style = document.createElement("style");
  style.id = "gmi-dock-styles";

  const panelStyle = document.createElement("style");
  panelStyle.id = "gmi-dock-panel-styles";

  const panel = document.createElement("div");
  panel.className = "gmi-dock-panel";
  panel.innerHTML = `
    <div class="gmi-dock-chrome">
      <div class="gmi-dock-resize" title="Drag to resize"></div>
      <button type="button" class="gmi-dock-close" data-action="close-dock" title="Close (Esc)">Close</button>
    </div>
    <div class="gmi-dock-inspector-host"></div>
  `;

  dockShadow.appendChild(style);
  dockShadow.appendChild(panelStyle);
  dockShadow.appendChild(panel);
  (document.body || document.documentElement).appendChild(dockHost);

  dockUi = {
    style,
    panelStyle,
    panelHost: panel.querySelector(".gmi-dock-inspector-host"),
    resize: panel.querySelector(".gmi-dock-resize"),
  };

  loadDockStyles();
  setupDockResize();
  dockShadow.addEventListener("click", onDockShadowClick, true);
  document.addEventListener("keydown", onDockKeydown, true);
}

async function loadDockStyles() {
  if (!dockUi.style) return;
  const href = chrome.runtime.getURL("content/dock-panel.css");
  try {
    const res = await fetch(href);
    if (res.ok) dockUi.style.textContent = await res.text();
  } catch {
    dockUi.style.textContent = `
      :host { position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483647; display: none; }
      :host([data-open="true"]) { display: block; }
      .gmi-dock-panel { display: flex; flex-direction: column; height: 100%; }
      .gmi-dock-inspector-host { flex: 1; min-height: 0; overflow: hidden; }
    `;
  }
}

function mountDockPanel(tabId) {
  if (!dockUi.panelHost || !tabId || !globalThis.__GMI_PANEL__?.mountInspectorPanel) return;

  if (dockState.tabId === tabId && dockState.panelController) {
    if (!dockState.panelController.isConnected?.()) {
      dockState.panelController.reconnect?.();
    }
    return;
  }

  dockState.panelController?.destroy?.();
  dockState.tabId = tabId;
  dockUi.panelHost.innerHTML = "";

  dockState.panelController = globalThis.__GMI_PANEL__.mountInspectorPanel(dockUi.panelHost, {
    tabId,
    portName: "inspector-panel",
    injectMarkup: true,
    styleEl: dockUi.panelStyle,
  });
}

function applyDockLayout() {
  if (!dockHost) return;
  const pageHeight = `${((1 - dockState.heightRatio) * 100).toFixed(1)}vh`;
  const dockHeight = `${(dockState.heightRatio * 100).toFixed(1)}vh`;

  if (!dockLayoutStyle) {
    dockLayoutStyle = document.createElement("style");
    dockLayoutStyle.id = "gmi-dock-layout";
    document.head.appendChild(dockLayoutStyle);
  }

  dockLayoutStyle.textContent = `
    html.gmi-dock-open {
      height: ${pageHeight} !important;
      overflow: auto !important;
    }
    html.gmi-dock-open body {
      height: auto !important;
      min-height: 100% !important;
    }
  `;
  dockHost.style.height = dockHeight;
}

function setupDockResize() {
  if (!dockUi.resize) return;

  let dragging = false;
  let startY = 0;
  let startRatio = dockState.heightRatio;

  const onMove = (event) => {
    if (!dragging) return;
    const delta = event.clientY - startY;
    const next = startRatio - delta / window.innerHeight;
    dockState.heightRatio = Math.min(0.75, Math.max(0.25, next));
    applyDockLayout();
  };

  const onUp = () => {
    dragging = false;
    document.removeEventListener("pointermove", onMove, true);
    document.removeEventListener("pointerup", onUp, true);
  };

  dockUi.resize.addEventListener("pointerdown", (event) => {
    if (!dockState.open) return;
    dragging = true;
    startY = event.clientY;
    startRatio = dockState.heightRatio;
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("pointerup", onUp, true);
    event.preventDefault();
  });
}

function setDockOpen(open) {
  dockState.open = open;
  if (!dockHost) return;

  if (!open) {
    document.documentElement.classList.remove("gmi-dock-open");
    dockHost.removeAttribute("data-open");
    if (dockLayoutStyle) dockLayoutStyle.textContent = "";
    dockHost.style.height = "";
    dockState.panelController?.destroy?.();
    dockState.panelController = null;
    return;
  }

  dismissProbeUi();
  document.documentElement.classList.add("gmi-dock-open");
  dockHost.setAttribute("data-open", "true");
  applyDockLayout();
}

function openDockedInspector() {
  initDockInspector();
  if (!dockState.open) setDockOpen(true);

  globalThis.__GMI__.sendMessage({ type: "get-tab-id" }, (resp) => {
    if (chrome.runtime.lastError || !resp?.tabId) return;
    mountDockPanel(resp.tabId);
  });
}

function closeDockedInspector() {
  if (!dockState.open) return;
  setDockOpen(false);
}

function onDockShadowClick(event) {
  const action = event.target.closest("[data-action]")?.dataset.action;
  if (action === "close-dock") closeDockedInspector();
}

function onDockKeydown(event) {
  if (!dockState.open || event.key !== "Escape") return;
  event.preventDefault();
  closeDockedInspector();
}

function openEventInDevtools({ eventIds, eventName, eventSource }) {
  dismissProbeUi();

  globalThis.__GMI__.sendMessage({
    type: "select-devtools-event",
    eventIds,
    eventName,
    eventSource,
  }, (resp) => {
    if (chrome.runtime.lastError) return;
    if (resp?.usedDevtools) {
      if (dockState.open) closeDockedInspector();
      return;
    }
    openDockedInspector();
  });
}

function finalizeProbe() {
  const el = state.probeTarget;
  const summaryPayload = buildProbeBannerPayload();
  const { interactions, pageviews } = splitProbeEvents(state.probeEvents);
  const collapsed = collapseEventsByName(interactions);
  const collapsedPages = collapseEventsByName(pageviews);

  globalThis.__GMI__.sendMessage({
    type: "probe-end",
    saveResult: collapsed.length > 0 || collapsedPages.length > 0,
    label: state.probeLabel,
    frameUrl: location.href,
    fromUrl: state.probeStartUrl || state.frameUrl,
    toUrl: location.href,
  });

  state.lastProbeAnchor = el && document.contains(el) ? el : null;

  if (collapsed.length > 0 || collapsedPages.length > 0) {
    if (!isDockOpen()) {
      if (state.lastProbeAnchor) {
        showLastProbeNearAnchor(summaryPayload);
      } else {
        showProbeBannerDocked(summaryPayload, { live: false });
      }
    }
  } else if (!isDockOpen()) {
    hideProbeBanner();
    ui.tooltip.classList.add("hidden");
    ui.hoverRing.classList.add("hidden");
  }

  if (el && document.contains(el)) {
    if (collapsed.length === 0 && collapsedPages.length === 0 && state.probeEvents.length === 0) {
      showToast(el, "No events captured — try again", "empty");
    } else if (collapsed.length === 0 && collapsedPages.length === 0) {
      showToast(el, "Only internal SDK noise — try again", "empty");
    } else {
      hideToast();
    }
  }

  state.probeTarget = null;
  state.probeEvents = [];
  state.probeLabel = "";
  state.probeNavigated = false;
}

function showToast(el, message, kind, persist = false) {
  const rect = el.getBoundingClientRect();
  ui.toast.textContent = message;
  ui.toast.className = `gmi-toast gmi-toast-${kind}`;
  ui.toast.style.top = `${rect.bottom + 6}px`;
  ui.toast.style.left = `${Math.min(rect.left, window.innerWidth - 280)}px`;
  ui.toast.classList.remove("hidden");

  clearTimeout(showToast._timer);
  if (!persist) {
    showToast._timer = setTimeout(hideToast, 3500);
  }
}

function hideToast() {
  ui.toast.classList.add("hidden");
}

function isInspectorUi(event) {
  const path = event.composedPath?.() || [];
  if (host && path.includes(host)) return true;
  if (dockHost && path.includes(dockHost)) return true;
  return false;
}

function isProbeClickable(el) {
  if (!(el instanceof HTMLElement) || !isVisible(el)) return false;
  if (el.closest("#ga-moe-inspector-root")) return false;

  const tag = el.tagName;
  if (tag === "A" || tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "SUMMARY" || tag === "LABEL") {
    return true;
  }

  const role = el.getAttribute("role");
  if (role && /^(button|link|tab|menuitem|option|switch|checkbox|radio)$/i.test(role)) return true;

  const style = getComputedStyle(el);
  if (style.cursor === "pointer") return true;

  if (
    el.hasAttribute("onclick") ||
    el.hasAttribute("ng-click") ||
    el.hasAttribute("@click") ||
    el.hasAttribute("v-on:click") ||
    el.hasAttribute("data-action") ||
    el.hasAttribute("data-testid") ||
    el.hasAttribute("data-event") ||
    el.hasAttribute("data-track")
  ) {
    return true;
  }

  const cls = el.className?.toString() || "";
  if (/\b(btn|button|cta|click|card|link|action|apply|submit|tap|touch|interactive)\b/i.test(cls)) return true;

  if (el.hasAttribute("href") || el.hasAttribute("data-href") || el.hasAttribute("to")) return true;
  if (el.tabIndex >= 0) return true;

  return false;
}

function findProbeTarget(target) {
  const strict = findCtaElement(target, false);
  if (strict) return strict;

  let el = target instanceof Element ? target : null;
  for (let depth = 0; el && el !== document.body && depth < 14; depth += 1) {
    if (isProbeClickable(el)) return el;
    el = el.parentElement;
  }

  if (target instanceof HTMLElement && isVisible(target) && target !== document.body && target !== document.documentElement) {
    return target;
  }

  return null;
}

function findCtaElement(target, probeLoose = false) {
  if (target.closest("#ga-moe-inspector-root")) return null;

  const match = target.closest(CTA_SELECTOR);
  if (match instanceof HTMLElement && isVisible(match)) return match;

  if (!probeLoose) {
    let el = target instanceof Element ? target : null;
    for (let depth = 0; el && depth < 4; depth += 1) {
      if (!(el instanceof HTMLElement)) break;
      if (!isVisible(el)) {
        el = el.parentElement;
        continue;
      }
      const cls = el.className?.toString() || "";
      if (/\b(btn|button|cta)\b/i.test(cls)) return el;
      el = el.parentElement;
    }
    return null;
  }

  return findProbeTarget(target);
}

function ensureElementItem(el) {
  let item = state.elements.find((e) => e.el === el || e.id === el.dataset.gmiId);
  if (item) return item;

  assignElementId(el);
  const staticEvents = extractStaticEvents(el);
  const predictedEvents = matchGtmRules(el);
  const probedEvents = getStoredProbeEvents(el);
  item = {
    id: el.dataset.gmiId,
    el,
    label: getElementLabel(el),
    staticEvents,
    predictedEvents,
    probedEvents,
    allEvents: mergeEventLists(staticEvents, predictedEvents, probedEvents),
  };
  state.elements.push(item);
  return item;
}

function extractStaticEvents(el) {
  const events = [];

  for (const attr of el.attributes) {
    const name = attr.name.toLowerCase();
    if (/^data-(gtm|track|analytics|event|moe|moengage|gtag)/.test(name)) {
      const kind = attr.value || name.replace(/^data-/, "");
      events.push({ source: inferSource(name), kind, type: "static" });
    }
  }

  const onclick = el.getAttribute("onclick");
  if (onclick) events.push(...parseTrackingFromCode(onclick));

  const href = el.getAttribute("href");
  if (href?.toLowerCase().startsWith("javascript:")) events.push(...parseTrackingFromCode(href.slice(11)));

  const className = el.className?.toString() || "";
  const gtmClass = className.match(/gtm-[a-z0-9_-]+/i)?.[0];
  if (gtmClass) events.push({ source: "GTM / dataLayer", kind: gtmClass, type: "static" });

  return dedupeEvents(events);
}

function parseTrackingFromCode(code) {
  if (!code) return [];
  const events = [];
  const patterns = [
    { re: /gtag\s*\(\s*['"]event['"]\s*,\s*['"]([^'"]+)['"]/gi, source: "GA4 / gtag" },
    { re: /dataLayer\.push\s*\(\s*\{[^}]*event\s*:\s*['"]([^'"]+)['"]/gi, source: "GTM / dataLayer" },
    { re: /['"]event['"]\s*:\s*['"]([^'"]+)['"]/gi, source: "GTM / dataLayer" },
    { re: /Moengage\.track_event\s*\(\s*['"]([^'"]+)['"]/gi, source: "MoEngage" },
    { re: /MoEngage\.track_event\s*\(\s*['"]([^'"]+)['"]/gi, source: "MoEngage" },
    { re: /Moengage\.trackEvent\s*\(\s*['"]([^'"]+)['"]/gi, source: "MoEngage" },
    { re: /track_event\s*\(\s*['"]([^'"]+)['"]/gi, source: "MoEngage" },
    { re: /\.track\s*\(\s*['"]([^'"]+)['"]/gi, source: "MoEngage" },
  ];

  for (const { re, source } of patterns) {
    for (const match of code.matchAll(re)) {
      events.push({ source, kind: match[1], type: "static" });
    }
  }
  return events;
}

function inferSource(attrName) {
  if (/moe/.test(attrName)) return "MoEngage";
  if (/gtm/.test(attrName)) return "GTM / dataLayer";
  return "GA4 / gtag";
}

function getElementLabel(el) {
  const text = (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ");
  if (text) return text.slice(0, 60);
  return el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("value") || el.tagName.toLowerCase();
}

function assignElementId(el) {
  if (!el.dataset.gmiId) el.dataset.gmiId = `gmi-${Math.random().toString(36).slice(2, 9)}`;
  return el.dataset.gmiId;
}

function isVisible(el) {
  const rect = el.getBoundingClientRect();
  if (rect.width < 4 || rect.height < 4) return false;
  const style = getComputedStyle(el);
  return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
}

function dedupeEvents(events) {
  const seen = new Set();
  return events.filter((e) => {
    const name = eventDisplayName(e);
    const key = `${e.source}|${name}|${e.type}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function mergeEventLists(...lists) {
  const flat = lists.flat();
  const probed = flat.filter((event) => event.type === "probed");
  const rest = flat.filter((event) => event.type !== "probed");
  const { interactions, pageviews } = splitProbeEvents(probed);
  return dedupeEvents([
    ...rest,
    ...collapseEventsByName(interactions),
    ...collapseEventsByName(pageviews),
  ]);
}

function tagClass(source) {
  if (source.startsWith("GTM")) return "gtm";
  if (source.startsWith("GA4") || source.startsWith("GA /")) return "ga4";
  if (source.startsWith("MoEngage")) return "moe";
  return "none";
}

function shortSource(source) {
  if (source.startsWith("GTM")) return source.includes("predicted") ? "GTM*" : "GTM";
  if (source.startsWith("GA4")) return "GA4";
  if (source.startsWith("GA /")) return "GA";
  if (source.includes("network")) return "NET";
  if (source.startsWith("MoEngage")) return "MOE";
  return "TAG";
}

function probeEventToStored(event) {
  return {
    source: event.source,
    kind: eventDisplayName(event),
    type: "probed",
    trigger: event.trigger || classifyEventTrigger(event, getProbeContext()),
    sourcesLabel: event.sourcesLabel || shortSource(event.source),
    capturedAt: event.capturedAt,
    pageUrl: event.pageUrl,
    detail: event.detail,
  };
}

function getStoredProbeEvents(el) {
  try {
    const events = el.dataset.gmiProbed ? JSON.parse(el.dataset.gmiProbed) : [];
    return events
      .filter((event) => !isMoeUserEvent(event))
      .map((event) => ({
        ...event,
        type: "probed",
        trigger: event.trigger || classifyEventTrigger(event, getProbeContext()),
      }));
  } catch {
    return [];
  }
}

function storeProbeEvent(el, event) {
  if (isMoeUserEvent(event) || !isUsefulEvent(event)) return;

  const combined = collapseEventsByName([
    ...getStoredProbeEvents(el),
    {
      ...event,
      type: "probed",
      detail: event.detail || event.payload,
    },
  ]);

  el.dataset.gmiProbed = JSON.stringify(
    combined.map(probeEventToStored).slice(-20)
  );
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "toggle-overlay") {
    setActive(message.active ?? !state.active);
    sendResponse({ active: state.active });
    return true;
  }
  if (message.type === "get-overlay-state") {
    sendResponse({ active: state.active, probeMode: state.probeMode });
    return true;
  }
  if (message.type === "set-probe-mode") {
    setProbeMode(!!message.probeMode, { remote: true });
    sendResponse({ probeMode: state.probeMode });
    return true;
  }
  if (message.type === "sync-overlay") {
    setActive(!!message.active, { remote: true });
    sendResponse({ active: state.active });
    return true;
  }
  if (message.type === "tracked-event-relay" && message.event) {
    ingestTrackedEvent(message.event);
    return false;
  }
  return false;
});

init();

})();
