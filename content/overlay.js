(function () {
  if (!globalThis.__GMI__?.guardScript("overlay")) return;

  const PROBE_WINDOW_MS = 6000;
  const PROBE_MAX_MS = 20000;
  const PROBE_HOVER_ARM_MS = 120;
  const PROBE_RELAY_DEDUPE_MS = 400;
  const PROBE_OCCURRENCE_BUCKET_MS = 2500;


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
  "init",
  "js",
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
  '[tabindex="0"]',
  "[data-testid]",
  "summary",
  "label[for]",
].join(",");

const INTERACTIVE_CLASS_HINTS = [
  "button", "btn", "cta", "card", "tile", "product", "add", "cart",
  "link", "action", "click", "tap", "touch", "interactive", "selectable",
  "category", "widget", "chip", "pill", "banner",
];

const PROBE_TARGET_MAX_DEPTH = 24;
const PROBE_BLOCK_MIN_PX = 20;
const PROBE_BLOCK_MAX_PX = 900;

function hasInteractiveClassHint(className) {
  const lower = String(className || "").toLowerCase();
  if (!lower) return false;
  return INTERACTIVE_CLASS_HINTS.some((hint) => lower.includes(hint));
}

function isMeaningfulProbeBlock(el) {
  if (!(el instanceof HTMLElement) || !isVisible(el)) return false;
  if (el.closest("#ga-moe-inspector-root")) return false;

  const rect = el.getBoundingClientRect();
  if (rect.width < PROBE_BLOCK_MIN_PX || rect.height < PROBE_BLOCK_MIN_PX) return false;
  if (rect.width > PROBE_BLOCK_MAX_PX || rect.height > PROBE_BLOCK_MAX_PX) return false;

  const tag = el.tagName;
  if (!/^(DIV|SPAN|LI|ARTICLE|SECTION|FIGURE|TD|TH|H[1-6]|P)$/.test(tag)) return false;

  return !!(
    hasInteractiveClassHint(el.className) ||
    el.getAttribute("aria-label") ||
    el.hasAttribute("data-testid") ||
    getComputedStyle(el).cursor === "pointer"
  );
}

const state = {
  active: false,
  probeMode: false,
  elements: [],
  gtmRules: [],
  hoverTarget: null,
  probeTarget: null,
  probeLockedTarget: null,
  probeEvents: [],
  probeTimer: null,
  probeLabel: "",
  frameUrl: location.href,
  probeArmedAt: 0,
  probeStartUrl: "",
  probeNavigated: false,
  probeSessionActive: false,
  recentProbeCanonical: [],
  ingestedProbeIds: new Set(),
  barHidden: false,
  barPos: null,
  probeBannerPos: null,
  lastProbeAnchor: null,
  lastPersisted: { active: null, probeMode: null },
  probeCacheByKey: new Map(),
  hoverIntentReady: false,
};

let host = null;
let shadow = null;
let ui = {};
let domObserver = null;
let mouseMoveRaf = 0;
let probeHoverArmTimer = null;
let probeHoverArmTarget = null;
let cachedTabId = null;
let probeCacheSaveTimer = null;
let lastPointerMoveAt = 0;
let lastPointerMoveX = -1;
let lastPointerMoveY = -1;
let hoverIntentOriginX = -1;
let hoverIntentOriginY = -1;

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

  for (const stale of [...document.querySelectorAll("#ga-moe-inspector-root")]) {
    stale.remove();
  }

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
  initProbeBannerDrag();
  loadBarState();
  loadProbeBannerState();

  document.addEventListener("scroll", onLayoutChange, true);
  window.addEventListener("resize", onLayoutChange);
  document.addEventListener("mousemove", onDocumentMouseMove, true);
  document.addEventListener("pointermove", onDocumentMouseMove, true);
  document.addEventListener("pointerdown", onProbeArm, true);
  document.addEventListener("pointerdown", onHoverIntentPointerDown, true);
  document.addEventListener("click", onDocumentClick, true);
  document.addEventListener(RELAY_EVENT, onTrackedEvent, true);
  document.addEventListener(GTM_RULES_RELAY, onGtmRules, true);
  window.addEventListener("pagehide", onPageHide, true);
  window.addEventListener("pageshow", onPageShow, true);
  window.addEventListener("popstate", onPageShow, true);

  document.documentElement.appendChild(host);
  ui.style.textContent = fallbackStyles();
  loadStyles();

  shadow.addEventListener("click", onShadowClick, true);

  syncFromBackground();
  updateFrameBadge();
  globalThis.__GMI__.sendMessage({ type: "get-tab-id" }, (resp) => {
    if (resp?.tabId != null) cachedTabId = resp.tabId;
  });
  loadProbeCacheFromSession(() => {
    withTabId((tabId) => {
      restoreProbeBannerFromSession();
      restoreLastProbeBanner();
      syncProbeLandingOnInit();
    });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.gmiProbeBannerState) return;
    loadProbeBannerState();
  });

  resetHoverIntent();
  hideHover({ force: true });
  ui.hoverRing?.classList.add("hidden");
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

function withTabId(callback) {
  if (cachedTabId != null) {
    callback(cachedTabId);
    return;
  }
  globalThis.__GMI__.sendMessage({ type: "get-tab-id" }, (resp) => {
    if (resp?.tabId != null) cachedTabId = resp.tabId;
    callback(cachedTabId);
  });
}

function normalizeProbeCacheScope(scopeOrHref) {
  if (!scopeOrHref) return "";
  try {
    const u = new URL(scopeOrHref, location.href);
    return `${u.origin}${u.pathname || "/"}`;
  } catch {
    return scopeOrHref;
  }
}

function getProbeCacheScope() {
  return normalizeProbeCacheScope(location.href);
}

function probeCacheScopesMatch(a, b) {
  return normalizeProbeCacheScope(a) === normalizeProbeCacheScope(b);
}

function normalizeProbeHref(href) {
  if (!href) return "";
  try {
    const u = new URL(href, location.href);
    return `${u.pathname}${u.search}`;
  } catch {
    return href;
  }
}

function getCtaFingerprint(el) {
  if (!(el instanceof Element)) return "";

  const tag = el.tagName.toLowerCase();
  if (el.id) return `${tag}#${el.id}`;

  const href = normalizeProbeHref(el.getAttribute("href") || "");
  const text = (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40).toLowerCase();
  const aria = (el.getAttribute("aria-label") || "").trim().toLowerCase().slice(0, 40);

  return [tag, href && `href:${href}`, text && `txt:${text}`, aria && `aria:${aria}`].filter(Boolean).join("|");
}

function fingerprintFromProbeKey(elementKey) {
  if (!elementKey) return "";
  if (elementKey.includes("#")) return elementKey.split("|")[0];

  const parts = elementKey.split("|");
  const tag = parts[0];
  const hrefPart = parts.find((part) => part.startsWith("href="));
  const href = hrefPart ? normalizeProbeHref(hrefPart.slice(5)) : "";
  const txtPart = parts.find((part) => part.startsWith("txt:"));
  const text = txtPart ? txtPart.slice(4) : "";
  const ariaPart = parts.find((part) => part.startsWith("aria-label="));
  const aria = ariaPart ? ariaPart.slice(11).toLowerCase() : "";

  return [tag, href && `href:${href}`, text && `txt:${text}`, aria && `aria:${aria}`].filter(Boolean).join("|");
}

function buildElementProbeKey(el) {
  if (!(el instanceof Element)) return "";

  const tag = el.tagName.toLowerCase();
  if (el.id) return `${tag}#${el.id}`;

  const stableAttrs = [];
  for (const attr of el.attributes) {
    const name = attr.name.toLowerCase();
    if (
      /^data-(gtm|track|analytics|event|moe|moengage|gtag)/.test(name) ||
      name === "href" ||
      name === "name" ||
      name === "aria-label" ||
      name === "type"
    ) {
      stableAttrs.push(`${name}=${attr.value}`);
    }
  }
  stableAttrs.sort();

  const text = (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 60).toLowerCase();
  let path = "";
  let node = el;
  for (let depth = 0; node && node.nodeType === 1 && depth < 6; depth += 1) {
    const part = node.id ? `${node.tagName.toLowerCase()}#${node.id}` : node.tagName.toLowerCase();
    path = path ? `${part}>${path}` : part;
    if (node.id) break;
    node = node.parentElement;
  }

  return [tag, ...stableAttrs, text ? `txt:${text}` : "", path].filter(Boolean).join("|");
}

function getProbeCacheScopeForUrl(url) {
  if (!url) return getProbeCacheScope();
  try {
    const u = new URL(url, location.href);
    return `${u.origin}${u.pathname}`;
  } catch {
    return getProbeCacheScope();
  }
}

function getProbeCacheKeyForEntry(elementKey, pageUrl) {
  return `${getProbeCacheScopeForUrl(pageUrl)}::${elementKey}`;
}

function getProbeCacheKey(el) {
  return `${getProbeCacheScope()}::${buildElementProbeKey(el)}`;
}

function filterInteractionProbeEvents(events, probeMeta = {}) {
  const ctx = {
    armedAt: probeMeta.armedAt || probeMeta.at || 0,
    startUrl: probeMeta.fromUrl || probeMeta.frameUrl || probeMeta.pageUrl || "",
    navigated: !!(probeMeta.toUrl && probeMeta.fromUrl && !urlsMatch(probeMeta.fromUrl, probeMeta.toUrl)),
  };

  return withProbeTriggers(
    (events || []).map((event) => ({
      ...event,
      type: event.type || "probed",
      detail: event.detail || event.payload,
    })),
    ctx,
  ).filter((event) => isUsefulEvent(event) && event.trigger === "interaction");
}

function scheduleProbeCacheSave({ immediate = false } = {}) {
  clearTimeout(probeCacheSaveTimer);
  if (immediate) {
    flushProbeCacheToSession();
    return;
  }
  probeCacheSaveTimer = setTimeout(flushProbeCacheToSession, 250);
}

