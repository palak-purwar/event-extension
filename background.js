const MAX_EVENTS_PER_TAB = 500;
const PROBE_WINDOW_MS = 6000;
const tabEvents = new Map();
const devtoolsPorts = new Map();
const inspectorPorts = new Map();
const pendingEventSelectionByTab = new Map();
const overlayStateByTab = new Map();
const activeProbeByTab = new Map();

function getOverlayState(tabId) {
  return overlayStateByTab.get(tabId) || { active: false, probeMode: false };
}

function setOverlayState(tabId, partial) {
  overlayStateByTab.set(tabId, { ...getOverlayState(tabId), ...partial });
}

function clearProbeSession(tabId) {
  const session = activeProbeByTab.get(tabId);
  if (session?.timer) clearTimeout(session.timer);
  activeProbeByTab.delete(tabId);
}

function armProbeSession(tabId, meta) {
  clearProbeSession(tabId);
  const session = {
    start: Date.now(),
    label: meta.label || "",
    frameUrl: meta.frameUrl || "",
    events: [],
  };
  session.timer = setTimeout(() => clearProbeSession(tabId), PROBE_WINDOW_MS);
  activeProbeByTab.set(tabId, session);
}

function appendProbeEvent(tabId, event) {
  const session = activeProbeByTab.get(tabId);
  if (!session) return false;
  if (Date.now() - session.start > PROBE_WINDOW_MS) {
    clearProbeSession(tabId);
    return false;
  }
  session.events.push(event);
  return true;
}

function getTabStore(tabId) {
  if (!tabEvents.has(tabId)) {
    tabEvents.set(tabId, []);
  }
  return tabEvents.get(tabId);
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

  if (message.type === "probe-end" && sender.tab?.id != null) {
    const session = activeProbeByTab.get(sender.tab.id);
    if (message.saveResult && session?.events?.length) {
      chrome.storage.session.set({
        lastProbe: {
          label: message.label || session.label,
          fromUrl: message.fromUrl || session.frameUrl,
          toUrl: message.toUrl || message.frameUrl || session.frameUrl,
          frameUrl: message.fromUrl || session.frameUrl,
          armedAt: session.start,
          events: session.events,
          at: Date.now(),
        },
      });
    }
    clearProbeSession(sender.tab.id);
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

  if (message.type === "get-tab-id" && sender.tab?.id != null) {
    sendResponse({ tabId: sender.tab.id });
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
    chrome.storage.local.get(["overlayActive", "overlayTabId", "probeMode"], (data) => {
      const sameTab = sender.tab?.id != null && data.overlayTabId === sender.tab.id;
      sendResponse({
        active: !!(sameTab && data.overlayActive),
        probeMode: !!(sameTab && data.probeMode),
      });
    });
    return true;
  }

  if (message.type === "register-overlay-state" && sender.tab?.id != null) {
    chrome.storage.local.get(["overlayActive", "overlayTabId", "probeMode"], (current) => {
      const sameTab = current.overlayTabId === sender.tab.id;
      const nextActive = message.active;
      const nextProbe = message.probeMode;
      const activeChanged = !sameTab || current.overlayActive !== nextActive;
      const probeChanged = !sameTab || current.probeMode !== nextProbe;

      if (!activeChanged && !probeChanged) {
        sendResponse({ ok: true, skipped: true });
        return;
      }

      chrome.storage.local.set({
        overlayActive: nextActive,
        overlayTabId: sender.tab.id,
        probeMode: nextProbe,
        probeModeTab: sender.tab.id,
      });
      setOverlayState(sender.tab.id, { active: nextActive, probeMode: nextProbe });
      sendResponse({ ok: true });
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
    chrome.storage.local.get(["overlayTabId", "overlayActive", "probeMode"], (data) => {
      if (!data.overlayTabId) return;

      setOverlayState(data.overlayTabId, {
        active: data.overlayActive,
        probeMode: data.probeMode,
      });

      if (changes.overlayActive !== undefined) {
        broadcastTabMessage(data.overlayTabId, {
          type: "sync-overlay",
          active: changes.overlayActive.newValue,
        });
      }
      if (changes.probeMode !== undefined) {
        broadcastTabMessage(data.overlayTabId, {
          type: "set-probe-mode",
          probeMode: changes.probeMode.newValue,
        });
      }
    });
  }
});

chrome.storage.local.get(["overlayTabId", "overlayActive", "probeMode"], (data) => {
  if (data.overlayTabId) {
    setOverlayState(data.overlayTabId, {
      active: !!data.overlayActive,
      probeMode: !!data.probeMode,
    });
  }
});
