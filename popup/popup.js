const toggleBtn = document.getElementById("toggle-overlay");
const statusEl = document.getElementById("status");
const probeCheckbox = document.getElementById("probe-mode");

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function isInspectableUrl(url) {
  return url && !url.startsWith("chrome://") && !url.startsWith("chrome-extension://");
}

async function refreshState() {
  const tab = await getActiveTab();
  if (!tab?.id || !isInspectableUrl(tab.url)) {
    toggleBtn.disabled = true;
    probeCheckbox.disabled = true;
    statusEl.textContent = "Open a regular webpage first.";
    statusEl.className = "";
    return;
  }

  const data = await chrome.storage.local.get(["overlayActive", "overlayTabId", "probeMode"]);
  const active = data.overlayActive && data.overlayTabId === tab.id;
  setUi(active, active && data.probeMode);
}

function setUi(active, probeMode) {
  toggleBtn.disabled = false;
  toggleBtn.textContent = active ? "Turn off Inspector" : "Turn on Inspector";
  toggleBtn.classList.toggle("on", active);
  statusEl.textContent = active ? "Inspector active (all frames)" : "Inspector is off";
  statusEl.className = active ? "on" : "";
  probeCheckbox.checked = !!probeMode;
  probeCheckbox.disabled = false;
}

async function notifyTabFrames(tabId, messages, attempts = 3) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let delivered = 0;
    try {
      const frames = await chrome.webNavigation.getAllFrames({ tabId });
      for (const frame of frames) {
        for (const message of messages) {
          try {
            await chrome.tabs.sendMessage(tabId, message, { frameId: frame.frameId });
            delivered += 1;
          } catch {
            /* frame may not have content script yet */
          }
        }
      }
    } catch {
      for (const message of messages) {
        try {
          await chrome.tabs.sendMessage(tabId, message);
          delivered += 1;
        } catch {
          /* ignore */
        }
      }
    }

    if (delivered > 0 || attempt === attempts - 1) {
      return delivered > 0;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

toggleBtn.addEventListener("click", async () => {
  const tab = await getActiveTab();
  if (!tab?.id) return;

  const turningOn = !toggleBtn.classList.contains("on");

  await chrome.storage.local.set({
    overlayActive: turningOn,
    overlayTabId: tab.id,
    probeMode: turningOn && probeCheckbox.checked,
    probeModeTab: tab.id,
  });

  const messages = [{ type: "sync-overlay", active: turningOn }];
  if (probeCheckbox.checked) {
    messages.push({ type: "set-probe-mode", probeMode: turningOn });
  }

  const delivered = await notifyTabFrames(tab.id, messages);
  setUi(turningOn, turningOn && probeCheckbox.checked);

  if (!delivered && turningOn) {
    statusEl.textContent = "Refresh the page, then turn on again.";
    statusEl.className = "";
  }
});

probeCheckbox.addEventListener("change", async () => {
  const tab = await getActiveTab();
  if (!tab?.id || !toggleBtn.classList.contains("on")) return;

  await chrome.storage.local.set({ probeMode: probeCheckbox.checked, probeModeTab: tab.id });
  await notifyTabFrames(tab.id, [{ type: "set-probe-mode", probeMode: probeCheckbox.checked }]);
});

refreshState();