function flushProbeCacheToSession() {
  const runFlush = (tabId) => {
    if (!tabId) return;

    const localEntries = Object.fromEntries(state.probeCacheByKey);
    mergeProbeCacheViaBackground(localEntries, (resp) => {
    });
  };

  if (cachedTabId != null) {
    runFlush(cachedTabId);
    return;
  }

  withTabId(runFlush);
}

const PROBE_BANNER_SESSION_KEY = "gmiProbeBannerByTab";

function bgSessionRequest(type, payload, callback) {
  globalThis.__GMI__.sendMessage({ type, ...payload }, (resp) => {
    callback(resp || { ok: false, error: "no response" });
  });
}

function getProbeBannerSessionViaBackground(callback) {
  bgSessionRequest("probe-banner-session-get", {}, (resp) => {
    callback(resp.saved || null, resp.error || null, resp.ok);
  });
}

function setProbeBannerSessionViaBackground({ probe, landing, pageScope }, callback) {
  bgSessionRequest("probe-banner-session-set", { probe, landing, pageScope }, callback);
}

function clearProbeBannerSessionViaBackground(callback) {
  bgSessionRequest("probe-banner-session-clear", {}, callback || (() => {}));
}

function getProbeCacheViaBackground(callback) {
  bgSessionRequest("probe-cache-get", {}, (resp) => {
    callback(resp.entries || null, resp.error || null, resp.ok);
  });
}

function mergeProbeCacheViaBackground(entries, callback) {
  bgSessionRequest("probe-cache-merge", { entries }, callback || (() => {}));
}

function serializeProbeForBanner(probe) {
  const hydrated = hydrateProbeEvents(probe.events || [], probe);
  const sourceEvents = hydrated.length > 0 ? hydrated : (probe.events || []);
  return {
    label: probe.label || "",
    fromUrl: probe.fromUrl || "",
    toUrl: probe.toUrl || location.href,
    frameUrl: probe.frameUrl || probe.fromUrl || "",
    pageUrl: probe.pageUrl || probe.fromUrl || location.href,
    elementKey: probe.elementKey || "",
    events: sourceEvents.map(probeEventToStored),
    navigated: !!(probe.navigated || (probe.toUrl && probe.fromUrl && !urlsMatch(probe.fromUrl, probe.toUrl))),
    armedAt: probe.armedAt || probe.at || 0,
    at: probe.at || Date.now(),
  };
}

function persistProbeBannerSession(probe, { landing = false } = {}) {
  const serialized = serializeProbeForBanner(probe);
  if (!serialized.events?.length) return;

  const runPersist = (tabId) => {
    if (!tabId) return;
    setProbeBannerSessionViaBackground({
      probe: serialized,
      landing: !!landing,
      pageScope: getProbeCacheScope(),
    }, (resp) => {
    });
  };

  if (cachedTabId != null) {
    runPersist(cachedTabId);
    return;
  }
  withTabId(runPersist);
}

function clearProbeBannerState() {
  clearProbeBannerSessionViaBackground();
}

function resetHoverIntent() {
  state.hoverIntentReady = false;
  hoverIntentOriginX = -1;
  hoverIntentOriginY = -1;
}

function noteHoverIntent(event) {
  if (state.hoverIntentReady || !event) return false;
  if (event.type === "pointerdown") {
    state.hoverIntentReady = true;
    return true;
  }
  if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return false;
  if (hoverIntentOriginX < 0) {
    hoverIntentOriginX = event.clientX;
    hoverIntentOriginY = event.clientY;
    return false;
  }
  const moved = Math.hypot(event.clientX - hoverIntentOriginX, event.clientY - hoverIntentOriginY);
  if (moved >= 8) {
    state.hoverIntentReady = true;
    return true;
  }
  return false;
}

function onHoverIntentPointerDown(event) {
  if (!state.active || isInspectorUi(event) || isDockOpen()) return;
  state.hoverIntentReady = true;
}

function restoreProbeBannerFromSession() {

  if (window.self !== window.top) return;

  if (isDockOpen()) {
    return;
  }

  const runRestore = (tabId) => {
    if (!tabId) {
      return;
    }
    getProbeBannerSessionViaBackground((saved, error) => {
      if (error) {
        return;
      }
      const scope = getProbeCacheScope();
      const captureHref = saved?.probe?.frameUrl || saved?.probe?.pageUrl || "";
      const frameMatch = !captureHref
        || urlsMatch(captureHref, location.href)
        || (window.self === window.top && probeCacheScopesMatch(saved?.pageScope, scope));
      if (!saved?.probe?.events?.length) return;
      if (!probeCacheScopesMatch(saved.pageScope, scope)) return;
      if (!frameMatch) return;
      if (ui.probeBanner?._probeData && !ui.probeBanner.classList.contains("hidden")) return;

      if (saved.probe.elementKey) {
        persistCtaProbeCacheFromProbe(saved.probe);
      }

      resetHoverIntent();
      hideHover({ force: true });
      ui.hoverRing?.classList.add("hidden");

      showProbeBannerDocked(saved.probe, {
        live: false,
        landing: saved.landing,
        alongsideCta: true,
        fromRestore: true,
      });
    });
  };

  if (cachedTabId != null) {
    runRestore(cachedTabId);
    return;
  }
  withTabId(runRestore);
}

function persistVisibleProbeBannerIfAny() {
  const banner = ui.probeBanner?._probeData;
  if (!banner || ui.probeBanner.classList.contains("hidden") || banner._live) return;
  persistProbeBannerSession(banner, {
    landing: !!(banner.navigated || (banner.toUrl && banner.fromUrl && !urlsMatch(banner.fromUrl, banner.toUrl))),
  });
}

function resetLiveProbeState() {
  clearTimeout(state.probeTimer);
  state.probeTimer = null;
  cancelProbeHoverArm();
  state.probeTarget = null;
  state.probeLockedTarget = null;
  state.probeEvents = [];
  state.probeLabel = "";
  state.probeArmedAt = 0;
  state.probeStartUrl = "";
  state.probeNavigated = false;
  state.probeSessionActive = false;
  state.recentProbeCanonical = [];
  state.ingestedProbeIds = new Set();
}

function loadProbeCacheFromSession(done) {
  withTabId((tabId) => {
    if (!tabId) {
      done?.();
      return;
    }

    getProbeCacheViaBackground((entries) => {
      if (entries) {
        state.probeCacheByKey = new Map(Object.entries(entries));
      }
      done?.();
    });
  });
}

function persistCtaProbeCache(el, events, meta = {}) {
  if (!(el instanceof Element)) return;

  const fromUrl = meta.fromUrl || state.probeStartUrl || location.href;
  const interactions = filterInteractionProbeEvents(events, { ...meta, fromUrl });
  const allEvents = withProbeTriggers(
    (events || []).map((event) => ({
      ...event,
      type: event.type || "probed",
      detail: event.detail || event.payload,
    })),
    {
      armedAt: meta.armedAt || meta.at || 0,
      startUrl: fromUrl,
      navigated: !!(meta.toUrl && fromUrl && !urlsMatch(fromUrl, meta.toUrl)),
    },
  ).filter((event) => isUsefulEvent(event) && event.trigger !== "automated");

  const toUrl = meta.toUrl || location.href;
  const elementKey = buildElementProbeKey(el);
  const ctaFingerprint = getCtaFingerprint(el);
  const fullProbe = {
    label: meta.label || getElementLabel(el),
    fromUrl,
    toUrl,
    frameUrl: fromUrl,
    pageUrl: fromUrl,
    elementKey,
    events: allEvents.map(probeEventToStored),
    navigated: !!(toUrl && fromUrl && !urlsMatch(fromUrl, toUrl)),
    armedAt: meta.armedAt || state.probeArmedAt || 0,
    at: meta.at || Date.now(),
  };

  const cacheKey = getProbeCacheKeyForEntry(elementKey, fromUrl);
  state.probeCacheByKey.set(cacheKey, {
    label: fullProbe.label,
    pageUrl: getProbeCacheScopeForUrl(fromUrl),
    elementKey,
    ctaFingerprint,
    events: interactions.map(probeEventToStored),
    fullProbe,
    updatedAt: Date.now(),
  });

  if (interactions.length) {
    tagProbeDataset(el, interactions);
  }
  scheduleProbeCacheSave({ immediate: true });
}

function getProbeCacheEntryForElement(el) {
  const exactKey = getProbeCacheKey(el);
  const exact = state.probeCacheByKey.get(exactKey);
  if (exact) {
    return exact;
  }

  const scope = getProbeCacheScope();
  const hoveredKey = buildElementProbeKey(el);
  const hoveredFingerprint = getCtaFingerprint(el);
  const fingerprintMatches = [];

  for (const [key, entry] of state.probeCacheByKey) {
    if (!key.startsWith(`${scope}::`)) continue;
    if (entry.elementKey === hoveredKey) {
      return entry;
    }
    const entryFingerprint = entry.ctaFingerprint || fingerprintFromProbeKey(entry.elementKey);
    if (hoveredFingerprint && entryFingerprint && entryFingerprint === hoveredFingerprint) {
      fingerprintMatches.push({ key, entry, entryFingerprint });
    }
  }

  if (fingerprintMatches.length === 1) {
    const { entry } = fingerprintMatches[0];
    return entry;
  }

  return null;
}

function getFullProbeForElement(el) {
  return getProbeCacheEntryForElement(el)?.fullProbe || null;
}

function reloadProbeCacheFromSession(done) {
  withTabId((tabId) => {
    if (!tabId) {
      done?.();
      return;
    }
    getProbeCacheViaBackground((entries) => {
      if (entries) {
        state.probeCacheByKey = new Map(Object.entries(entries));
      }
      done?.();
    });
  });
}

function syncProbeCacheFromLanding({ showBanner = false } = {}) {
  if (window.self !== window.top) return;

  globalThis.__GMI__.sendMessage({ type: "probe-landing-sync" }, (resp) => {
    if (chrome.runtime.lastError || !resp?.ok || !resp.probe?.events?.length) return;

    persistCtaProbeCacheFromProbe(resp.probe);

    const navigated = !!(resp.probe.toUrl && resp.probe.fromUrl && !urlsMatch(resp.probe.fromUrl, resp.probe.toUrl));
    const onOrigin = resp.probe.fromUrl && urlsMatch(resp.probe.fromUrl, location.href);
    const onDestination = resp.probe.toUrl && urlsMatch(resp.probe.toUrl, location.href);


    if (onOrigin && ui.probeBanner?._probeData?.navigated) {
      hideProbeBanner({ force: true, clearPersisted: false });
      return;
    }

    if (showBanner && navigated && onDestination) {
      showProbeLandingBanner(resp.probe);
    }
  });
}

