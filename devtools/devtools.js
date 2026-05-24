chrome.devtools.panels.create(
  "GA & MOE",
  "icons/icon16.png",
  "panel/panel.html",
  (panel) => {
    panel.onShown.addListener(() => {
      // Panel visibility hook for future use
    });
  }
);
