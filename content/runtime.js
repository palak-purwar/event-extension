globalThis.__GMI__ = globalThis.__GMI__ || {};

globalThis.__GMI__.isRuntimeValid = function isRuntimeValid() {
  try {
    return Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
};

globalThis.__GMI__.sendMessage = function sendMessage(message, callback) {
  if (!globalThis.__GMI__.isRuntimeValid()) return false;
  try {
    if (typeof callback === "function") {
      chrome.runtime.sendMessage(message, callback);
    } else {
      chrome.runtime.sendMessage(message).catch(() => {});
    }
    return true;
  } catch {
    return false;
  }
};

globalThis.__GMI__.guardScript = function guardScript(key) {
  if (globalThis.__GMI__[key]) return false;
  globalThis.__GMI__[key] = true;
  return true;
};
