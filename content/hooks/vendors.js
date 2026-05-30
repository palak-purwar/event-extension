(() => {
  const R = window.__GMI_REGISTRY__;
  if (!R) return;

  const USER_METHODS = new Set([
    "identify", "group", "alias", "setUserId", "setUserProperties", "people.set", "people.set_once",
  ]);

  function sdkEmit(source, kind, method, args, extra = {}) {
    R.emit(source, kind || method, {
      method,
      args: R.cloneSafe(args),
      eventName: kind,
      via: "sdk",
      ...extra,
    });
  }

  function userSource(base, method) {
    return USER_METHODS.has(method) ? `${base} / user` : base;
  }

  function installSegment() {
    R.claimGlobal("analytics");
    const trackMethods = ["track", "page", "identify", "group", "alias"];

    function handleQueueItem(item) {
      if (!item) return;
      const method = Array.isArray(item) ? item[0] : item.method || item[0];
      const args = Array.isArray(item) ? item.slice(1) : item.args || [];
      if (!trackMethods.includes(method)) return;
      const source = userSource("Segment", method);
      const kind = method === "track" ? R.extractEventNameFromArgs(args) : method;
      sdkEmit(source, kind, method, args);
    }

    function wrapAnalytics(obj) {
      if (!obj || obj.__gmiSegmentWrapped) return obj;
      R.wrapObjectMethods(obj, trackMethods, (method, args) => {
        const source = userSource("Segment", method);
        const kind = method === "track" ? R.extractEventNameFromArgs(args) : method;
        sdkEmit(source, kind, method, args);
      });
      if (Array.isArray(obj)) R.wrapQueue(obj, handleQueueItem);
      obj.__gmiSegmentWrapped = true;
      return obj;
    }

    R.defineGlobal("analytics", wrapAnalytics);
  }

  function installAmplitude() {
    R.claimGlobal("amplitude");
    const methods = ["track", "logEvent", "identify", "setUserId", "setUserProperties"];

    function wrapAmp(obj) {
      if (!obj || obj.__gmiAmpWrapped) return obj;
      R.wrapObjectMethods(obj, methods, (method, args) => {
        const source = userSource("Amplitude", method);
        const kind =
          method === "track" || method === "logEvent"
            ? R.extractEventNameFromArgs(args) || (typeof args[0] === "string" ? args[0] : method)
            : method;
        sdkEmit(source, kind, method, args);
      });
      if (typeof obj.getInstance === "function" && !obj.getInstance.__gmiWrapped) {
        const orig = obj.getInstance.bind(obj);
        obj.getInstance = R.wrapFn(orig, function () {
          const inst = orig.apply(this, arguments);
          if (inst) wrapAmp(inst);
          return inst;
        });
      }
      obj.__gmiAmpWrapped = true;
      return obj;
    }

    R.defineGlobal("amplitude", wrapAmp);
  }

  function installMixpanel() {
    R.claimGlobal("mixpanel");
    function wrapMp(obj) {
      if (!obj || obj.__gmiMpWrapped) return obj;
      R.wrapObjectMethods(obj, ["track", "identify", "register", "people.set", "people.set_once"], (method, args) => {
        const source = userSource("Mixpanel", method);
        const kind = method === "track" ? R.extractEventNameFromArgs(args) : method;
        sdkEmit(source, kind, method, args);
      });
      obj.__gmiMpWrapped = true;
      return obj;
    }
    R.defineGlobal("mixpanel", wrapMp);
  }

  function installPostHog() {
    R.claimGlobal("posthog");
    function wrapPh(obj) {
      if (!obj || obj.__gmiPhWrapped) return obj;
      R.wrapObjectMethods(obj, ["capture", "identify", "group", "alias"], (method, args) => {
        const source = userSource("PostHog", method);
        const kind = method === "capture" ? R.extractEventNameFromArgs(args) : method;
        sdkEmit(source, kind, method, args);
      });
      obj.__gmiPhWrapped = true;
      return obj;
    }
    R.defineGlobal("posthog", wrapPh);
  }

  function installFbq() {
    R.claimGlobal("fbq");
    function wrapFbq(fn) {
      if (typeof fn !== "function" || fn.__gmiFbqWrapped) return fn;
      const wrapped = R.wrapFn(fn, (...args) => {
        const cmd = args[0];
        if (cmd === "track" || cmd === "trackCustom") {
          const kind = typeof args[1] === "string" ? args[1] : cmd;
          sdkEmit("Meta Pixel", kind, cmd, args);
        }
      });
      wrapped.__gmiFbqWrapped = true;
      if (Array.isArray(fn.queue)) R.wrapQueue(fn.queue, (item) => {
        if (Array.isArray(item) && (item[0] === "track" || item[0] === "trackCustom")) {
          sdkEmit("Meta Pixel", item[1] || item[0], item[0], item.slice(1));
        }
      });
      return wrapped;
    }
    R.defineGlobal("fbq", wrapFbq);
  }

  function installAdobeLaunch() {
    R.claimGlobal("_satellite");
    function wrapSat(obj) {
      if (!obj || obj.__gmiAdobeWrapped) return obj;
      R.wrapObjectMethods(obj, ["track", "trackInline"], (method, args) => {
        const kind = R.extractEventNameFromArgs(args) || method;
        sdkEmit("Adobe Launch", kind, method, args);
      });
      obj.__gmiAdobeWrapped = true;
      return obj;
    }
    R.defineGlobal("_satellite", wrapSat);
  }

  function installRudderStack() {
    R.claimGlobal("rudderanalytics");
    const methods = ["track", "page", "identify", "alias", "group"];
    function wrapRs(obj) {
      if (!obj || obj.__gmiRsWrapped) return obj;
      R.wrapObjectMethods(obj, methods, (method, args) => {
        const source = userSource("RudderStack", method);
        const kind = method === "track" ? R.extractEventNameFromArgs(args) : method;
        sdkEmit(source, kind, method, args);
      });
      if (Array.isArray(obj)) R.wrapQueue(obj, (item) => {
        if (Array.isArray(item) && methods.includes(item[0])) {
          const source = userSource("RudderStack", item[0]);
          const kind = item[0] === "track" ? item[1] : item[0];
          sdkEmit(source, kind, item[0], item.slice(1));
        }
      });
      obj.__gmiRsWrapped = true;
      return obj;
    }
    R.defineGlobal("rudderanalytics", wrapRs);
  }

  function installSnowplow() {
    for (const key of ["snowplow", "sp"]) {
      R.claimGlobal(key);
      R.defineGlobal(key, (fn) => {
        if (typeof fn !== "function" || fn.__gmiSpWrapped) return fn;
        return R.wrapFn(fn, (...args) => {
          const method = typeof args[0] === "string" ? args[0] : "call";
          if (/track/i.test(method)) {
            const kind = args[1] && typeof args[1] === "string" ? `${method}:${args[1]}` : method;
            sdkEmit("Snowplow", kind, method, args);
          }
        });
      });
    }
  }

  function installHeap() {
    R.claimGlobal("heap");
    function wrapHeap(obj) {
      if (!obj || obj.__gmiHeapWrapped) return obj;
      R.wrapObjectMethods(obj, ["track", "identify", "addUserProperties"], (method, args) => {
        const source = userSource("Heap", method);
        const kind = method === "track" ? R.extractEventNameFromArgs(args) : method;
        sdkEmit(source, kind, method, args);
      });
      obj.__gmiHeapWrapped = true;
      return obj;
    }
    R.defineGlobal("heap", wrapHeap);
  }

  function installPixelFn(key, source, trackCmds = ["track", "page"]) {
    R.claimGlobal(key);
    R.defineGlobal(key, (fn) => {
      if (typeof fn !== "function" || fn.__gmiPxWrapped) return fn;
      const wrapped = R.wrapFn(fn, (...args) => {
        const cmd = args[0];
        if (trackCmds.includes(cmd)) {
          const kind = typeof args[1] === "string" ? args[1] : cmd;
          sdkEmit(source, kind, cmd, args);
        }
      });
      wrapped.__gmiPxWrapped = true;
      if (Array.isArray(fn.queue)) {
        R.wrapQueue(fn.queue, (item) => {
          if (Array.isArray(item) && trackCmds.includes(item[0])) {
            sdkEmit(source, item[1] || item[0], item[0], item.slice(1));
          }
        });
      }
      return wrapped;
    });
  }

  function installHotjar() {
    R.claimGlobal("hj");
    R.defineGlobal("hj", (fn) => {
      if (typeof fn !== "function" || fn.__gmiHjWrapped) return fn;
      return R.wrapFn(fn, (...args) => {
        const cmd = args[0];
        if (cmd === "event" || cmd === "identify") {
          const source = cmd === "identify" ? "Hotjar / user" : "Hotjar";
          const kind = cmd === "event" ? R.extractEventNameFromArgs(args, 1) || args[1] : cmd;
          sdkEmit(source, kind, cmd, args);
        }
      });
    });
  }

  R.registerVendor({
    id: "vendors",
    install() {
      installSegment();
      installAmplitude();
      installMixpanel();
      installPostHog();
      installFbq();
      installAdobeLaunch();
      installRudderStack();
      installSnowplow();
      installHeap();
      installPixelFn("ttq", "TikTok Pixel");
      installPixelFn("pintrk", "Pinterest");
      installPixelFn("lintrk", "LinkedIn Insight");
      installHotjar();
    },
    rescan() {
      for (const key of ["analytics", "amplitude", "mixpanel", "posthog", "fbq", "_satellite", "rudderanalytics", "heap", "ttq", "pintrk", "lintrk", "hj"]) {
        try {
          const val = window[key];
          if (val && !val.__gmiSegmentWrapped && !val.__gmiAmpWrapped && !val.__gmiMpWrapped && !val.__gmiPhWrapped && !val.__gmiFbqWrapped && !val.__gmiAdobeWrapped && !val.__gmiRsWrapped && !val.__gmiHeapWrapped && !val.__gmiPxWrapped && !val.__gmiHjWrapped) {
            /* defineGlobal handles on next access; trigger wrap by reading */
          }
        } catch {
          /* ignore */
        }
      }
    },
  });
})();
