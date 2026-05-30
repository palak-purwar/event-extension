const toggleBtn = document.getElementById("toggle-overlay");
const statusEl = document.getElementById("status");
const probeCheckbox = document.getElementById("probe-mode");

const tabButtons = document.querySelectorAll(".tab");
const panelInspector = document.getElementById("panel-inspector");
const panelTests = document.getElementById("panel-tests");

const testDrop = document.getElementById("test-drop");
const testFile = document.getElementById("test-file");
const testParseError = document.getElementById("test-parse-error");
const testPreview = document.getElementById("test-preview");
const testClearEvents = document.getElementById("test-clear-events");
const testStartBtn = document.getElementById("test-start");
const testStopBtn = document.getElementById("test-stop");
const testExportBtn = document.getElementById("test-export");
const testReportBtn = document.getElementById("test-report");
const testResetBtn = document.getElementById("test-reset");
const testCopyPromptBtn = document.getElementById("test-copy-prompt");
const testCopyStatus = document.getElementById("test-copy-status");
const testSummary = document.getElementById("test-summary");
const testProgressBar = document.getElementById("test-progress-bar");
const testCounts = document.getElementById("test-counts");
const testResults = document.getElementById("test-results");

let parsedExpectations = [];
let pollTimer = null;
let lastSession = null;

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function isInspectableUrl(url) {
  return url && !url.startsWith("chrome://") && !url.startsWith("chrome-extension://");
}

function sendMessage(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        resolve(response);
      }
    });
  });
}

async function sendMessageWithRetry(message, attempts = 3) {
  let lastResponse = { ok: false, error: "Extension background did not respond" };
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) {
      await sendMessage({ type: "ping" });
      await new Promise((resolve) => setTimeout(resolve, 120 * attempt));
    }
    const response = await sendMessage(message);
    lastResponse = response || lastResponse;
    const transient =
      !response?.ok &&
      (response?.error?.includes("Receiving end does not exist") ||
        response?.error?.includes("Could not establish connection"));
    if (!transient) return response;
  }
  return lastResponse;
}

async function refreshState() {
  const tab = await getActiveTab();
  if (!tab?.id || !isInspectableUrl(tab.url)) {
    toggleBtn.disabled = true;
    probeCheckbox.disabled = true;
    statusEl.textContent = "Open a regular webpage first.";
    statusEl.className = "";
    testStartBtn.disabled = true;
    return null;
  }

  const data = await chrome.storage.local.get(["overlayActive", "probeMode"]);
  const active = !!data.overlayActive;
  setUi(active, active && data.probeMode);
  return tab;
}

