importScripts("panel/event-match.js");

const MAX_EVENTS_PER_TAB = 500;
const PROBE_WINDOW_MS = 6000;
const PROBE_LANDING_MS = 10000;
const PROBE_MAX_MS = 20000;
const PROBE_LANDING_KEY = "probeLandingByTab";
const PROBE_BANNER_SESSION_KEY = "gmiProbeBannerByTab";
const tabEvents = new Map();
const devtoolsPorts = new Map();
const inspectorPorts = new Map();
const pendingEventSelectionByTab = new Map();
const overlayStateByTab = new Map();
const activeProbeByTab = new Map();
const testSessionsByTab = new Map();

const MATCH = globalThis.__GMI_MATCH__;

function getOverlayState(tabId) {
  return overlayStateByTab.get(tabId) || { active: false, probeMode: false };
}

function setOverlayState(tabId, partial) {
  overlayStateByTab.set(tabId, { ...getOverlayState(tabId), ...partial });
}

function isInspectableUrl(url) {
  return !!url && !url.startsWith("chrome://") && !url.startsWith("chrome-extension://");
}

async function syncOverlayToTab(tabId, { active, probeMode }) {
  const messages = [];
  if (active !== undefined) messages.push({ type: "sync-overlay", active: !!active });
  if (probeMode !== undefined) messages.push({ type: "set-probe-mode", probeMode: !!probeMode });
  for (const message of messages) {
    await broadcastTabMessage(tabId, message);
  }
}

async function syncOverlayToAllTabs({ active, probeMode } = {}) {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return;
  }

  for (const tab of tabs) {
    if (!tab.id || !isInspectableUrl(tab.url)) continue;
    if (active !== undefined) {
      setOverlayState(tab.id, {
        active: !!active,
        probeMode: active ? !!probeMode : false,
      });
    }
    await syncOverlayToTab(tab.id, { active, probeMode: active ? probeMode : false });
  }
}

function applyGlobalOverlayState(active, probeMode) {
  chrome.tabs.query({}, (tabs) => {
    for (const tab of tabs) {
      if (!tab.id || !isInspectableUrl(tab.url)) continue;
      setOverlayState(tab.id, { active: !!active, probeMode: active && !!probeMode });
    }
  });
}

function clearProbeSession(tabId) {
  const session = activeProbeByTab.get(tabId);
  if (session?.timer) clearTimeout(session.timer);
  activeProbeByTab.delete(tabId);
}

function urlsMatchPaths(a, b) {
  if (!a || !b) return false;
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return ua.origin + ua.pathname === ub.origin + ub.pathname;
  } catch {
    return a === b;
  }
}

function readProbeLanding(tabId, callback) {
  chrome.storage.session.get([PROBE_LANDING_KEY], (data) => {
    callback(data[PROBE_LANDING_KEY]?.[String(tabId)] || null);
  });
}

function writeProbeLanding(tabId, landing, { broadcast = true } = {}) {
  chrome.storage.session.get([PROBE_LANDING_KEY], (data) => {
    const all = data[PROBE_LANDING_KEY] || {};
    if (landing) {
      all[String(tabId)] = landing;
    } else {
      delete all[String(tabId)];
    }
    chrome.storage.session.set({ [PROBE_LANDING_KEY]: all }, () => {
      if (broadcast && landing) {
        broadcastTabMessage(tabId, { type: "probe-landing-update", probe: landing });
      }
    });
  });
}

function finalizeCrossPageProbe(tabId) {
  const session = activeProbeByTab.get(tabId);
  if (session) {
    readProbeLanding(tabId, (landing) => {
      if (landing) {
        writeProbeLanding(tabId, {
          ...landing,
          events: session.events.slice(),
          awaitingLanding: false,
          finalizedAt: Date.now(),
        });
      }
    });
  }
  clearProbeSession(tabId);
}

