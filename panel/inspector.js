(function () {
  if (!globalThis.__GMI_PANEL__?.mountInspectorPanel) {
    console.error("[GA & MOE] panel-ui.js failed to load");
    return;
  }

  const tabId = Number(new URLSearchParams(location.search).get("tabId"));
  if (!tabId) {
    const status = document.getElementById("status");
    if (status) {
      status.textContent = "Open from page probe or reload extension";
    }
    return;
  }

  globalThis.__GMI_PANEL__.mountInspectorPanel(document.body, {
    tabId,
    portName: "inspector-panel",
  });
})();
