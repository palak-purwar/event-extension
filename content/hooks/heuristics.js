(() => {
  const R = window.__GMI_REGISTRY__;
  if (!R) return;

  const MAX_WRAPS = 20;
  const GLOBAL_NAME_RE = /^(analytics|tracker|telemetry|metrics|events)$/i;
  const GLOBAL_PARTIAL_RE = /analytics|tracker|telemetry|metrics|eventtrack/i;
  const TRACK_METHODS = ["track", "capture", "logEvent", "sendEvent", "recordEvent", "pushEvent"];
  let wrapCount = 0;

  function isTrackLikeMethod(name, fn) {
    return TRACK_METHODS.includes(name) && typeof fn === "function";
  }

  function shouldScanKey(key) {
    if (!key || R.isClaimed(key)) return false;
    if (key.startsWith("__") || key.startsWith("webkit")) return false;
    if (GLOBAL_NAME_RE.test(key)) return true;
    return GLOBAL_PARTIAL_RE.test(key);
  }

  function wrapCustomGlobal(key, obj) {
    if (!obj || wrapCount >= MAX_WRAPS || obj.__gmiCustomWrapped) return;
    const source = `Custom / ${key}`;
    let wrapped = false;

    for (const method of TRACK_METHODS) {
      if (!isTrackLikeMethod(method, obj[method])) continue;
      const original = obj[method].bind(obj);
      obj[method] = R.wrapFn(original, (...args) => {
        const kind = R.extractEventNameFromArgs(args) || method;
        R.emit(source, kind, {
          method,
          args: R.cloneSafe(args),
          eventName: kind,
          via: "sdk",
          global: key,
        });
      });
      wrapped = true;
    }

    if (wrapped) {
      obj.__gmiCustomWrapped = true;
      wrapCount += 1;
    }
  }

  function scanWindow() {
    if (wrapCount >= MAX_WRAPS) return;
    const keys = Object.getOwnPropertyNames(window);
    for (const key of keys) {
      if (!shouldScanKey(key)) continue;
      try {
        const val = window[key];
        if (val && typeof val === "object") wrapCustomGlobal(key, val);
      } catch {
        /* ignore cross-origin / sealed globals */
      }
    }
  }

  R.registerHeuristic({
    install() {
      scanWindow();
    },
    rescan() {
      scanWindow();
    },
  });
})();