function armProbeSession(tabId, meta) {
  const reset = meta.reset !== false;
  if (reset) {
    clearProbeSession(tabId);
    const session = {
      start: Date.now(),
      label: meta.label || "",
      frameUrl: meta.frameUrl || "",
      events: [],
    };
    session.timer = setTimeout(() => clearProbeSession(tabId), PROBE_WINDOW_MS);
    activeProbeByTab.set(tabId, session);
    return;
  }

  let session = activeProbeByTab.get(tabId);
  if (!session) {
    armProbeSession(tabId, { ...meta, reset: true });
    return;
  }

  session.label = meta.label || session.label;
  session.frameUrl = meta.frameUrl || session.frameUrl;
  if (session.timer) clearTimeout(session.timer);
  session.timer = setTimeout(() => clearProbeSession(tabId), PROBE_WINDOW_MS);
}

function appendProbeEvent(tabId, event) {
  const session = activeProbeByTab.get(tabId);
  if (!session) return false;
  const maxWindow = session.navigating ? PROBE_LANDING_MS : PROBE_WINDOW_MS;

  if (Date.now() - session.start > PROBE_MAX_MS) {
    if (session.navigating) finalizeCrossPageProbe(tabId);
    else clearProbeSession(tabId);
    return false;
  }

  session.events.push(event);

  if (session.timer) clearTimeout(session.timer);
  if (session.navigating) {
    session.timer = setTimeout(() => finalizeCrossPageProbe(tabId), maxWindow);
  } else {
    session.timer = setTimeout(() => clearProbeSession(tabId), maxWindow);
  }

  if (session.navigating) {
    readProbeLanding(tabId, (landing) => {
      if (!landing) return;
      writeProbeLanding(tabId, {
        ...landing,
        events: session.events.slice(),
        toUrl: landing.toUrl || session.landingUrl || "",
      });
    });
  }
  return true;
}

function getTabStore(tabId) {
  if (!tabEvents.has(tabId)) {
    tabEvents.set(tabId, []);
  }
  return tabEvents.get(tabId);
}

function persistTestSessions() {
  const payload = {};
  for (const [tabId, session] of testSessionsByTab.entries()) {
    payload[String(tabId)] = session;
  }
  chrome.storage.session.set({ testSessions: payload });
}

function loadTestSessions() {
  chrome.storage.session.get(["testSessions"], (data) => {
    if (!data.testSessions) return;
    for (const [tabId, session] of Object.entries(data.testSessions)) {
      const id = Number(tabId);
      testSessionsByTab.set(id, session);
      if (session.active) syncTestIndicators(id);
    }
  });
}

function getTestSession(tabId) {
  return testSessionsByTab.get(tabId) || null;
}

function buildTestResults(expectations) {
  return expectations.map((exp, rowIndex) => ({
    rowIndex,
    test_id: exp.test_id,
    step_name: exp.step_name,
    event_name: exp.event_name,
    source: exp.source,
    param_key: exp.param_key,
    param_value: exp.param_value,
    required: exp.required,
    status: "pending",
    matchedEventId: null,
    matchedAt: null,
    reason: "",
    actualValue: null,
  }));
}

function summarizeTestSession(session) {
  if (!session) {
    return { active: false, total: 0, passed: 0, failed: 0, pending: 0, skipped: 0 };
  }
  const total = session.results.length;
  const passed = session.results.filter((r) => r.status === "pass").length;
  const failed = session.results.filter((r) => r.status === "fail").length;
  const pending = session.results.filter((r) => r.status === "pending").length;
  const skipped = session.results.filter((r) => r.status === "skip").length;
  return { active: !!session.active, total, passed, failed, pending, skipped, startedAt: session.startedAt };
}

function runTestMatcher(tabId, event) {
  const session = getTestSession(tabId);
  if (!session?.active || !MATCH) return;
  if (event.timestamp != null && event.timestamp < session.startedAt) return;

  let changed = false;
  for (const result of session.results) {
    if (result.status !== "pending") continue;

    const expectation = session.expectations[result.rowIndex];
    if (!expectation) continue;

    const outcome = MATCH.matchExpectation(event, expectation);
    if (outcome.pass) {
      result.status = "pass";
      result.matchedEventId = event.id;
      result.matchedAt = event.timestamp || Date.now();
      result.reason = outcome.reason;
      result.actualValue = outcome.actualValue ?? null;
      changed = true;
    }
  }

  if (changed) {
    persistTestSessions();
    syncTestIndicators(tabId);
  }
}