function dismissLandingProbeOnOrigin() {
  if (!isProbeLandingBannerActive()) return false;
  const banner = ui.probeBanner?._probeData;
  if (!banner?.fromUrl || ui.probeBanner.classList.contains("hidden")) return false;
  if (!urlsMatch(banner.fromUrl, location.href)) return false;
  hideProbeBanner({ force: true, clearPersisted: true });
  return true;
}

function showFullProbeBannerForElement(el, { live = false } = {}) {
  const probe = getFullProbeForElement(el);
  if (!probe?.events?.length) return false;
  showProbeBannerDocked(probe, {
    live,
    landing: probe.navigated,
    alongsideCta: true,
  });
  return true;
}

function tryShowCachedCtaProbe(el, { retried = false } = {}) {
  const entry = getProbeCacheEntryForElement(el);
  const fullProbe = entry?.fullProbe || getFullProbeForElement(el);
  const events = fullProbe?.events?.length
    ? fullProbe.events.map((event) => ({ ...event, type: "probed" }))
    : entry?.events?.length
      ? entry.events.map((event) => ({ ...event, type: "probed" }))
      : getStoredProbeEvents(el);

  if (!events.length && !fullProbe?.events?.length) {
    if (!retried) {
      syncProbeCacheFromLanding();
      reloadProbeCacheFromSession(() => {
        tryShowCachedCtaProbe(el, { retried: true });
      });
    }
    return false;
  }

  if (isPinnedProbeResultActive() && state.hoverTarget === el) {
    showCtaProbeTooltip(el, buildCtaProbePayload(el, { entry, events, fullProbe }), { pinned: true });
    return true;
  }

  const ctaProbe = buildCtaProbePayload(el, { entry, events, fullProbe });
  if (ctaProbe.events?.length) {
    showCtaProbeTooltip(el, ctaProbe, { pinned: true });
  }

  const bannerPinned = isPinnedProbeResultActive();
  if (!bannerPinned) {
    if (fullProbe?.events?.length) {
      showProbeBannerDocked(fullProbe, { landing: fullProbe.navigated, alongsideCta: true });
    } else if (events.length) {
      showProbeBannerDocked({
        label: "",
        fromUrl: ctaProbe.fromUrl,
        toUrl: ctaProbe.toUrl,
        events: ctaProbe.events,
        at: ctaProbe.at,
      }, { live: false, alongsideCta: true });
    }
  }

  state.hoverTarget = el;
  return events.length > 0 || !!fullProbe?.events?.length;
}

function syncProbeLandingOnInit() {
  syncProbeCacheFromLanding({ showBanner: true });
}

function showProbeLandingBanner(probe) {
  if (!probe?.events?.length) return;
  if (probe.fromUrl && urlsMatch(probe.fromUrl, location.href)) return;

  if (probe.elementKey && probe.events?.length) {
    persistCtaProbeCacheFromProbe(probe);
  }

  showProbeBannerDocked(probe, { live: false, landing: true });
}

