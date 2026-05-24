(function () {
  if (!globalThis.__GMI_PANEL__?.mountInspectorPanel) {
    console.error("[GA & MOE] panel-ui.js failed to load");
    return;
  }

  globalThis.__GMI_PANEL__.mountInspectorPanel(document.body, {
    tabId: chrome.devtools.inspectedWindow.tabId,
    portName: "devtools-panel",
  });
})();