function startTestSession(tabId, expectations, meta = {}) {
  const normalized = expectations.map((row, i) => MATCH.normalizeExpectation(row, i));
  const session = {
    active: true,
    startedAt: Date.now(),
    tabUrl: meta.tabUrl || "",
    expectations: normalized,
    results: buildTestResults(normalized),
    finishedAt: null,
  };
  testSessionsByTab.set(tabId, session);
  persistTestSessions();
  syncTestIndicators(tabId);
  return summarizeTestSession(session);
}

function stopTestSession(tabId) {
  const session = getTestSession(tabId);
  if (!session) return null;

  session.active = false;
  session.finishedAt = Date.now();

  for (const result of session.results) {
    if (result.status !== "pending") continue;
    if (!result.required) {
      result.status = "skip";
      result.reason = "Optional — not captured";
      continue;
    }
    result.status = "fail";
    result.reason = "Not captured before test stopped";
  }

  persistTestSessions();
  syncTestIndicators(tabId);
  return summarizeTestSession(session);
}

function resetTestSession(tabId) {
  testSessionsByTab.delete(tabId);
  persistTestSessions();
  clearTestIndicators(tabId);
}

function syncTestIndicators(tabId) {
  const summary = summarizeTestSession(getTestSession(tabId));

  if (summary.active) {
    const badge = summary.total > 0 ? `${summary.passed}/${summary.total}` : "●";
    chrome.action.setBadgeText({ text: badge, tabId });
    chrome.action.setBadgeBackgroundColor({ color: "#34a853", tabId });
    chrome.action.setTitle({
      title: `GA & MOE — Test running (${summary.passed}/${summary.total} passed, ${summary.pending} pending)`,
      tabId,
    });
  } else {
    chrome.action.setBadgeText({ text: "", tabId });
    chrome.action.setTitle({ title: "GA & MOE Event Inspector", tabId });
  }

  broadcastTabMessage(tabId, { type: "sync-test-session", summary });
}

function clearTestIndicators(tabId) {
  chrome.action.setBadgeText({ text: "", tabId });
  chrome.action.setTitle({ title: "GA & MOE Event Inspector", tabId });
  broadcastTabMessage(tabId, {
    type: "sync-test-session",
    summary: summarizeTestSession(null),
  });
}

function formatTestSessionResponse(session) {
  if (!session) return null;
  return {
    active: session.active,
    startedAt: session.startedAt,
    finishedAt: session.finishedAt,
    tabUrl: session.tabUrl,
    results: session.results,
  };
}

function addEvent(tabId, event) {
  const store = getTabStore(tabId);
  store.push(event);
  if (store.length > MAX_EVENTS_PER_TAB) {
    store.splice(0, store.length - MAX_EVENTS_PER_TAB);
  }
  appendProbeEvent(tabId, event);
  broadcastEventUpdate(tabId, { type: "event", event });
  relayToAllFrames(tabId, event);
  runTestMatcher(tabId, event);
}

async function relayToAllFrames(tabId, event) {
  const overlay = getOverlayState(tabId);
  const probeSession = activeProbeByTab.get(tabId);
  if (!overlay.active || (!overlay.probeMode && !probeSession)) return;

  const message = { type: "tracked-event-relay", event };
  try {
    const frames = await chrome.webNavigation.getAllFrames({ tabId });
    for (const frame of frames) {
      chrome.tabs.sendMessage(tabId, message, { frameId: frame.frameId }).catch(() => {});
    }
  } catch {
    chrome.tabs.sendMessage(tabId, message).catch(() => {});
  }
}

function clearTabEvents(tabId) {
  tabEvents.set(tabId, []);
  broadcastEventUpdate(tabId, { type: "cleared" });
}