function persistCtaProbeCacheFromProbe(probe) {
  if (!probe.elementKey) return;

  const hydrated = hydrateProbeEvents(probe.events, probe);
  const interactions = hydrated.filter((event) => event.trigger === "interaction");
  const pageUrl = probe.pageUrl || probe.fromUrl || location.href;
  const cacheKey = getProbeCacheKeyForEntry(probe.elementKey, pageUrl);
  const ctaFingerprint = fingerprintFromProbeKey(probe.elementKey);

  state.probeCacheByKey.set(cacheKey, {
    label: probe.label || "",
    pageUrl: getProbeCacheScopeForUrl(pageUrl),
    elementKey: probe.elementKey,
    ctaFingerprint,
    events: interactions.map(probeEventToStored),
    fullProbe: {
      label: probe.label || "",
      fromUrl: probe.fromUrl || "",
      toUrl: probe.toUrl || "",
      frameUrl: probe.frameUrl || probe.fromUrl || "",
      pageUrl,
      elementKey: probe.elementKey,
      events: hydrated.map(probeEventToStored),
      navigated: probe.navigated || !!(probe.toUrl && probe.fromUrl && !urlsMatch(probe.fromUrl, probe.toUrl)),
      armedAt: probe.armedAt || probe.at || 0,
      at: probe.at || Date.now(),
    },
    updatedAt: probe.at || Date.now(),
  });
  scheduleProbeCacheSave({ immediate: true });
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
    ".gmi-tooltip-head{background:#1a1f28;border:1px solid #2b3240;border-radius:8px;padding:8px 10px;margin-bottom:8px}",
    ".gmi-probe-banner-head{background:#1a1f28;border:1px solid #2b3240;border-radius:8px;padding:8px 10px}",
    ".gmi-tooltip-title-row{display:flex;align-items:center;gap:6px;min-width:0}",
    ".gmi-tooltip-title{font-size:12px;font-weight:700;color:#f3f4f6;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".gmi-probe-banner-title{font-size:12px;font-weight:700;color:#f3f4f6;line-height:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".gmi-probe-route-compact{margin-top:4px;padding:4px 8px;background:#1f2430;border:1px solid #3d4654;border-radius:6px;font-family:ui-monospace,monospace;font-size:9px;color:#8ab4ff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".gmi-tooltip-events,.gmi-probe-banner-body{display:flex;flex-direction:column;gap:6px}",
    ".gmi-tooltip-row,.gmi-probe-row{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;color:#c9d1d9}",
    ".gmi-probe-row{padding:6px 8px;background:#1a1f28;border:1px solid #2b3240;border-radius:8px}",
    ".gmi-probe-name{font-weight:600;font-size:12px;color:#f3f4f6;word-break:break-word}",
    ".gmi-hover-event-row{align-items:center;gap:8px}",
    ".gmi-probe-event-btn{width:100%;text-align:left;cursor:pointer;pointer-events:auto;font:inherit;color:inherit}",
    ".gmi-probe-event-btn:hover{background:#1f2a3d;border-color:#4285f4}",
    ".gmi-probe-tags{display:flex;flex-wrap:wrap;gap:4px;justify-content:flex-end}",
    ".gmi-tag{font-size:9px;padding:2px 6px;border-radius:999px;font-weight:700;text-transform:uppercase;flex-shrink:0}",
    ".gmi-tag.gtm{background:rgba(52,168,83,.22);color:#81c995}",
    ".gmi-tag.ga4{background:rgba(66,133,244,.22);color:#8ab4ff}",
    ".gmi-tag.moe{background:rgba(255,107,53,.22);color:#ffb899}",
    ".gmi-tag.segment{background:rgba(73,196,181,.22);color:#7ee8dc}",
    ".gmi-tag.amplitude,.gmi-tag.meta{background:rgba(66,133,244,.22);color:#8ab4ff}",
    ".gmi-tag.custom{background:rgba(255,193,7,.22);color:#ffd866}",
    ".gmi-tag.other,.gmi-tag.vendor{background:rgba(108,117,125,.22);color:#adb5bd}",
    ".gmi-tooltip-empty{font-size:11px;color:#9aa4b2;font-style:italic}",
    ".gmi-probe-banner{pointer-events:auto;position:fixed;bottom:16px;right:16px;width:min(92vw,340px);max-height:min(50vh,360px);padding:12px;background:#12151c;border:1px solid #4285f4;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.55);color:#e8ecf1;z-index:2147483647;overflow:hidden;display:flex;flex-direction:column;gap:8px}",
    ".gmi-probe-banner-dragging{cursor:grabbing;user-select:none}",
    ".gmi-probe-banner-drag{pointer-events:auto;background:transparent;border:none;color:#6b7280;font-size:14px;line-height:1;padding:0;cursor:grab;border-radius:6px;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px}",
    ".gmi-probe-banner-drag:hover{color:#9aa4b2;background:rgba(255,255,255,.06)}",
    ".gmi-probe-banner-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-shrink:0}",
    ".gmi-probe-banner-head-live{align-items:center}",
    ".gmi-probe-banner-head-text{min-width:0;flex:1;display:flex;flex-direction:column;justify-content:center;gap:4px}",
    ".gmi-probe-banner-head-live .gmi-probe-banner-head-text{flex-direction:row;align-items:center}",
    ".gmi-probe-banner-title-row{display:flex;align-items:center;gap:8px;min-width:0;min-height:28px}",
    ".gmi-probe-dismiss{background:transparent;border:none;color:#9aa4b2;font-size:18px;line-height:1;padding:0;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:6px}",
    ".gmi-probe-dismiss:hover{color:#f3f4f6;background:rgba(255,255,255,.06)}",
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
    restoreProbeBannerFromSession();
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

function applyProbeBannerPosition() {
  if (!ui.probeBanner) return;
  if (state.probeBannerPos?.top != null && state.probeBannerPos?.left != null) {
    const margin = 8;
    const maxLeft = Math.max(margin, window.innerWidth - ui.probeBanner.offsetWidth - margin);
    const maxTop = Math.max(margin, window.innerHeight - ui.probeBanner.offsetHeight - margin);
    const top = Math.max(margin, Math.min(state.probeBannerPos.top, maxTop));
    const left = Math.max(margin, Math.min(state.probeBannerPos.left, maxLeft));
    ui.probeBanner.style.top = `${top}px`;
    ui.probeBanner.style.left = `${left}px`;
    ui.probeBanner.style.bottom = "auto";
    ui.probeBanner.style.right = "auto";
  } else {
    ui.probeBanner.style.top = "auto";
    ui.probeBanner.style.left = "auto";
    ui.probeBanner.style.bottom = "16px";
    ui.probeBanner.style.right = "16px";
  }
}

function persistProbeBannerPosition() {
  chrome.storage.local.set({
    gmiProbeBannerState: {
      top: state.probeBannerPos?.top ?? null,
      left: state.probeBannerPos?.left ?? null,
    },
  });
}

function loadProbeBannerState() {
  chrome.storage.local.get(["gmiProbeBannerState"], (data) => {
    if (chrome.runtime.lastError || !data.gmiProbeBannerState) return;
    const saved = data.gmiProbeBannerState;
    if (saved.top != null && saved.left != null) {
      state.probeBannerPos = { top: saved.top, left: saved.left };
    }
    applyProbeBannerPosition();
  });
}

function initProbeBannerDrag() {
  if (!ui.probeBanner || ui.probeBanner._dragReady) return;
  ui.probeBanner._dragReady = true;

  let dragging = false;
  let startX = 0;
  let startY = 0;
  let startLeft = 0;
  let startTop = 0;

  ui.probeBanner.addEventListener("pointerdown", (event) => {
    const handle = event.target.closest(".gmi-probe-banner-drag");
    if (!handle) return;
    event.preventDefault();
    event.stopPropagation();
    dragging = true;
    handle.setPointerCapture(event.pointerId);
    const rect = ui.probeBanner.getBoundingClientRect();
    startX = event.clientX;
    startY = event.clientY;
    startLeft = rect.left;
    startTop = rect.top;
    ui.probeBanner.style.bottom = "auto";
    ui.probeBanner.style.right = "auto";
    ui.probeBanner.style.left = `${startLeft}px`;
    ui.probeBanner.style.top = `${startTop}px`;
    ui.probeBanner.classList.add("gmi-probe-banner-dragging");
  });

  ui.probeBanner.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    const nextLeft = Math.max(8, Math.min(startLeft + dx, window.innerWidth - ui.probeBanner.offsetWidth - 8));
    const nextTop = Math.max(8, Math.min(startTop + dy, window.innerHeight - ui.probeBanner.offsetHeight - 8));
    ui.probeBanner.style.left = `${nextLeft}px`;
    ui.probeBanner.style.top = `${nextTop}px`;
  });

  const finishDrag = (event) => {
    if (!dragging) return;
    dragging = false;
    ui.probeBanner.classList.remove("gmi-probe-banner-dragging");
    try {
      event.target.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    const rect = ui.probeBanner.getBoundingClientRect();
    state.probeBannerPos = { top: rect.top, left: rect.left };
    persistProbeBannerPosition();
  };

  ui.probeBanner.addEventListener("pointerup", finishDrag);
  ui.probeBanner.addEventListener("pointercancel", finishDrag);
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
  hideProbeBanner({ force: true, clearPersisted: true });
  ui.hoverRing?.classList.add("hidden");
  ui.toast?.classList.add("hidden");
}

function shouldHoldProbeResults() {
  return isPinnedProbeResultActive() || isProbeLandingBannerActive();
}

function isPinnedProbeResultActive() {
  const banner = ui.probeBanner?._probeData;
  return !!(banner && !banner._live && !ui.probeBanner.classList.contains("hidden"));
}

function isProbeResultTooltipActive() {
  if (ui.probeBanner?._probeData && !ui.probeBanner.classList.contains("hidden")) return true;
  const tip = ui.tooltip?._probeData;
  return !!(tip && !ui.tooltip.classList.contains("hidden"));
}

function buildCtaProbePayload(el, { entry, events, fullProbe } = {}) {
  return {
    label: entry?.label || fullProbe?.label || getElementLabel(el),
    fromUrl: fullProbe?.fromUrl || location.href,
    toUrl: fullProbe?.toUrl || location.href,
    events: fullProbe?.events?.length ? fullProbe.events : events,
    armedAt: fullProbe?.armedAt || fullProbe?.at || entry?.updatedAt || Date.now(),
    at: entry?.updatedAt || fullProbe?.at || Date.now(),
  };
}

function showCtaProbeTooltip(el, probe, { live = false, pinned = false, showRing = true } = {}) {
  if (!el || !document.contains(el)) return false;
  showProbeAtElement(el, probe, {
    live,
    pinned,
    interactionsOnly: false,
    hideRoute: true,
    hideTitle: true,
    showRing,
  });
  return true;
}

function isProbeLandingBannerActive() {
  return !!(ui.probeBanner?._probeData?.navigated && !ui.probeBanner.classList.contains("hidden"));
}

function scheduleProbeHoverArm(_el) {
  // Hover only previews targets — probe capture starts on pointerdown/click.
}

function cancelProbeHoverArm() {
  clearTimeout(probeHoverArmTimer);
  probeHoverArmTarget = null;
}

function isProbeCaptureActive() {
  if (!state.active || !state.probeMode || !state.probeTarget) return false;
  if (state.probeTimer) return true;
  if (!state.probeArmedAt) return false;
  return Date.now() - state.probeArmedAt < PROBE_MAX_MS;
}

function resolveProbeTargetFromEvent(event) {
  const path = event.composedPath?.() || [];
  for (const node of path) {
    if (!(node instanceof Element)) continue;
    if (node.closest("#ga-moe-inspector-root")) continue;
    const found = findProbeTarget(node);
    if (found) return found;
  }

  const x = event.clientX;
  const y = event.clientY;
  if (Number.isFinite(x) && Number.isFinite(y)) {
    for (const node of document.elementsFromPoint(x, y)) {
      if (!(node instanceof Element)) continue;
      if (node.closest("#ga-moe-inspector-root")) continue;
      const found = findProbeTarget(node);
      if (found) return found;
    }
  }

  const leaf = event.target instanceof Element ? event.target : null;
  return leaf ? findProbeTarget(leaf) : null;
}

function canReArmProbe(el) {
  if (shouldHoldProbeResults()) return false;
  if (!state.probeLockedTarget || state.probeEvents.length === 0) return true;
  return el === state.probeLockedTarget;
}

function handleProbeModeMouseMove(event) {
  dismissLandingProbeOnOrigin();

  const el = resolveProbeTargetFromEvent(event);

  if (el && (!isProbeCaptureActive() || el !== state.probeTarget)) {
    if (tryShowCachedCtaProbe(el)) {
      scheduleProbeHoverArm(el);
      return;
    }
  }

  if (isProbeCaptureActive()) {
    if (el && el !== state.probeTarget) {
      if (canReArmProbe(el)) {
        armProbe(el);
      } else {
        if (tryShowCachedCtaProbe(el)) return;
        state.hoverTarget = el;
        showHover(el, { preview: true });
      }
    } else if (el && state.probeTarget && document.contains(state.probeTarget)) {
      state.hoverTarget = el;
      showProbeRing(state.probeTarget);
      showLiveProbeAtTarget({ showRing: true });
    } else if (!el) {
      leaveHoverTarget();
      showLiveProbeAtTarget({ showRing: false });
    } else if (state.probeTarget && document.contains(state.probeTarget)) {
      showProbeRing(state.probeTarget);
      showLiveProbeAtTarget({ showRing: true });
    } else {
      showLiveProbeAtTarget({ showRing: false });
    }
    return;
  }

  if (shouldHoldProbeResults()) {
    const anchor = state.lastProbeAnchor || state.probeTarget;
    if (el && el !== anchor) {
      if (tryShowCachedCtaProbe(el)) return;
      state.hoverTarget = el;
      showHover(el, { preview: true });
      return;
    }
    if (el && anchor && el === anchor && isPinnedProbeResultActive()) {
      state.hoverTarget = el;
      tryShowCachedCtaProbe(el);
      return;
    }
    if (!el) {
      leaveHoverTarget();
      return;
    }
    return;
  }

  if (el) {
    if (state.hoverTarget !== el) {
      state.hoverTarget = el;
      showHover(el);
    } else {
      scheduleTooltipPosition(el);
    }
    scheduleProbeHoverArm(el);
  } else {
    cancelProbeHoverArm();
    leaveHoverTarget();
  }
}

function onDocumentMouseMove(event) {
  if (!state.active || isInspectorUi(event) || isDockOpen()) return;

  noteHoverIntent(event);
  if (!state.hoverIntentReady) return;

  if (state.probeMode) {
    if (event.type === "mousemove") {
      const now = performance.now();
      if (
        now - lastPointerMoveAt < 50 &&
        Math.abs(event.clientX - lastPointerMoveX) < 2 &&
        Math.abs(event.clientY - lastPointerMoveY) < 2
      ) {
        return;
      }
    } else if (event.type === "pointermove") {
      lastPointerMoveAt = performance.now();
      lastPointerMoveX = event.clientX;
      lastPointerMoveY = event.clientY;
    }
    handleProbeModeMouseMove(event);
    return;
  }

  if (isProbeWindowActive()) {
    const anchor = state.probeTarget || state.lastProbeAnchor;
    const el = resolveProbeTargetFromEvent(event);
    if (el && anchor && el !== anchor) {
      if (tryShowCachedCtaProbe(el)) return;
      state.hoverTarget = el;
      showHover(el, { preview: true });
      return;
    }
    if (el && anchor && el === anchor) {
      state.hoverTarget = el;
      showLiveProbeAtTarget({ showRing: true });
      return;
    }
    if (!el) {
      leaveHoverTarget();
    }
    return;
  }

  const el = resolveProbeTargetFromEvent(event);
  if (el === state.hoverTarget) {
    scheduleTooltipPosition(el);
    return;
  }

  state.hoverTarget = el;
  if (el) {
    if (!tryShowCachedCtaProbe(el)) showHover(el);
  } else {
    leaveHoverTarget();
  }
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
  if (/\/ user$/.test(source)) return true;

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

  if (typeof p.eventName === "string" && p.eventName) return p.eventName;
  if (Array.isArray(p.args) && typeof p.args[0] === "string" && p.via === "sdk") return p.args[0];
  if (Array.isArray(p.args) && typeof p.args[1] === "string" && p.via === "sdk") return p.args[1];

  if (kind && !INTERNAL_EVENTS.has(kind) && !MOE_METHOD_KINDS.has(kind)) return kind;

  if (typeof p.event === "string" && p.event) return p.event;
  if (typeof p.eventName === "string" && p.eventName) return p.eventName;
  if (typeof p.event_name === "string" && p.event_name) return p.event_name;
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

function isCommerceInteractionEvent(name) {
  const n = String(name || "").toLowerCase().replace(/[\s-]+/g, "_");
  return /add_to_cart|add_to_bag|add_to_wishlist|remove_from_cart|begin_checkout|purchase|view_item|select_item|view_cart|add_to|cart_|_cart|checkout|buy_now|atc|product_click|item_click|sku_add|sku_click|add_product|product_add|increment_cart|decrement_cart|update_cart|added_to_cart|product_added|addtocart|cart_addition|cart_update|product_viewed|select_promotion/.test(n);
}

function dedupeProbeEventsById(events) {
  const seen = new Set();
  return (events || []).filter((event) => {
    if (!event?.id) return true;
    if (seen.has(event.id)) return false;
    seen.add(event.id);
    return true;
  });
}

function rememberProbeCanonical(tracked) {
  const at = tracked.capturedAt || Date.now();
  state.recentProbeCanonical.push({
    canonical: probeEventCanonicalFingerprint(tracked),
    at,
  });
  if (state.recentProbeCanonical.length > 48) {
    state.recentProbeCanonical.splice(0, state.recentProbeCanonical.length - 48);
  }
  const cutoff = at - PROBE_RELAY_DEDUPE_MS * 2;
  state.recentProbeCanonical = state.recentProbeCanonical.filter((entry) => entry.at >= cutoff);
}

function isDuplicateProbeIngest(tracked, events = state.probeEvents) {
  if (tracked.id && (state.ingestedProbeIds.has(tracked.id) || events.some((event) => event.id === tracked.id))) {
    return true;
  }

  const canonical = probeEventCanonicalFingerprint(tracked);
  const at = tracked.capturedAt || Date.now();
  if (state.recentProbeCanonical.some(
    (entry) => entry.canonical === canonical && Math.abs(at - entry.at) <= PROBE_RELAY_DEDUPE_MS,
  )) {
    return true;
  }

  return isRelayDuplicateProbeEvent(tracked, events);
}

const PROBE_FINGERPRINT_OMIT = new Set([
  "id", "uuid", "event_id", "eventid", "timestamp", "capturedat", "client_timestamp",
  "gtm.uniqueeventid",
]);

function normalizeProbePayload(raw) {
  if (!raw || typeof raw !== "object") return {};
  if (Array.isArray(raw)) {
    if (raw[0] === "event") {
      const params = raw[2];
      return {
        event: raw[1] || "",
        ...(params && typeof params === "object" ? params : {}),
      };
    }
    return { event: raw[0] || "" };
  }

  if (raw[0] === "event" || raw["0"] === "event") {
    const params = raw[2] ?? raw["2"];
    return {
      event: raw[1] ?? raw["1"] ?? "",
      ...(params && typeof params === "object" ? params : {}),
    };
  }

  if (Array.isArray(raw.args) && raw.args.length > 0) {
    const head = raw.args[0];
    const eventName = typeof head === "string"
      ? head
      : head?.event_name || head?.eventName || head?.name || "";
    const params = raw.args[1];
    return {
      event: eventName || raw.event || raw.event_name || raw.name || "",
      ...(params && typeof params === "object" ? params : {}),
    };
  }

  return { ...raw };
}

function probeEventCanonicalFingerprint(event) {
  const name = eventDisplayName(event);
  const source = event.source || "";
  const normalized = normalizeProbePayload(event.detail ?? event.payload ?? {});
  const params = { ...normalized };
  delete params.event;
  delete params.event_name;
  delete params.eventName;
  delete params.name;
  delete params.en;
  delete params.kind;
  delete params.method;
  delete params.url;
  return `${name}|${source}|${stableProbeFingerprint(params)}`;
}

function stableProbeFingerprint(value, depth = 0) {
  if (value == null || depth > 10) return JSON.stringify(value);
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableProbeFingerprint(item, depth + 1)).join(",")}]`;
  }
  const keys = Object.keys(value)
    .filter((key) => !PROBE_FINGERPRINT_OMIT.has(String(key).toLowerCase()))
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableProbeFingerprint(value[key], depth + 1)}`).join(",")}}`;
}

function isRelayDuplicateProbeEvent(candidate, events, { windowMs = PROBE_RELAY_DEDUPE_MS } = {}) {
  const canonical = probeEventCanonicalFingerprint(candidate);
  const paramsFp = probeEventParamsFingerprint(candidate);
  const source = candidate.source || "";
  const at = candidate.capturedAt || Date.now();
  return events.some((event) => {
    const prevAt = event.capturedAt || 0;
    if (Math.abs(at - prevAt) > windowMs) return false;
    if (probeEventCanonicalFingerprint(event) === canonical) return true;
    return (event.source || "") === source && probeEventParamsFingerprint(event) === paramsFp;
  });
}

function probeEventParamsFingerprint(event) {
  const name = eventDisplayName(event);
  const normalized = normalizeProbePayload(event.detail ?? event.payload ?? {});
  const params = { ...normalized };
  delete params.event;
  delete params.event_name;
  delete params.eventName;
  delete params.name;
  delete params.en;
  delete params.kind;
  delete params.method;
  delete params.url;
  return `${name}|${stableProbeFingerprint(params)}`;
}

function probeEventOccurrenceBucket(event) {
  const trigger = event.trigger || "interaction";
  const at = probeEventTimestamp(event) || Date.now();
  const name = canonicalEventName(event);
  const timeBucket = Math.floor(at / PROBE_OCCURRENCE_BUCKET_MS);

  if (isCommerceInteractionEvent(eventDisplayName(event))) {
    return `${trigger}|${probeEventParamsFingerprint(event)}|${timeBucket}`;
  }

  return `${trigger}|${name}|${timeBucket}`;
}

function dedupeRelayOnlyProbeEvents(events) {
  const kept = [];
  for (const event of sortProbeEventsNewestFirst(events)) {
    if (!isRelayDuplicateProbeEvent(event, kept)) kept.push(event);
  }
  return kept;
}

function collapseProbeOccurrences(events, probeCtx) {
  const buckets = new Map();
  for (const event of sortProbeEventsNewestFirst(events)) {
    const bucketKey = probeEventOccurrenceBucket(event);
    if (!buckets.has(bucketKey)) buckets.set(bucketKey, []);
    buckets.get(bucketKey).push(event);
  }

  const collapsed = [];
  for (const bucketEvents of buckets.values()) {
    const { interactions, pageviews } = splitProbeEvents(bucketEvents, { ctx: probeCtx });
    collapsed.push(...collapseEventsByName(interactions));
    collapsed.push(...collapseEventsByName(pageviews));
  }
  return sortProbeEventsNewestFirst(collapsed);
}

function prepareProbePanelListed(events, probeMeta) {
  const probeCtx = {
    armedAt: probeMeta.armedAt || probeMeta.at || 0,
    startUrl: probeMeta.fromUrl || probeMeta.frameUrl || "",
    navigated: !!(probeMeta.toUrl && probeMeta.fromUrl && !urlsMatch(probeMeta.fromUrl, probeMeta.toUrl)),
  };
  const cleaned = dedupeRelayOnlyProbeEvents(
    dedupeProbeEventsById(listProbePanelEvents(events, probeMeta)),
  );
  return collapseProbeOccurrences(cleaned, probeCtx);
}

function isMoePageViewEvent(event) {
  const p = event.detail || event.payload || {};
  const name = eventDisplayName(event).toLowerCase();
  if (isCommerceInteractionEvent(name)) return false;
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

  if (isCommerceInteractionEvent(name) || isCommerceInteractionEvent(kind)) return "interaction";
  if (event.trigger === "interaction") return "interaction";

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
    if (isCommerceInteractionEvent(name)) return "interaction";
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

function probeEventTimestamp(event) {
  const p = event.detail || event.payload || {};
  return event.capturedAt || p.timestamp || 0;
}

function sortProbeEventsNewestFirst(events) {
  return [...(events || [])].sort((a, b) => probeEventTimestamp(b) - probeEventTimestamp(a));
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
  const clicks = collapseEventsByName(sortProbeEventsNewestFirst(interactions));
  const pages = collapseEventsByName(sortProbeEventsNewestFirst(pageviews));
  const rows = [
    ...clicks.slice(0, 8).map((event) => renderProbeEventRow(event, "⚡")),
    ...pages.slice(0, 8).map((event) => renderProbeEventRow(event, "◎")),
  ].slice(0, 10);

  if (rows.length === 0) {
    return `<div class="gmi-tooltip-empty">${escapeHtml(emptyLabel)}</div>`;
  }
  return rows.join("");
}

function listProbePanelEvents(events, probeMeta = {}) {
  const probeCtx = {
    armedAt: probeMeta.armedAt || probeMeta.at || 0,
    startUrl: probeMeta.fromUrl || probeMeta.frameUrl || "",
    navigated: !!(probeMeta.toUrl && probeMeta.fromUrl && !urlsMatch(probeMeta.fromUrl, probeMeta.toUrl)),
  };
  const listed = withProbeTriggers(events || [], probeCtx).filter(
    (event) => isUsefulEvent(event) && event.trigger !== "automated",
  );
  return listed;
}

function renderProbeEventListAll(events, probeMeta, { emptyLabel = "No useful events captured", limit = 30 } = {}) {
  const listed = prepareProbePanelListed(events, probeMeta);
  const rows = listed
    .map((event) => renderProbeEventRow(event, event.trigger === "pageview" ? "◎" : "⚡"))
    .slice(0, limit);

  if (rows.length === 0) {
    return `<div class="gmi-tooltip-empty">${escapeHtml(emptyLabel)}</div>`;
  }
  return rows.join("");
}

function buildProbeContent(probe, { live = false, interactionsOnly = false, listAllEvents = false } = {}) {
  const events = live ? state.probeEvents : hydrateProbeEvents(probe.events, probe);
  const probeCtx = {
    armedAt: probe.armedAt || probe.at || 0,
    startUrl: probe.fromUrl || probe.frameUrl || "",
    navigated: !!(probe.toUrl && probe.fromUrl && !urlsMatch(probe.fromUrl, probe.toUrl)),
  };
  let body;
  let hasResults = false;
  if (listAllEvents && !live) {
    const listed = listProbePanelEvents(events, probeCtx);
    hasResults = listed.length > 0;
    body = renderProbeEventListAll(events, probeCtx, {
      emptyLabel: "No useful events captured",
    });
  } else if (listAllEvents && live) {
    const listed = listProbePanelEvents(events, probeCtx);
    hasResults = listed.length > 0;
    body = renderProbeEventListAll(events, probeCtx, {
      emptyLabel: "Waiting for events…",
    });
  } else {
    let { interactions, pageviews } = splitProbeEvents(events, { ctx: probeCtx });
    if (interactionsOnly) {
      pageviews = [];
    } else if (!live && interactions.length === 0 && pageviews.length === 0 && events.length > 0) {
      interactions = withProbeTriggers(events, probeCtx).filter((event) => event.trigger !== "automated");
    }
    hasResults = interactions.length > 0 || pageviews.length > 0;
    body = renderProbeEventList(interactions, pageviews, {
      emptyLabel: live ? "Waiting for events…" : "No useful events captured",
    });
  }

  return {
    body,
    probeCtx,
    navigated: probeCtx.navigated,
    fromUrl: shortPageUrl(probe.fromUrl || probe.frameUrl),
    toUrl: shortPageUrl(probe.toUrl || location.href),
    hasResults,
  };
}

function renderCompactRoute(fromUrl, toUrl, navigated) {
  if (!navigated || !fromUrl || !toUrl) return "";
  return `<div class="gmi-probe-route-compact" title="${escapeHtml(fromUrl)} → ${escapeHtml(toUrl)}">${escapeHtml(fromUrl)} → ${escapeHtml(toUrl)}</div>`;
}

function showProbeAtElement(el, probe, { live = false, pinned = false, interactionsOnly = false, hideRoute = false, hideTitle = false, showRing = true } = {}) {
  if (isDockOpen()) return;
  if (!ui.tooltip) return;

  const useInteractionsOnly = interactionsOnly;
  const { body, navigated, fromUrl, toUrl } = buildProbeContent(probe, {
    live,
    interactionsOnly: useInteractionsOnly,
    listAllEvents: false,
  });
  const title = truncateText(probe.label || (live ? "Probing…" : "Last probe"), 48);
  const showDismiss = pinned && !live;
  const showRoute = !hideRoute && navigated && !useInteractionsOnly;

  const headHtml = hideTitle
    ? ""
    : `<div class="gmi-tooltip-head">
        <div class="gmi-tooltip-title-row">
          ${live ? '<span class="gmi-probe-live-dot"></span>' : ""}
          <div class="gmi-tooltip-title">${escapeHtml(title)}</div>
          ${showDismiss ? '<button type="button" class="gmi-probe-dismiss" data-action="dismiss-probe-result" title="Dismiss">×</button>' : ""}
        </div>
        ${showRoute ? renderCompactRoute(fromUrl, toUrl, navigated) : ""}
      </div>`;

  ui.tooltip.innerHTML = `
    ${headHtml}
    <div class="gmi-tooltip-events">${body}</div>
  `;
  ui.tooltip.classList.add("gmi-tooltip-probe");
  ui.tooltip.classList.remove("hidden");
  ui.tooltip._probeData = { ...probe, _live: live, pinned: showDismiss, shownAt: Date.now() };

  if (showRing && el && document.contains(el)) {
    showProbeRing(el);
    requestAnimationFrame(() => positionTooltip(el, { preferBelow: true }));
  } else if (el && document.contains(el)) {
    requestAnimationFrame(() => positionTooltip(el, { preferBelow: true }));
  } else {
    hideHoverRing();
  }
}

function countDisplayProbeEvents(events, probeMeta = {}, { listAll = false } = {}) {
  const sourceEvents = listAll
    ? prepareProbePanelListed(events || [], probeMeta)
    : (events || []);
  return sourceEvents.length;
}

function showLiveProbeAtTarget({ showRing = true } = {}) {
  if (isDockOpen()) return;
  if (!isProbeCaptureActive() && state.probeEvents.length === 0) return;

  const payload = buildProbeBannerPayload();
  const el = state.probeTarget;
  const anchorLive = !!(el && document.contains(el));
  const live = isProbeCaptureActive();

  if (anchorLive) {
    showCtaProbeTooltip(el, payload, { live, showRing });
  } else {
    hideHoverRing();
  }

  if (live || state.probeEvents.length > 0) {
    showProbeBannerDocked(payload, { live, alongsideCta: true });
  }
}

function showLastProbeNearAnchor(probe) {
  if (isDockOpen()) return;
  const allEvents = probe.events || [];
  const navigated = probe.navigated || !!(probe.toUrl && probe.fromUrl && !urlsMatch(probe.fromUrl, probe.toUrl));
  const el = state.lastProbeAnchor;

  if (el && document.contains(el) && allEvents.length) {
    persistCtaProbeCache(el, allEvents, probe);
    showCtaProbeTooltip(el, probe, { pinned: true });
  }

  if (allEvents.length) {
    showProbeBannerDocked(probe, { live: false, landing: navigated, alongsideCta: true });
    return;
  }
  showProbeBannerDocked(probe, { live: false, landing: true });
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
  if (source.startsWith("Segment") && !source.includes("network")) return 3;
  if (source.startsWith("Amplitude") && !source.includes("network")) return 3;
  if (source.startsWith("Mixpanel") && !source.includes("network")) return 3;
  if (source.startsWith("PostHog") && !source.includes("network")) return 3;
  if (source.startsWith("Meta Pixel") && !source.includes("network")) return 3;
  if (source.startsWith("Custom /")) return 4;
  if (source.startsWith("GTM")) return 5;
  if (source.startsWith("GA4 / network")) return 8;
  if (source.startsWith("GA /")) return 9;
  if (source.includes("network")) return 10;
  if (source === "Other / network") return 11;
  return 7;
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
  if (tag === "SEG" || tag === "AMP" || tag === "MP" || tag === "PH" || tag === "META") return 4;
  if (tag === "CUSTOM") return 5;
  if (tag.startsWith("GTM")) return 6;
  if (tag === "NET") return 9;
  if (tag === "OTHER") return 10;
  return 7;
}

function tagClassForShort(tag) {
  if (tag.startsWith("GTM")) return "gtm";
  if (tag === "GA4" || tag === "GA" || tag === "NET") return "ga4";
  if (tag === "MOE") return "moe";
  if (tag === "SEG") return "segment";
  if (tag === "AMP") return "amplitude";
  if (tag === "MP") return "mixpanel";
  if (tag === "PH") return "posthog";
  if (tag === "META") return "meta";
  if (tag === "ADOBE" || tag === "RS" || tag === "SP") return "vendor";
  if (tag === "CUSTOM") return "custom";
  if (tag === "OTHER") return "other";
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
  const merged = sortProbeEventsNewestFirst([
    ...rest,
    ...collapseEventsByName(interactions),
    ...collapseEventsByName(pageviews),
  ]);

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
      return `<div class="gmi-tooltip-row gmi-hover-event-row${dim}"><span>${prefix}${escapeHtml(name)}</span>${sourceHtml}</div>`;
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

function hideHoverRing() {
  ui.hoverRing?.classList.add("hidden");
}

function clearHoverHighlight({ keepPinnedTooltip = true } = {}) {
  state.hoverTarget = null;
  hideHoverRing();
  if (!keepPinnedTooltip) hideHover({ force: true });
}

function leaveHoverTarget() {
  if (ui.tooltip?._probeData && !ui.tooltip.classList.contains("hidden")) {
    ui.tooltip.classList.add("hidden");
    ui.tooltip.classList.remove("gmi-tooltip-probe");
    delete ui.tooltip._probeData;
    hideHoverRing();
    state.hoverTarget = null;
    if (ui.probeBanner?._probeData && !ui.probeBanner.classList.contains("hidden")) return;
  }

  if (isProbeCaptureActive()) {
    clearHoverHighlight({ keepPinnedTooltip: true });
    showLiveProbeAtTarget({ showRing: false });
    return;
  }
  if (ui.probeBanner?._probeData && !ui.probeBanner.classList.contains("hidden")) {
    hideHoverRing();
    state.hoverTarget = null;
    return;
  }
  if (isProbeWindowActive()) {
    clearHoverHighlight({ keepPinnedTooltip: true });
    return;
  }
  hideHover();
}

function showHover(el, { probing = false, preview = false } = {}) {
  if (isDockOpen()) return;

  if (preview && (isProbeCaptureActive() || isPinnedProbeResultActive())) {
    if (tryShowCachedCtaProbe(el)) return;
    state.hoverTarget = el;
    if (el && document.contains(el)) showProbeRing(el);
    return;
  }

  if (!preview && (probing || isProbeWindowActive() || isProbeCaptureActive())) {
    if (state.probeTarget && document.contains(state.probeTarget)) {
      showLiveProbeAtTarget();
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

  const probeEvents = probing && state.probeEvents.length > 0
    ? state.probeEvents
    : item.allEvents;
  const eventsHtml = renderEventRows(probeEvents, { probing });

  ui.tooltip.innerHTML = `<div class="gmi-tooltip-events">${eventsHtml}</div>`;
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

function hideHover({ force = false } = {}) {
  if (!force && isProbeWindowActive()) return;
  state.hoverTarget = null;
  ui.hoverRing.classList.add("hidden");
  ui.tooltip.classList.add("hidden");
  ui.tooltip.classList.remove("gmi-tooltip-probe");
  delete ui.tooltip._probeData;
}

function onLayoutChange() {
  if (!state.active || isDockOpen()) return;
  if (isProbeCaptureActive()) {
    const onTarget = state.hoverTarget && state.hoverTarget === state.probeTarget;
    showLiveProbeAtTarget({ showRing: !!onTarget });
    return;
  }
  if (isProbeResultTooltipActive()) {
    applyProbeBannerPosition();
    const anchor = state.lastProbeAnchor || state.probeTarget;
    if (anchor && document.contains(anchor) && state.hoverTarget === anchor) {
      showProbeRing(anchor);
    }
    return;
  }
  if (!state.hoverTarget) return;
  showHover(state.hoverTarget);
}

function scheduleProbeFinalize({ fromClick = false } = {}) {
  if (state.probeTimer) clearTimeout(state.probeTimer);
  const elapsed = state.probeArmedAt ? Date.now() - state.probeArmedAt : 0;
  const delay = fromClick
    ? PROBE_WINDOW_MS
    : Math.min(PROBE_WINDOW_MS, Math.max(0, PROBE_MAX_MS - elapsed));
  if (delay <= 0) {
    state.probeTimer = null;
    finalizeProbe();
    return;
  }
  state.probeTimer = setTimeout(() => {
    state.probeTimer = null;
    finalizeProbe();
  }, delay);
}

function onProbeArm(event) {
  if (!state.active || !state.probeMode || isInspectorUi(event)) return;

  const el = resolveProbeTargetFromEvent(event);
  if (!el) return;

  cancelProbeHoverArm();
  armProbe(el);
}

function onDocumentClick(event) {
  if (!state.active || !state.probeMode || isInspectorUi(event)) return;

  const el = resolveProbeTargetFromEvent(event);
  if (!el) return;

  cancelProbeHoverArm();
  armProbe(el, { viaClick: true });
}

function armProbe(el, { viaClick = false } = {}) {
  if (isProbeLandingBannerActive()) return;
  state.hoverIntentReady = true;
  if (
    !viaClick &&
    state.probeLockedTarget &&
    state.probeEvents.length > 0 &&
    el !== state.probeLockedTarget
  ) {
    return;
  }
  if (isPinnedProbeResultActive()) hideHover({ force: true });
  const sameEl = state.probeTarget === el;
  const rearmWindow = Date.now() - state.probeArmedAt < 800;
  const resetSession = !state.probeSessionActive;

  state.probeTarget = el;
  state.probeLabel = getElementLabel(el);
  state.frameUrl = location.href;
  state.probeArmedAt = Date.now();
  assignElementId(el);

  if (resetSession) {
    state.probeEvents = [];
    state.probeLockedTarget = null;
    state.probeStartUrl = location.href;
    state.probeNavigated = false;
    state.probeSessionActive = true;
  } else {
    state.probeLockedTarget = null;
  }


  if (viaClick) {
    globalThis.__GMI__.sendMessage({
      type: "probe-arm",
      reset: resetSession,
      label: state.probeLabel,
      frameUrl: location.href,
      fromUrl: state.probeStartUrl || location.href,
    });
    scheduleProbeFinalize({ fromClick: true });
  } else if (!sameEl || !rearmWindow) {
    globalThis.__GMI__.sendMessage({
      type: "probe-arm",
      reset: resetSession,
      label: state.probeLabel,
      frameUrl: location.href,
      fromUrl: state.probeStartUrl || location.href,
    });
    scheduleProbeFinalize();
  } else {
    scheduleProbeFinalize();
  }

  showLiveProbeAtTarget();
  hideToast();
}

function onPageShow(event) {
  if (event?.persisted && state.active) {
    resetLiveProbeState();
  }

  reloadProbeCacheFromSession(() => {
    resetHoverIntent();
    hideHover({ force: true });
    ui.hoverRing?.classList.add("hidden");
    restoreProbeBannerFromSession();
    if (state.active) syncProbeCacheFromLanding();
  });
}

function onPageHide() {
  flushProbeCacheToSession();
  persistVisibleProbeBannerIfAny();

  if (!state.probeLabel && !state.probeTarget && !state.probeLockedTarget) return;

  const anchorEl =
    state.probeLockedTarget && document.contains(state.probeLockedTarget)
      ? state.probeLockedTarget
      : state.probeTarget;

  const snapshot = {
    el: anchorEl,
    label: state.probeLabel,
    fromUrl: state.probeStartUrl || state.frameUrl || location.href,
    armedAt: state.probeArmedAt,
    events: state.probeEvents.slice(),
    elementKey: anchorEl ? buildElementProbeKey(anchorEl) : "",
  };

  globalThis.__GMI__.sendMessage({
    type: "probe-end",
    saveResult: true,
    navigating: true,
    label: snapshot.label,
    frameUrl: location.href,
    fromUrl: snapshot.fromUrl,
    toUrl: location.href,
    elementKey: snapshot.elementKey,
    pageUrl: snapshot.fromUrl,
  });

  resetLiveProbeState();

  const persistSnapshotEvents = (events) => {
    if (snapshot.el && events?.length) {
      persistCtaProbeCache(snapshot.el, events, {
        label: snapshot.label,
        fromUrl: snapshot.fromUrl,
        toUrl: location.href,
        armedAt: snapshot.armedAt,
        at: Date.now(),
      });
    }
  };

  if (snapshot.events.length) {
    persistSnapshotEvents(snapshot.events);
    return;
  }

  globalThis.__GMI__.sendMessage({ type: "probe-get-session-events" }, (resp) => {
    persistSnapshotEvents(resp?.events || []);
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
    hideProbeBanner({ force: true, clearPersisted: true });
    bgSessionRequest("last-probe-clear", {}, () => {});
    return;
  }

  if (action === "dismiss-probe-result") {
    hideHover({ force: true });
    ui.hoverRing?.classList.add("hidden");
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
    if (event.trigger === "interaction" || event.trigger === "pageview") {
      return event;
    }
    event.trigger = classifyEventTrigger(event, ctx);
    return event;
  }).filter((event) => isUsefulEvent(event) && event.trigger !== "automated");
}

function restoreLastProbeBanner() {
  if (window.self !== window.top) return;
  if (ui.probeBanner?._probeData && !ui.probeBanner.classList.contains("hidden")) return;
  bgSessionRequest("last-probe-get", {}, (resp) => {
    if (!resp.ok || !resp.probe) return;
    const probe = resp.probe;
    if (Date.now() - probe.at > 45000) {
      bgSessionRequest("last-probe-clear", {}, () => {});
      return;
    }
    if (probe.fromUrl && urlsMatch(probe.fromUrl, location.href)) {
      persistCtaProbeCacheFromProbe(probe);
      scheduleProbeCacheSave({ immediate: true });
      showProbeBannerDocked(probe, {
        live: false,
        landing: !!probe.navigated,
        alongsideCta: true,
      });
      bgSessionRequest("last-probe-clear", {}, () => {});
      return;
    }
    showLastProbeNearAnchor(probe);
    bgSessionRequest("last-probe-clear", {}, () => {});
  });
}

function showProbeBanner(probe) {
  showProbeBannerDocked(probe, { live: false });
}

function showProbeBannerDocked(probe, { live = false, landing = false, alongsideCta = false, fromRestore = false } = {}) {
  if (window.self !== window.top) return;
  if (isDockOpen()) {
    return;
  }
  if (!ui.probeBanner) {
    return;
  }

  const listAllEvents = true;
  const displayCount = live
    ? countDisplayProbeEvents(state.probeEvents, probe, { listAll: true })
    : countDisplayProbeEvents(probe.events || [], probe, { listAll: true });
  const uiKey = `${landing ? "landing" : "banner"}:${probe.label}:${probe.fromUrl}:${probe.toUrl}:${displayCount}:${live ? "live" : "done"}`;
  if (
    !live
    && ui.probeBanner._uiKey === uiKey
    && !ui.probeBanner.classList.contains("hidden")
  ) {
    return;
  }

  if (!alongsideCta && !live) {
    hideHover({ force: true });
    ui.tooltip?.classList.add("hidden");
    ui.hoverRing?.classList.add("hidden");
  }

  const isLanding = landing || probe.navigated || !!(probe.toUrl && probe.fromUrl && !urlsMatch(probe.fromUrl, probe.toUrl));
  const { body, navigated, fromUrl, toUrl } = buildProbeContent(probe, {
    live,
    interactionsOnly: false,
    listAllEvents,
  });
  const isLandingFinal = isLanding || navigated;
  const title = live ? "Capturing events…" : isLandingFinal ? "Probe results" : "Events";

  ui.probeBanner.innerHTML = `
    <div class="gmi-probe-banner-head${live ? " gmi-probe-banner-head-live" : ""}">
      <button type="button" class="gmi-probe-banner-drag" title="Drag to move" aria-label="Drag panel">⠿</button>
      <div class="gmi-probe-banner-head-text">
        <div class="gmi-probe-banner-title-row">
          ${live ? '<span class="gmi-probe-live-dot" aria-hidden="true"></span>' : ""}
          <div class="gmi-probe-banner-title">${escapeHtml(title)}</div>
        </div>
        ${renderCompactRoute(fromUrl, toUrl, navigated || isLandingFinal)}
      </div>
      <button type="button" class="gmi-probe-dismiss" data-action="dismiss-probe-banner" title="Dismiss" aria-label="Dismiss">×</button>
    </div>
    <div class="gmi-probe-banner-body">${body}</div>
  `;

  ui.probeBanner._probeData = { ...probe, _live: live, navigated: isLandingFinal || navigated };
  ui.probeBanner._uiKey = uiKey;
  ui.probeBanner.classList.toggle("gmi-probe-panel-live", live);
  ui.probeBanner.classList.remove("hidden");
  applyProbeBannerPosition();
  requestAnimationFrame(() => applyProbeBannerPosition());


  if (!live) {
    persistProbeBannerSession(probe, { landing: isLandingFinal });
  }

  clearTimeout(showProbeBanner._timer);
}

function hideProbeBanner({ force = false, clearPersisted = false } = {}) {
  if (!ui.probeBanner) return;
  clearTimeout(showProbeBanner._timer);
  ui.probeBanner.classList.add("hidden");
  ui.probeBanner.classList.remove("gmi-probe-panel-live");
  delete ui.probeBanner._probeData;
  delete ui.probeBanner._uiKey;
  if (clearPersisted) clearProbeBannerState();
}

function onTrackedEvent(event) {
  const detail = event.detail;
  if (!detail) return;
  ingestTrackedEvent(detail);
}

function isProbeWindowActive() {
  return state.active && state.probeMode && !!state.probeTimer;
}

function refreshProbeDisplay() {
  if (isDockOpen()) return;
  showLiveProbeAtTarget();
}

function ingestTrackedEvent(raw) {
  if (!isProbeCaptureActive()) return;
  if (isMoeUserEvent(raw)) return;

  if (state.probeStartUrl && !urlsMatch(state.probeStartUrl, location.href)) {
    state.probeNavigated = true;
  }

  const tracked = normalizeTrackedEvent(raw);
  if (!isUsefulEvent(tracked)) {
    return;
  }
  if (tracked.trigger === "automated") {
    return;
  }

  if (isDuplicateProbeIngest(tracked)) {
    return;
  }

  state.probeEvents.push(tracked);
  if (tracked.id) state.ingestedProbeIds.add(tracked.id);
  rememberProbeCanonical(tracked);
  if (!state.probeTimer) scheduleProbeFinalize();

  if (state.probeTarget && !state.probeLockedTarget) {
    state.probeLockedTarget = state.probeTarget;
  }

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
  mergeBackgroundProbeEvents(() => finalizeProbeDisplay(el, buildProbeBannerPayload()));
}

function mergeBackgroundProbeEvents(done) {
  const finish = () => done();
  if (!globalThis.__GMI__.sendMessage({ type: "probe-get-session-events" }, (resp) => {
    let bgRaw = 0;
    let bgMerged = 0;
    if (!chrome.runtime.lastError && Array.isArray(resp?.events)) {
      bgRaw = resp.events.length;
      for (const raw of resp.events) {
        if (!raw || isMoeUserEvent(raw)) continue;
        const tracked = normalizeTrackedEvent(raw);
        if (!isUsefulEvent(tracked)) {
          continue;
        }
        if (tracked.trigger === "automated") continue;
        if (isDuplicateProbeIngest(tracked)) continue;
        state.probeEvents.push(tracked);
        if (tracked.id) state.ingestedProbeIds.add(tracked.id);
        rememberProbeCanonical(tracked);
        bgMerged += 1;
      }
    }
    finish();
  })) {
    finish();
  }
}

function finalizeProbeDisplay(el, summaryPayload) {
  const { interactions, pageviews } = splitProbeEvents(state.probeEvents);
  const collapsed = collapseEventsByName(interactions);
  const collapsedPages = collapseEventsByName(pageviews);


  globalThis.__GMI__.sendMessage({
    type: "probe-end",
    saveResult: collapsed.length > 0 || collapsedPages.length > 0 || state.probeEvents.length > 0,
    navigating: false,
    label: state.probeLabel,
    frameUrl: location.href,
    fromUrl: state.probeStartUrl || state.frameUrl,
    toUrl: location.href,
    elementKey: el ? buildElementProbeKey(el) : "",
    pageUrl: state.probeStartUrl || location.href,
  });

  state.lastProbeAnchor = el && document.contains(el) ? el : null;
  if (el && (collapsed.length > 0 || collapsedPages.length > 0 || state.probeEvents.length > 0)) {
    persistCtaProbeCache(el, state.probeEvents, {
      label: state.probeLabel,
      fromUrl: state.probeStartUrl || location.href,
      toUrl: location.href,
      armedAt: state.probeArmedAt,
      at: Date.now(),
    });
  }

  const hasDisplayedResults = collapsed.length > 0 || collapsedPages.length > 0 || state.probeEvents.length > 0;
  if (hasDisplayedResults && !isDockOpen()) {
    showLastProbeNearAnchor(summaryPayload);
  } else if (!isDockOpen()) {
    hideProbeBanner({ force: true, clearPersisted: false });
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
  state.probeLockedTarget = null;
  state.probeEvents = [];
  state.probeLabel = "";
  state.probeNavigated = false;
  state.probeArmedAt = 0;
  state.probeTimer = null;
  state.probeSessionActive = false;
  state.recentProbeCanonical = [];
  state.ingestedProbeIds = new Set();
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
  if (hasInteractiveClassHint(cls)) return true;

  if (el.hasAttribute("href") || el.hasAttribute("data-href") || el.hasAttribute("to")) return true;
  if (el.tabIndex >= 0) return true;

  return false;
}

function findProbeTarget(target) {
  if (!(target instanceof Element)) return null;
  if (target.closest("#ga-moe-inspector-root")) return null;

  const strict = target.closest(CTA_SELECTOR);
  if (strict instanceof HTMLElement && isVisible(strict)) return strict;

  const maxDepth = state.probeMode ? PROBE_TARGET_MAX_DEPTH : 16;
  let el = target;
  let clickableFallback = null;
  for (let depth = 0; el && el !== document.body && depth < maxDepth; depth += 1) {
    if (!(el instanceof HTMLElement) || !isVisible(el)) {
      el = el.parentElement;
      continue;
    }
    if (el.matches?.(CTA_SELECTOR)) return el;

    const cls = el.className?.toString() || "";
    if (hasInteractiveClassHint(cls)) return el;

    if (isProbeClickable(el)) clickableFallback = clickableFallback || el;
    el = el.parentElement;
  }

  if (state.probeMode && !clickableFallback) {
    el = target;
    for (let depth = 0; el && el !== document.body && depth < maxDepth; depth += 1) {
      if (isMeaningfulProbeBlock(el)) return el;
      el = el.parentElement;
    }
  }

  return clickableFallback;
}

function findCtaElement(target, probeLoose = false) {
  if (!(target instanceof Element)) return null;
  if (target.closest("#ga-moe-inspector-root")) return null;

  if (probeLoose) return findProbeTarget(target);

  const match = target.closest(CTA_SELECTOR);
  if (match instanceof HTMLElement && isVisible(match)) return match;

  return findProbeTarget(target);
}

function ensureElementItem(el) {
  let item = state.elements.find((e) => e.el === el || e.id === el.dataset.gmiId);
  if (item) {
    item.probedEvents = getStoredProbeEvents(el);
    item.allEvents = mergeEventLists(item.staticEvents, item.predictedEvents, item.probedEvents);
    return item;
  }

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
  if (source.startsWith("Segment")) return "segment";
  if (source.startsWith("Amplitude")) return "amplitude";
  if (source.startsWith("Mixpanel")) return "mixpanel";
  if (source.startsWith("PostHog")) return "posthog";
  if (source.startsWith("Meta Pixel")) return "meta";
  if (source.startsWith("Adobe Launch")) return "adobe";
  if (source.startsWith("Custom /")) return "custom";
  if (source === "Other / network") return "other";
  if (source.includes("network")) return "vendor";
  return "none";
}

function shortSource(source) {
  if (source.startsWith("GTM")) return source.includes("predicted") ? "GTM*" : "GTM";
  if (source.startsWith("GA4")) return "GA4";
  if (source.startsWith("GA /")) return "GA";
  if (source.startsWith("MoEngage")) return "MOE";
  if (source.startsWith("Segment")) return "SEG";
  if (source.startsWith("Amplitude")) return "AMP";
  if (source.startsWith("Mixpanel")) return "MP";
  if (source.startsWith("PostHog")) return "PH";
  if (source.startsWith("Meta Pixel")) return "META";
  if (source.startsWith("Adobe Launch")) return "ADOBE";
  if (source.startsWith("RudderStack")) return "RS";
  if (source.startsWith("Snowplow")) return "SP";
  if (source.startsWith("TikTok Pixel")) return "TT";
  if (source.startsWith("Pinterest")) return "PIN";
  if (source.startsWith("LinkedIn Insight")) return "LI";
  if (source.startsWith("Hotjar")) return "HJ";
  if (source.startsWith("Custom /")) return "CUSTOM";
  if (source === "Other / network") return "OTHER";
  if (source.includes("network")) return "NET";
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

function tagProbeDataset(el, events) {
  if (!(el instanceof Element)) return;
  const stored = events.map(probeEventToStored).slice(-20);
  el.dataset.gmiProbed = JSON.stringify(stored);
  el.dataset.gmiProbeFingerprint = getCtaFingerprint(el);
  el.dataset.gmiProbeKey = buildElementProbeKey(el);
}

function datasetMatchesElement(el) {
  if (!(el instanceof Element) || !el.dataset.gmiProbed) return false;
  const fingerprint = getCtaFingerprint(el);
  const key = buildElementProbeKey(el);
  if (el.dataset.gmiProbeFingerprint && el.dataset.gmiProbeFingerprint === fingerprint) return true;
  if (el.dataset.gmiProbeKey && el.dataset.gmiProbeKey === key) return true;
  return false;
}

function getStoredProbeEvents(el) {
  const entry = getProbeCacheEntryForElement(el);
  const cached = entry?.events || state.probeCacheByKey.get(getProbeCacheKey(el))?.events || [];

  let datasetEvents = [];
  if (datasetMatchesElement(el)) {
    try {
      datasetEvents = el.dataset.gmiProbed ? JSON.parse(el.dataset.gmiProbed) : [];
    } catch {
      datasetEvents = [];
    }
  }

  const merged = [...cached, ...datasetEvents];
  const seen = new Set();

  return merged
    .filter((event) => !isMoeUserEvent(event))
    .map((event) => ({
      ...event,
      type: "probed",
      trigger: event.trigger || "interaction",
    }))
    .filter((event) => {
      const key = `${event.kind}|${event.source}|${event.trigger}|${event.capturedAt || ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return event.trigger !== "automated";
    });
}

function storeProbeEvent(el, event) {
  if (isMoeUserEvent(event) || !isUsefulEvent(event)) return;

  const trigger = event.trigger || classifyEventTrigger(event, getProbeContext());
  if (trigger === "pageview" || trigger === "automated") return;

  const combined = collapseEventsByName([
    ...getStoredProbeEvents(el),
    {
      ...event,
      type: "probed",
      detail: event.detail || event.payload,
    },
  ]);

  tagProbeDataset(el, combined);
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
  if (message.type === "probe-landing-update" && message.probe) {
    showProbeLandingBanner(message.probe);
    sendResponse({ ok: true });
    return true;
  }
  if (message.type === "probe-landing-dismiss") {
    hideProbeBanner({ force: true, clearPersisted: true });
    sendResponse({ ok: true });
    return true;
  }
  return false;
});

init();

})();
