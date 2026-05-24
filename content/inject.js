(() => {
  if (window.__GMI_INJECT__) return;
  window.__GMI_INJECT__ = true;

  const EVENT_NAME = "__ga_moe_inspector__";

  function emit(source, kind, payload) {
    document.dispatchEvent(
      new CustomEvent(EVENT_NAME, {
        detail: { source, kind, payload, timestamp: Date.now(), url: location.href },
        bubbles: false,
        cancelable: false,
      })
    );
  }

  function moeSourceForMethod(method) {
    return isMoeTrackMethod(method) ? "MoEngage" : "MoEngage / user";
  }

  function emitMoEngageCall(method, args, via) {
    const normalized = String(method).split(".").pop();
    const source = moeSourceForMethod(normalized);
    const isTrack = source === "MoEngage";
    const eventName = isTrack ? moEventName(normalized, args) : normalized;
    emit(source, eventName, {
      method: normalized,
      eventName,
      args: cloneSafe(args),
      category: isTrack ? "event" : "user",
      ...(via ? { via } : {}),
    });
  }

  function cloneSafe(value, depth = 0) {
    if (depth > 6) return "[Max depth]";
    if (value == null || typeof value !== "object") return value;
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return value.map((item) => cloneSafe(item, depth + 1));
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      try {
        out[key] = cloneSafe(val, depth + 1);
      } catch {
        out[key] = String(val);
      }
    }
    return out;
  }

  function extractEventName(entry) {
    if (!entry || typeof entry !== "object") return null;

    if (typeof entry.event === "string" && entry.event) return entry.event;

    // gtag Arguments { 0:'event', 1:'name', 2:{...} }
    const cmd = entry[0] ?? entry["0"];
    const arg1 = entry[1] ?? entry["1"];
    if (cmd === "event" && typeof arg1 === "string") return arg1;

    if (typeof entry.en === "string") return entry.en;
    if (typeof entry.eventName === "string") return entry.eventName;
    if (typeof entry.event_name === "string") return entry.event_name;

    return null;
  }

  function classifyDataLayerEntry(entry) {
    const name = extractEventName(entry);
    if (name) return name;
    if (!entry || typeof entry !== "object") return "push";
    const cmd = entry[0] ?? entry["0"];
    if (cmd === "config") return "gtag-config";
    if (cmd === "set") return "gtag-set";
    if (cmd === "consent") return "gtag-consent";
    if (cmd === "js") return "gtag-js";
    return "push";
  }

  function wrapDataLayerPush(dataLayer) {
    if (!dataLayer || dataLayer.__gaMoeWrapped) return;
    const originalPush = dataLayer.push.bind(dataLayer);
    dataLayer.push = function (...args) {
      for (const entry of args) {
        const kind = classifyDataLayerEntry(entry);
        emit("GTM / dataLayer", kind, cloneSafe(entry));
      }
      return originalPush(...args);
    };
    dataLayer.__gaMoeWrapped = true;
  }

  function installDataLayerHook() {
    let internal = window.dataLayer;
    if (!Array.isArray(internal)) internal = [];
    wrapDataLayerPush(internal);

    if (Object.getOwnPropertyDescriptor(window, "dataLayer")?.configurable === false) {
      wrapDataLayerPush(window.dataLayer);
      return;
    }

    try {
      Object.defineProperty(window, "dataLayer", {
        configurable: true,
        enumerable: true,
        get() {
          return internal;
        },
        set(next) {
          internal = next;
          wrapDataLayerPush(internal);
        },
      });
    } catch {
      wrapDataLayerPush(window.dataLayer);
    }
  }

  function installGtagHook() {
    let internal = window.gtag;

    function wrap(fn) {
      if (typeof fn !== "function" || fn.__gaMoeWrapped) return fn;
      const wrapped = function (...args) {
        const [command, nameOrTargetId, params] = args;
        if (command === "event") {
          emit("GA4 / gtag", nameOrTargetId || "event", {
            command,
            name: nameOrTargetId,
            params: cloneSafe(params),
          });
        } else if (command === "config" || command === "set" || command === "consent") {
          emit("GA4 / gtag", command, { command, targetOrAction: nameOrTargetId, params: cloneSafe(params) });
        }
        return fn.apply(this, args);
      };
      wrapped.__gaMoeWrapped = true;
      return wrapped;
    }

    if (typeof internal === "function") internal = wrap(internal);

    try {
      Object.defineProperty(window, "gtag", {
        configurable: true,
        enumerable: true,
        get() {
          return internal;
        },
        set(next) {
          internal = wrap(next);
        },
      });
    } catch {
      if (typeof window.gtag === "function") window.gtag = wrap(window.gtag);
    }
  }

  function installGaHook() {
    let internal = window.ga;
    function wrap(fn) {
      if (typeof fn !== "function" || fn.__gaMoeWrapped) return fn;
      const wrapped = function (...args) {
        const hitType = args[0];
        const eventAction = args[1];
        const eventLabel = args[2];
        if (hitType === "send" && args[1] === "event") {
          emit("GA / ga()", eventLabel || eventAction || "event", cloneSafe({ args }));
        } else if (hitType === "event") {
          emit("GA / ga()", eventAction || "event", cloneSafe({ args }));
        }
        return fn.apply(this, args);
      };
      wrapped.__gaMoeWrapped = true;
      return wrapped;
    }

    if (typeof internal === "function") internal = wrap(internal);
    try {
      Object.defineProperty(window, "ga", {
        configurable: true,
        enumerable: true,
        get() {
          return internal;
        },
        set(next) {
          internal = wrap(next);
        },
      });
    } catch {
      /* ignore */
    }
  }

  function moEventName(method, args) {
    const trackMethods = new Set([
      "track_event", "track", "trackEvent", "track_page_view", "trackPageView",
      "moe_events", "moeEvents",
    ]);
    const normalized = method?.includes?.(".") ? method.split(".").pop() : method;

    if (trackMethods.has(normalized) && args?.[0] != null) {
      if (typeof args[0] === "string") return args[0];
      if (typeof args[0] === "object") {
        return args[0].event_name || args[0].eventName || args[0].name || args[0].event || normalized;
      }
    }
    if (normalized === "track_page_view" || normalized === "trackPageView") return "page_view";
    return normalized || method;
  }

  const MOE_WRAP_METHODS = [
    "track_event", "track", "trackEvent", "track_page_view", "trackPageView",
    "moe_events", "moeEvents",
    "add_user_attribute", "add_unique_user_attribute", "setUserAttribute",
    "add_first_name", "setFirstName", "add_last_name", "setLastName",
    "add_email", "setEmailId", "add_mobile", "setMobileNumber",
    "add_user_name", "setUserName", "add_gender", "setGender",
    "add_birthday", "setBirthDate", "setAlias", "destroy_session", "logoutUser",
    "identifyUser", "update_unique_user_id", "updateUniqueUserId",
  ];

  const MOE_TRACK_METHODS = new Set([
    "track_event", "track", "trackEvent", "track_page_view", "trackPageView",
    "moe_events", "moeEvents",
  ]);

  function isMoeTrackMethod(name) {
    const normalized = String(name).split(".").pop();
    return MOE_TRACK_METHODS.has(normalized);
  }

  function wrapMoeMethod(method, original) {
    if (typeof original !== "function" || original.__gaMoeWrapped) return original;
    const wrapped = function (...args) {
      emitMoEngageCall(method, args);
      return original.apply(this, args);
    };
    wrapped.__gaMoeWrapped = true;
    return wrapped;
  }

  function wrapMoEngageObject(obj) {
    if (!obj || (typeof obj !== "object" && typeof obj !== "function") || obj.__gaMoeWrappedObj) return obj;

    for (const method of MOE_WRAP_METHODS) {
      if (typeof obj[method] !== "function" || obj[method].__gaMoeWrapped) continue;
      obj[method] = wrapMoeMethod(method, obj[method].bind(obj));
    }

    obj.__gaMoeWrappedObj = true;
    return obj;
  }

  function wrapMoEngageFactory(fn) {
    if (typeof fn !== "function" || fn.__gaMoeFactoryWrapped) return fn;
    const wrapped = function (...args) {
      const result = fn.apply(this, args);
      if (result && typeof result === "object") wrapMoEngageObject(result);
      return result;
    };
    wrapped.__gaMoeFactoryWrapped = true;
    wrapMoEngageObject(wrapped);
    return wrapped;
  }

  function emitMoEngageQueueItem(item) {
    if (!item || typeof item !== "object") return;
    const method = item.f || item.function || item.method || item.name || "queue";
    const args = item.a || item.args || item.arguments || [];
    emitMoEngageCall(method, args, "moengage_q");
  }

  function wrapMoEngageQueue(queue) {
    if (!queue || queue.__gaMoeWrapped) return;
    const originalPush = queue.push.bind(queue);
    queue.push = function (...items) {
      for (const item of items) emitMoEngageQueueItem(item);
      return originalPush(...items);
    };
    queue.__gaMoeWrapped = true;

    // Process items queued before our hook loaded
    for (const item of queue) emitMoEngageQueueItem(item);
  }

  function installMoEngageQueueHook() {
    wrapMoEngageQueue(window.moengage_q);

    let internal = window.moengage_q;
    if (Object.getOwnPropertyDescriptor(window, "moengage_q")?.configurable === false) return;

    try {
      Object.defineProperty(window, "moengage_q", {
        configurable: true,
        enumerable: true,
        get() {
          return internal;
        },
        set(next) {
          internal = next;
          wrapMoEngageQueue(internal);
        },
      });
    } catch {
      /* ignore */
    }
  }

  function scanForMoEngageInstances() {
    const keys = ["Moengage", "MoEngage", "moe", "_moe", "webengage", "WebEngage"];
    for (const key of keys) {
      try {
        const val = window[key];
        if (val && typeof val === "object") wrapMoEngageObject(val);
        else if (typeof val === "function") wrapMoEngageObject(val);
      } catch {
        /* ignore cross-origin / sealed globals */
      }
    }
  }

  function defineMoEngageGlobal(key) {
    let internal = window[key];

    if (internal != null) {
      if (typeof internal === "object") wrapMoEngageObject(internal);
      else if (typeof internal === "function") internal = wrapMoEngageFactory(internal);
    }

    const desc = Object.getOwnPropertyDescriptor(window, key);
    if (desc && !desc.configurable) return;

    try {
      Object.defineProperty(window, key, {
        configurable: true,
        enumerable: true,
        get() {
          return internal;
        },
        set(next) {
          if (next == null) {
            internal = next;
            return;
          }
          if (typeof next === "function") {
            internal = wrapMoEngageFactory(next);
            return;
          }
          wrapMoEngageObject(next);
          internal = next;
        },
      });
    } catch {
      /* ignore */
    }
  }

  function installMoeFactoryHook() {
    let internal = window.moe;
    if (typeof internal === "function" && !internal.__gaMoeFactoryWrapped) {
      internal = wrapMoEngageFactory(internal);
    }

    const desc = Object.getOwnPropertyDescriptor(window, "moe");
    if (desc && !desc.configurable) {
      if (typeof window.moe === "function" && !window.moe.__gaMoeFactoryWrapped) {
        try {
          window.moe = wrapMoEngageFactory(window.moe);
        } catch {
          /* ignore */
        }
      }
      return;
    }

    try {
      Object.defineProperty(window, "moe", {
        configurable: true,
        enumerable: true,
        get() {
          return internal;
        },
        set(next) {
          internal = typeof next === "function" ? wrapMoEngageFactory(next) : next;
        },
      });
    } catch {
      /* ignore */
    }
  }

  function installMoeAutomatedEventsHook() {
    if (window.__gaMoeAutomatedHook) return;
    window.__gaMoeAutomatedHook = true;
    window.addEventListener(
      "MOE_AUTOMATED_EVENTS",
      (event) => {
        const detail = event.detail || {};
        const name = detail.name || detail.event || detail.event_name || "automated";
        const pageLike = /page|view|visit|screen|route|landed|loaded/i.test(name)
          && !/session_start|session_end|user_engagement|push_token|notification/i.test(name);
        emit("MoEngage", name, {
          eventName: name,
          data: cloneSafe(detail.data || detail),
          via: "MOE_AUTOMATED_EVENTS",
          ...(pageLike ? { method: "track_page_view" } : {}),
        });
      },
      true
    );
  }

  function installMoEngageHook() {
    installMoEngageQueueHook();
    scanForMoEngageInstances();

    for (const key of ["Moengage", "MoEngage", "webengage", "WebEngage"]) {
      defineMoEngageGlobal(key);
    }

    installMoeFactoryHook();
    installMoeAutomatedEventsHook();
  }

  function extractMoeEventsFromJson(obj, out, depth = 0) {
    if (!obj || typeof obj !== "object" || depth > 8) return out;

    if (typeof obj.event_name === "string") out.push(obj.event_name);
    if (typeof obj.eventName === "string") out.push(obj.eventName);
    if (typeof obj.e_name === "string") out.push(obj.e_name);
    if (typeof obj.e_n === "string") out.push(obj.e_n);
    if (typeof obj.name === "string" && (obj.attributes || obj.properties || obj.event_attrs || obj.type === "event")) {
      out.push(obj.name);
    }

    for (const key of ["actions", "events", "ViewsInfo", "viewsInfo", "data", "payload", "batch"]) {
      if (Array.isArray(obj[key])) {
        for (const item of obj[key]) extractMoeEventsFromJson(item, out, depth + 1);
      }
    }

    if (depth < 4) {
      for (const val of Object.values(obj)) {
        if (val && typeof val === "object") extractMoeEventsFromJson(val, out, depth + 1);
      }
    }
    return out;
  }

  async function bodyToText(body) {
    if (body == null) return "";
    if (typeof body === "string") return body;
    if (body instanceof URLSearchParams) return body.toString();
    if (body instanceof ArrayBuffer) return new TextDecoder().decode(body);
    if (body instanceof FormData) {
      const chunks = [];
      for (const [key, value] of body.entries()) {
        chunks.push(`${key}=${typeof value === "string" ? value : "[binary]"}`);
      }
      return chunks.join("&");
    }
    if (typeof Blob !== "undefined" && body instanceof Blob) {
      try {
        return await body.text();
      } catch {
        return "";
      }
    }
    try {
      return String(body);
    } catch {
      return "";
    }
  }

  function parseMoeNetworkText(text) {
    if (!text) return [];
    const names = [];
    try {
      const json = JSON.parse(text);
      if (Array.isArray(json)) {
        for (const item of json) extractMoeEventsFromJson(item, names);
      } else {
        extractMoeEventsFromJson(json, names);
      }
    } catch {
      for (const m of text.matchAll(/"event_name"\s*:\s*"([^"\\]+)"/g)) names.push(m[1]);
      for (const m of text.matchAll(/"eventName"\s*:\s*"([^"\\]+)"/g)) names.push(m[1]);
      for (const m of text.matchAll(/"e_n"\s*:\s*"([^"\\]+)"/g)) names.push(m[1]);
      for (const m of text.matchAll(/event_name=([^&]+)/g)) names.push(decodeURIComponent(m[1]));
    }
    return [...new Set(names.filter(Boolean))];
  }

  function parseMoeNetworkBody(body) {
    if (!body) return [];
    if (typeof body === "string" || body instanceof URLSearchParams || body instanceof ArrayBuffer) {
      let text = "";
      if (typeof body === "string") text = body;
      else if (body instanceof URLSearchParams) text = body.toString();
      else text = new TextDecoder().decode(body);
      return parseMoeNetworkText(text);
    }
    return [];
  }

  async function parseMoeNetworkBodyAsync(body) {
    const text = await bodyToText(body);
    return parseMoeNetworkText(text);
  }

  function isMoEngageUrl(url) {
    return /moengage\.com|webengage\.com/i.test(url);
  }

  function parseCollectUrl(rawUrl) {
    try {
      const url = new URL(rawUrl, location.href);
      const host = url.hostname;
      if (!/google-analytics\.com|analytics\.google\.com|googletagmanager\.com|doubleclick\.net/.test(host)) {
        return null;
      }
      const en = url.searchParams.get("en") || url.searchParams.get("event");
      if (en) return { source: "GA4 / network", kind: en, payload: { url: url.pathname + url.search } };

      // POST body sometimes url-encoded in beacon
      return null;
    } catch {
      return null;
    }
  }

  function parseBodyForEvents(body) {
    if (!body) return [];
    const text = typeof body === "string" ? body : "";
    const events = [];
    const enMatch = text.match(/(?:^|&|;)en=([^&;]+)/);
    if (enMatch) events.push(decodeURIComponent(enMatch[1].replace(/\+/g, " ")));
    return events;
  }

  function emitNetworkHit(rawUrl, body) {
    if (isMoEngageUrl(rawUrl)) {
      const names = parseMoeNetworkBody(body);
      for (const name of names) {
        emit("MoEngage", name, { via: "network", url: rawUrl, eventName: name });
      }
      if (names.length === 0 && (body instanceof FormData || (typeof Blob !== "undefined" && body instanceof Blob))) {
        parseMoeNetworkBodyAsync(body).then((asyncNames) => {
          for (const name of asyncNames) {
            emit("MoEngage", name, { via: "network", url: rawUrl, eventName: name });
          }
        });
      }
      if (!/google-analytics|googletagmanager|doubleclick/i.test(rawUrl)) return;
    }

    const parsed = parseCollectUrl(rawUrl);
    if (parsed) emit(parsed.source, parsed.kind, parsed.payload);

    for (const name of parseBodyForEvents(body)) {
      emit("GA4 / network", name, { url: rawUrl, via: "body" });
    }
  }

  function installNetworkHooks() {
    if (window.__gaMoeNetworkWrapped) return;
    window.__gaMoeNetworkWrapped = true;

    const origFetch = window.fetch;
    if (typeof origFetch === "function") {
      window.fetch = function (input, init) {
        const url = typeof input === "string" ? input : input?.url;
        if (url) emitNetworkHit(url, init?.body);
        return origFetch.apply(this, arguments);
      };
    }

    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (_method, url) {
      this.__gaMoeUrl = url;
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (body) {
      if (this.__gaMoeUrl) emitNetworkHit(this.__gaMoeUrl, body);
      return origSend.apply(this, arguments);
    };

    const origBeacon = navigator.sendBeacon?.bind(navigator);
    if (origBeacon) {
      navigator.sendBeacon = function (url, data) {
        emitNetworkHit(url, data);
        return origBeacon(url, data);
      };
    }
  }

  function rewrapDataLayer() {
    if (Array.isArray(window.dataLayer) && !window.dataLayer.__gaMoeWrapped) {
      wrapDataLayerPush(window.dataLayer);
    }
  }

  installDataLayerHook();
  installGtagHook();
  installGaHook();
  installMoEngageHook();
  installNetworkHooks();

  setInterval(() => {
    rewrapDataLayer();
    scanForMoEngageInstances();
  }, 2000);

  window.addEventListener("load", () => {
    rewrapDataLayer();
    installMoEngageHook();
    scanForMoEngageInstances();
  });
})();