function broadcastEventUpdate(tabId, message) {
  broadcastToDevtools(tabId, message);
  broadcastToInspectors(tabId, message);
}

function broadcastToDevtools(tabId, message) {
  for (const [port, meta] of devtoolsPorts.entries()) {
    if (meta.tabId === tabId) {
      try {
        port.postMessage(message);
      } catch {
        devtoolsPorts.delete(port);
      }
    }
  }
}

function broadcastSelectEvent(tabId, selection) {
  let sent = false;
  const payload = { type: "select-event", ...selection };
  for (const [port, meta] of devtoolsPorts.entries()) {
    if (meta.tabId !== tabId) continue;
    try {
      port.postMessage(payload);
      sent = true;
    } catch {
      devtoolsPorts.delete(port);
    }
  }
  if (broadcastToInspectors(tabId, payload)) sent = true;
  return sent;
}

function broadcastToInspectors(tabId, message) {
  let sent = false;
  for (const [port, meta] of inspectorPorts.entries()) {
    if (meta.tabId !== tabId) continue;
    try {
      port.postMessage(message);
      sent = true;
    } catch {
      inspectorPorts.delete(port);
    }
  }
  return sent;
}

function hasDevtoolsForTab(tabId) {
  for (const meta of devtoolsPorts.values()) {
    if (meta.tabId === tabId) return true;
  }
  return false;
}

