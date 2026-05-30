const tabId = Number(new URLSearchParams(location.search).get("tabId"));
const metaEl = document.getElementById("meta");
const summaryEl = document.getElementById("summary");
const tableWrap = document.getElementById("table-wrap");
const refreshBtn = document.getElementById("refresh");

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function sendMessage(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) resolve(null);
      else resolve(response);
    });
  });
}

function renderSummary(summary) {
  if (!summary?.total) {
    summaryEl.innerHTML = "";
    return;
  }

  summaryEl.innerHTML = [
    `<span class="chip">${summary.passed}/${summary.total} passed</span>`,
    `<span class="chip">${summary.failed} failed</span>`,
    `<span class="chip">${summary.pending} pending</span>`,
    summary.skipped ? `<span class="chip">${summary.skipped} skipped</span>` : "",
    summary.active ? `<span class="chip">Live</span>` : `<span class="chip">Stopped</span>`,
  ].join("");
}

function renderTable(results) {
  if (!results?.length) {
    tableWrap.innerHTML = `<div class="empty">No test session found for this tab. Start a test from the extension popup.</div>`;
    return;
  }

  tableWrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>ID</th>
          <th>Step</th>
          <th>Event</th>
          <th>Source</th>
          <th>Param</th>
          <th>Expected</th>
          <th>Status</th>
          <th>Actual</th>
          <th>Reason</th>
        </tr>
      </thead>
      <tbody>
        ${results
          .map(
            (row) => `<tr>
              <td>${escapeHtml(row.test_id)}</td>
              <td>${escapeHtml(row.step_name || "—")}</td>
              <td><code>${escapeHtml(row.event_name)}</code></td>
              <td>${escapeHtml(row.source || "any")}</td>
              <td>${escapeHtml(row.param_key || "—")}</td>
              <td>${escapeHtml(row.param_value || "—")}</td>
              <td class="status-${escapeHtml(row.status)}">${escapeHtml(row.status)}</td>
              <td>${escapeHtml(row.actualValue ?? "—")}</td>
              <td>${escapeHtml(row.reason || "—")}</td>
            </tr>`
          )
          .join("")}
      </tbody>
    </table>
  `;
}

async function refresh() {
  if (!tabId) {
    metaEl.textContent = "Missing tabId in URL";
    tableWrap.innerHTML = `<div class="empty">Open this page from the popup “View full report” button.</div>`;
    return;
  }

  const resp = await sendMessage({ type: "test-get-status", tabId });
  if (!resp?.ok || !resp.session) {
    metaEl.textContent = `Tab ${tabId} — no active test session`;
    renderSummary(null);
    renderTable([]);
    return;
  }

  const started = resp.session.startedAt
    ? new Date(resp.session.startedAt).toLocaleString()
    : "unknown";
  metaEl.textContent = `Tab ${tabId} · started ${started}${resp.session.tabUrl ? ` · ${resp.session.tabUrl}` : ""}`;

  renderSummary(resp.summary);
  renderTable(resp.session.results);
}

refreshBtn.addEventListener("click", refresh);
refresh();
setInterval(refresh, 2000);