function setUi(active, probeMode) {
  toggleBtn.disabled = false;
  toggleBtn.textContent = active ? "Turn off Inspector" : "Turn on Inspector";
  toggleBtn.classList.toggle("on", active);
  statusEl.textContent = active ? "Inspector active on all tabs" : "Inspector is off";
  statusEl.className = active ? "on" : "";
  probeCheckbox.checked = !!probeMode;
  probeCheckbox.disabled = false;
  testStartBtn.disabled = parsedExpectations.length === 0;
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

    if (delivered > 0 || attempt === attempts - 1) return delivered > 0;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

function switchTab(name) {
  tabButtons.forEach((btn) => {
    const active = btn.dataset.tab === name;
    btn.classList.toggle("active", active);
  });
  panelInspector.hidden = name !== "inspector";
  panelInspector.classList.toggle("active", name === "inspector");
  panelTests.hidden = name !== "tests";
  panelTests.classList.toggle("active", name === "tests");
  if (name === "tests") {
    refreshState().then((tab) => {
      if (tab) refreshTestStatus();
    });
  }
}

function showParseError(message) {
  if (!message) {
    testParseError.classList.add("hidden");
    testParseError.textContent = "";
    return;
  }
  testParseError.textContent = message;
  testParseError.classList.remove("hidden");
}

function renderPreview(expectations) {
  if (!expectations.length) {
    testPreview.classList.add("hidden");
    testPreview.innerHTML = "";
    return;
  }

  const preview = expectations.slice(0, 5);
  testPreview.innerHTML = `
    <p class="test-preview-title">${expectations.length} assertion(s) loaded</p>
    <table>
      <thead><tr><th>ID</th><th>Step</th><th>Event</th><th>Param</th></tr></thead>
      <tbody>
        ${preview
          .map(
            (row) => `<tr>
              <td>${escapeHtml(row.test_id)}</td>
              <td>${escapeHtml(row.step_name || "—")}</td>
              <td>${escapeHtml(row.event_name)}</td>
              <td>${escapeHtml(row.param_key ? `${row.param_key}=${row.param_value}` : "—")}</td>
            </tr>`
          )
          .join("")}
      </tbody>
    </table>
    ${expectations.length > 5 ? `<p class="test-preview-more">+ ${expectations.length - 5} more</p>` : ""}
  `;
  testPreview.classList.remove("hidden");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function loadCsvText(text) {
  const parsed = globalThis.__GMI_TEST_SUITE__?.parseExpectationsCsv(text);
  if (!parsed?.ok) {
    parsedExpectations = [];
    showParseError(parsed?.error || "Failed to parse CSV");
    renderPreview([]);
    testStartBtn.disabled = true;
    return;
  }

  parsedExpectations = parsed.expectations;
  showParseError(null);
  renderPreview(parsedExpectations);
  testStartBtn.disabled = parsedExpectations.length === 0;
}

async function handleCsvFile(file) {
  if (!file) return;
  const text = await file.text();
  loadCsvText(text);
}

function statusIcon(status) {
  if (status === "pass") return "✓";
  if (status === "fail") return "✗";
  if (status === "skip") return "–";
  return "…";
}

function renderTestResults(data) {
  if (!data?.results?.length) {
    lastSession = null;
    testSummary.classList.add("hidden");
    testResults.innerHTML = "";
    testExportBtn.disabled = true;
    testReportBtn.disabled = true;
    testResetBtn.disabled = !data?.summary?.total;
    return;
  }

  lastSession = { results: data.results, summary: data.summary };
  const summary = data.summary || {};
  const { passed = 0, failed = 0, pending = 0, skipped = 0, total = 0 } = summary;
  const done = passed + failed + skipped;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  testSummary.classList.remove("hidden");
  testProgressBar.style.width = `${pct}%`;
  testCounts.textContent = `${passed}/${total} passed · ${failed} failed · ${pending} pending${skipped ? ` · ${skipped} skipped` : ""}`;

  testResults.innerHTML = data.results
    .map(
      (row) => `<li class="test-row status-${row.status}" title="${escapeHtml(row.reason || "")}">
        <span class="test-row-icon">${statusIcon(row.status)}</span>
        <span class="test-row-main">
          <strong>#${escapeHtml(row.test_id)}</strong>
          ${row.step_name ? escapeHtml(row.step_name) + " · " : ""}
          <code>${escapeHtml(row.event_name)}</code>
          ${row.param_key ? `<span class="test-row-param">${escapeHtml(row.param_key)}=${escapeHtml(row.param_value || "*")}</span>` : ""}
        </span>
        <span class="test-row-status">${row.status}</span>
      </li>`
    )
    .join("");

  testExportBtn.disabled = false;
  testReportBtn.disabled = false;
  testResetBtn.disabled = false;
}

function updateTestControls(summary) {
  const active = !!summary?.active;
  testStopBtn.disabled = !active;
  testStartBtn.disabled = active || parsedExpectations.length === 0;
  testStartBtn.textContent = active ? "Test running…" : "Start test";
}

async function refreshTestStatus() {
  const tab = await getActiveTab();
  if (!tab?.id) return;

  const resp = await sendMessageWithRetry({ type: "test-get-status", tabId: tab.id });
  if (!resp?.ok) {
    if (resp?.error) showParseError(resp.error);
    return;
  }

  showParseError(null);
  const summary = resp.summary || {};
  renderTestResults({
    results: resp.session?.results || [],
    summary: resp.summary || {},
  });
  updateTestControls(summary);

  if (summary.active && !pollTimer) {
    pollTimer = setInterval(refreshTestStatus, 1000);
  }
  if (!summary.active && pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

tabButtons.forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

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

  setUi(turningOn, turningOn && probeCheckbox.checked);

  if (turningOn) {
    const delivered = await notifyTabFrames(tab.id, [{ type: "sync-overlay", active: true }]);
    if (!delivered) {
      statusEl.textContent = "Refresh the page, then turn on again.";
      statusEl.className = "";
    }
  }
});

probeCheckbox.addEventListener("change", async () => {
  const tab = await getActiveTab();
  if (!tab?.id || !toggleBtn.classList.contains("on")) return;

  await chrome.storage.local.set({ probeMode: probeCheckbox.checked, probeModeTab: tab.id });
});

testCopyPromptBtn.addEventListener("click", async () => {
  const prompt = globalThis.__GMI_TEST_SUITE__?.getCsvConversionPrompt?.();
  if (!prompt) return;

  try {
    await navigator.clipboard.writeText(prompt);
    testCopyStatus.textContent = "Prompt copied — paste into ChatGPT, Claude, or Cursor with your sheet attached.";
    testCopyStatus.classList.remove("hidden");
  } catch {
    testCopyStatus.textContent = "Could not copy — select and copy manually from test/README.md.";
    testCopyStatus.classList.remove("hidden");
  }
});

testFile.addEventListener("change", () => {
  const file = testFile.files?.[0];
  if (file) handleCsvFile(file);
});

testDrop.addEventListener("dragover", (event) => {
  event.preventDefault();
  testDrop.classList.add("dragover");
});

testDrop.addEventListener("dragleave", () => {
  testDrop.classList.remove("dragover");
});

testDrop.addEventListener("drop", (event) => {
  event.preventDefault();
  testDrop.classList.remove("dragover");
  const file = event.dataTransfer?.files?.[0];
  if (file) handleCsvFile(file);
});

testStartBtn.addEventListener("click", async () => {
  const tab = await getActiveTab();
  if (!tab?.id) {
    showParseError("No active tab found.");
    return;
  }
  if (!isInspectableUrl(tab.url)) {
    showParseError("Open a regular webpage (not chrome://) before starting a test.");
    return;
  }
  if (!parsedExpectations.length) {
    showParseError("Upload a CSV first. Use test/test-expectations.sample.csv as a template.");
    return;
  }

  testStartBtn.disabled = true;
  testStartBtn.textContent = "Starting…";

  const resp = await sendMessageWithRetry({
    type: "test-start",
    tabId: tab.id,
    tabUrl: tab.url,
    expectations: parsedExpectations,
    clearEvents: testClearEvents.checked,
  });

  if (!resp?.ok) {
    showParseError(resp?.error || "Could not start test. Reload the extension and try again.");
    updateTestControls({ active: false });
    return;
  }

  showParseError(null);
  renderTestResults({
    results: resp.session?.results || [],
    summary: resp.summary || {},
  });
  updateTestControls(resp.summary || { active: true });

  if (!pollTimer) {
    pollTimer = setInterval(refreshTestStatus, 1000);
  }
});

testStopBtn.addEventListener("click", async () => {
  const tab = await getActiveTab();
  if (!tab?.id) return;

  await sendMessageWithRetry({ type: "test-stop", tabId: tab.id });
  await refreshTestStatus();
});

testResetBtn.addEventListener("click", async () => {
  const tab = await getActiveTab();
  if (!tab?.id) return;

  await sendMessageWithRetry({ type: "test-reset", tabId: tab.id });
  lastSession = null;
  renderTestResults(null);
  updateTestControls({ active: false });
});

testExportBtn.addEventListener("click", () => {
  if (!lastSession?.results) return;
  const csv = globalThis.__GMI_TEST_SUITE__?.exportResultsCsv(lastSession);
  if (!csv) return;

  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `ga-moe-test-report-${Date.now()}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
});

testReportBtn.addEventListener("click", async () => {
  const tab = await getActiveTab();
  if (!tab?.id) return;

  const url = chrome.runtime.getURL(`test/report.html?tabId=${tab.id}`);
  await chrome.tabs.create({ url, active: true });
});

refreshState().then((tab) => {
  if (tab) refreshTestStatus();
});

window.addEventListener("unload", () => {
  if (pollTimer) clearInterval(pollTimer);
});