async function openEventInspector(tabId, selection) {
  pendingEventSelectionByTab.set(tabId, selection);
  const usedDevtools = hasDevtoolsForTab(tabId);
  broadcastSelectEvent(tabId, selection);
  return { ok: true, usedDevtools };
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "inspector-panel") {
    port.onMessage.addListener((message) => {
      if (message.type === "init") {
        const tabId = message.tabId;
        inspectorPorts.set(port, { tabId });
        port.postMessage({
          type: "history",
          events: getTabStore(tabId).slice(),
          selectEvent: pendingEventSelectionByTab.get(tabId) || null,
        });
      }

      if (message.type === "clear") {
        clearTabEvents(message.tabId);
      }
    });

    port.onDisconnect.addListener(() => {
      inspectorPorts.delete(port);
    });
    return;
  }

  if (port.name !== "devtools-panel") return;

  port.onMessage.addListener((message) => {
    if (message.type === "init") {
      const tabId = message.tabId;
      devtoolsPorts.set(port, { tabId });
      port.postMessage({
        type: "history",
        events: getTabStore(tabId).slice(),
        selectEvent: pendingEventSelectionByTab.get(tabId) || null,
      });
      if (pendingEventSelectionByTab.has(tabId)) pendingEventSelectionByTab.delete(tabId);
    }

    if (message.type === "clear") {
      clearTabEvents(message.tabId);
    }
  });

  port.onDisconnect.addListener(() => {
    devtoolsPorts.delete(port);
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "tracked-event" && sender.tab?.id != null) {
    addEvent(sender.tab.id, message.event);
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "probe-arm" && sender.tab?.id != null) {
    armProbeSession(sender.tab.id, message);
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "probe-get-session-events" && sender.tab?.id != null) {
    const session = activeProbeByTab.get(sender.tab.id);
    sendResponse({ ok: true, events: session?.events?.slice() || [] });
    return true;
  }

  if (message.type === "probe-end" && sender.tab?.id != null) {
    const tabId = sender.tab.id;
    const session = activeProbeByTab.get(tabId);

    if (message.navigating && session) {
      session.navigating = true;
      session.fromUrl = message.fromUrl || session.frameUrl;
      session.label = message.label || session.label;
      session.elementKey = message.elementKey || "";
      if (session.timer) clearTimeout(session.timer);
      session.timer = setTimeout(() => finalizeCrossPageProbe(tabId), PROBE_LANDING_MS);

      const landing = {
        label: session.label,
        fromUrl: session.fromUrl,
        toUrl: message.toUrl || "",
        elementKey: session.elementKey,
        events: session.events.slice(),
        armedAt: session.start,
        at: Date.now(),
        awaitingLanding: true,
        navigated: true,
      };
      writeProbeLanding(tabId, landing);
      sendResponse({ ok: true, landing: true });
      return true;
    }

    if (message.saveResult && session?.events?.length) {
      chrome.storage.session.set({
        lastProbe: {
          label: message.label || session.label,
          fromUrl: message.fromUrl || session.frameUrl,
          toUrl: message.toUrl || message.frameUrl || session.frameUrl,
          frameUrl: message.fromUrl || session.frameUrl,
          pageUrl: message.pageUrl || message.fromUrl || session.frameUrl,
          elementKey: message.elementKey || "",
          armedAt: session.start,
          events: session.events,
          at: Date.now(),
          navigated: false,
        },
      });
    }
    clearProbeSession(tabId);
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "probe-banner-session-get" && sender.tab?.id != null) {
    chrome.storage.session.get([PROBE_BANNER_SESSION_KEY], (data) => {
      const saved = data[PROBE_BANNER_SESSION_KEY]?.[String(sender.tab.id)] || null;
      sendResponse({
        ok: !chrome.runtime.lastError,
        saved,
        error: chrome.runtime.lastError?.message || null,
      });
    });
    return true;
  }

  if (message.type === "probe-banner-session-set" && sender.tab?.id != null) {
    const tabId = sender.tab.id;
    const { probe, landing, pageScope } = message;
    chrome.storage.session.get([PROBE_BANNER_SESSION_KEY], (data) => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      const all = data[PROBE_BANNER_SESSION_KEY] || {};
      all[String(tabId)] = {
        probe,
        landing: !!landing,
        pageScope: pageScope || "",
        updatedAt: Date.now(),
      };
      chrome.storage.session.set({ [PROBE_BANNER_SESSION_KEY]: all }, () => {
        const ok = !chrome.runtime.lastError;
        sendResponse({ ok, error: chrome.runtime.lastError?.message || null });
      });
    });
    return true;
  }

  if (message.type === "probe-banner-session-clear" && sender.tab?.id != null) {
    const tabId = String(sender.tab.id);
    chrome.storage.session.get([PROBE_BANNER_SESSION_KEY], (data) => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      if (!data[PROBE_BANNER_SESSION_KEY]?.[tabId]) {
        sendResponse({ ok: true });
        return;
      }
      const all = { ...data[PROBE_BANNER_SESSION_KEY] };
      delete all[tabId];
      chrome.storage.session.set({ [PROBE_BANNER_SESSION_KEY]: all }, () => {
        sendResponse({ ok: !chrome.runtime.lastError, error: chrome.runtime.lastError?.message || null });
      });
    });
    return true;
  }

  if (message.type === "probe-cache-get" && sender.tab?.id != null) {
    chrome.storage.session.get(["gmiProbeByTab"], (data) => {
      const entries = data.gmiProbeByTab?.[String(sender.tab.id)]?.entries || null;
      sendResponse({
        ok: !chrome.runtime.lastError,
        entries,
        error: chrome.runtime.lastError?.message || null,
      });
    });
    return true;
  }

  if (message.type === "probe-cache-merge" && sender.tab?.id != null) {
    const tabId = String(sender.tab.id);
    const entries = message.entries || {};
    chrome.storage.session.get(["gmiProbeByTab"], (data) => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      const all = data.gmiProbeByTab || {};
      const existing = all[tabId]?.entries || {};
      all[tabId] = {
        entries: { ...existing, ...entries },
        updatedAt: Date.now(),
      };
      chrome.storage.session.set({ gmiProbeByTab: all }, () => {
        sendResponse({ ok: !chrome.runtime.lastError, error: chrome.runtime.lastError?.message || null });
      });
    });
    return true;
  }

  if (message.type === "last-probe-get") {
    chrome.storage.session.get(["lastProbe"], (data) => {
      sendResponse({
        ok: !chrome.runtime.lastError,
        probe: data.lastProbe || null,
        error: chrome.runtime.lastError?.message || null,
      });
    });
    return true;
  }

  if (message.type === "last-probe-clear") {
    chrome.storage.session.remove("lastProbe", () => {
      sendResponse({ ok: !chrome.runtime.lastError, error: chrome.runtime.lastError?.message || null });
    });
    return true;
  }

  if (message.type === "probe-landing-sync" && sender.tab?.id != null) {
    const tabId = sender.tab.id;
    const toUrl = sender.tab.url || message.toUrl || "";
    const session = activeProbeByTab.get(tabId);

    readProbeLanding(tabId, (landing) => {
      if (!landing && !session?.navigating) {
        sendResponse({ ok: false });
        return;
      }

      const fromUrl = landing?.fromUrl || session?.fromUrl || session?.frameUrl || "";
      const events = session?.events?.length ? session.events.slice() : (landing?.events || []);
      const probe = {
        label: landing?.label || session?.label || "",
        fromUrl,
        toUrl: toUrl || landing?.toUrl || "",
        elementKey: landing?.elementKey || session?.elementKey || "",
        events,
        armedAt: landing?.armedAt || session?.start || Date.now(),
        at: landing?.at || Date.now(),
        awaitingLanding: false,
        navigated: !!(fromUrl && toUrl && !urlsMatchPaths(fromUrl, toUrl)),
      };

      if (session) session.landingUrl = toUrl;
      writeProbeLanding(tabId, probe, { broadcast: false });
      sendResponse({ ok: true, probe });
    });
    return true;
  }

  if (message.type === "probe-landing-dismiss" && message.tabId != null) {
    writeProbeLanding(message.tabId, null, { broadcast: false });
    clearProbeSession(message.tabId);
    broadcastTabMessage(message.tabId, { type: "probe-landing-dismiss" });
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "select-devtools-event" && sender.tab?.id != null) {
    const tabId = sender.tab.id;
    const selection = {
      eventIds: message.eventIds || [],
      eventName: message.eventName || "",
      eventSource: message.eventSource || "",
    };
    openEventInspector(tabId, selection)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === "test-start" && message.tabId != null) {
    try {
      if (!MATCH) {
        sendResponse({ ok: false, error: "Test matcher failed to load. Reload the extension." });
        return true;
      }
      if (!Array.isArray(message.expectations) || message.expectations.length === 0) {
        sendResponse({ ok: false, error: "No expectations loaded. Upload a valid CSV first." });
        return true;
      }
      const summary = startTestSession(message.tabId, message.expectations, {
        tabUrl: message.tabUrl || sender.tab?.url || "",
      });
      if (message.clearEvents) clearTabEvents(message.tabId);
      const session = getTestSession(message.tabId);
      sendResponse({
        ok: true,
        summary,
        session: formatTestSessionResponse(session),
      });
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
    return true;
  }

  if (message.type === "test-stop") {
    const tabId = message.tabId ?? sender.tab?.id;
    if (tabId == null) {
      sendResponse({ ok: false });
      return true;
    }
    const summary = stopTestSession(tabId);
    const session = getTestSession(tabId);
    sendResponse({
      ok: true,
      summary: summary || summarizeTestSession(null),
      session: formatTestSessionResponse(session),
    });
    return true;
  }

  if (message.type === "test-reset") {
    const tabId = message.tabId ?? sender.tab?.id;
    if (tabId == null) {
      sendResponse({ ok: false });
      return true;
    }
    resetTestSession(tabId);
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "test-get-status") {
    const tabId = message.tabId ?? sender.tab?.id;
    if (tabId == null) {
      sendResponse({ ok: false });
      return true;
    }
    const session = getTestSession(tabId);
    sendResponse({
      ok: true,
      summary: summarizeTestSession(session),
      session: formatTestSessionResponse(session),
    });
    return true;
  }

  if (message.type === "get-tab-id" && sender.tab?.id != null) {
    sendResponse({ tabId: sender.tab.id });
    return true;
  }

  if (message.type === "ping") {
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "get-events" && message.tabId != null) {
    sendResponse({ events: getTabStore(message.tabId).slice() });
    return true;
  }

  if (message.type === "clear" && message.tabId != null) {
    clearTabEvents(message.tabId);
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "init" && message.tabId != null) {
    sendResponse({ events: getTabStore(message.tabId).slice() });
    return true;
  }

  if (message.type === "get-overlay-sync") {
    chrome.storage.local.get(["overlayActive", "probeMode"], (data) => {
      const active = !!data.overlayActive;
      sendResponse({
        active,
        probeMode: active && !!data.probeMode,
      });
    });
    return true;
  }

  if (message.type === "register-overlay-state" && sender.tab?.id != null) {
    chrome.storage.local.get(["overlayActive", "probeMode"], (current) => {
      const nextActive = !!message.active;
      const nextProbe = nextActive && !!message.probeMode;
      const activeChanged = current.overlayActive !== nextActive;
      const probeChanged = current.probeMode !== nextProbe;

      setOverlayState(sender.tab.id, { active: nextActive, probeMode: nextProbe });

      if (!activeChanged && !probeChanged) {
        sendResponse({ ok: true, skipped: true });
        return;
      }

      chrome.storage.local.set({
        overlayActive: nextActive,
        overlayTabId: sender.tab.id,
        probeMode: nextProbe,
        probeModeTab: sender.tab.id,
      }, () => sendResponse({ ok: true }));
    });
    return true;
  }

  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabEvents.delete(tabId);
  overlayStateByTab.delete(tabId);
  clearProbeSession(tabId);
  pendingEventSelectionByTab.delete(tabId);
  testSessionsByTab.delete(tabId);
  persistTestSessions();
  clearTestIndicators(tabId);
  chrome.storage.session.get(["gmiProbeByTab", PROBE_LANDING_KEY, PROBE_BANNER_SESSION_KEY], (data) => {
    const updates = {};
    if (data.gmiProbeByTab?.[String(tabId)]) {
      const next = { ...data.gmiProbeByTab };
      delete next[String(tabId)];
      updates.gmiProbeByTab = next;
    }
    if (data[PROBE_LANDING_KEY]?.[String(tabId)]) {
      const next = { ...data[PROBE_LANDING_KEY] };
      delete next[String(tabId)];
      updates[PROBE_LANDING_KEY] = next;
    }
    if (data[PROBE_BANNER_SESSION_KEY]?.[String(tabId)]) {
      const next = { ...data[PROBE_BANNER_SESSION_KEY] };
      delete next[String(tabId)];
      updates[PROBE_BANNER_SESSION_KEY] = next;
    }
    if (Object.keys(updates).length) chrome.storage.session.set(updates);
  });
});

if (chrome.sidePanel?.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
}

async function broadcastTabMessage(tabId, message) {
  try {
    const frames = await chrome.webNavigation.getAllFrames({ tabId });
    for (const frame of frames) {
      chrome.tabs.sendMessage(tabId, message, { frameId: frame.frameId }).catch(() => {});
    }
  } catch {
    chrome.tabs.sendMessage(tabId, message).catch(() => {});
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;

  if (changes.overlayActive !== undefined || changes.probeMode !== undefined) {
    chrome.storage.local.get(["overlayActive", "probeMode"], (data) => {
      const active = !!data.overlayActive;
      const probeMode = active && !!data.probeMode;
      applyGlobalOverlayState(active, probeMode);
      syncOverlayToAllTabs({ active, probeMode });
    });
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete" || !isInspectableUrl(tab.url)) return;

  chrome.storage.local.get(["overlayActive", "probeMode"], (data) => {
    if (!data.overlayActive) return;
    const probeMode = !!data.probeMode;
    setOverlayState(tabId, { active: true, probeMode });
    syncOverlayToTab(tabId, { active: true, probeMode });
  });
});

chrome.storage.local.get(["overlayActive", "probeMode"], (data) => {
  if (data.overlayActive) {
    applyGlobalOverlayState(true, !!data.probeMode);
  }
});

loadTestSessions();
