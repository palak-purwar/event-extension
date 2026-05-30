(() => {
  if (window.__GMI_REGISTRY__) return;

  const vendors = [];
  const networkParsers = [];
  const heuristicInstallers = [];
  const claimedGlobals = new Set();
  let emitFn = null;
  let cloneSafeFn = null;

  const STATIC_ASSET_RE = /\.(js|css|png|jpe?g|gif|webp|svg|woff2?|ttf|eot|ico|map)(\?|$)/i;
  const SKIP_HOSTS_RE = /^(fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net|unpkg\.com)$/i;

  function emit(source, kind, payload) {
    emitFn?.(source, kind, payload);
  }

  function cloneSafe(value, depth) {
    return cloneSafeFn ? cloneSafeFn(value, depth) : value;
  }

  function wrapFn(fn, hook) {
    if (typeof fn !== "function" || fn.__gmiWrapped) return fn;
    const wrapped = function (...args) {
      try {
        hook.apply(this, args);
      } catch {
        /* ignore hook errors */
      }
      return fn.apply(this, args);
    };
    wrapped.__gmiWrapped = true;
    return wrapped;
  }

  function defineGlobal(key, wrapValue) {
    let internal = window[key];
    if (internal != null) internal = wrapValue(internal);

    const desc = Object.getOwnPropertyDescriptor(window, key);
    if (desc && !desc.configurable) {
      try {
        if (window[key] != null) window[key] = wrapValue(window[key]);
      } catch {
        /* ignore */
      }
      return;
    }

    try {
      Object.defineProperty(window, key, {
        configurable: true,
        enumerable: true,
        get() {
          return internal;
        },
        set(next) {
          internal = next == null ? next : wrapValue(next);
        },
      });
    } catch {
      /* ignore */
    }
  }

  function claimGlobal(key) {
    claimedGlobals.add(String(key));
  }

  function isClaimed(key) {
    return claimedGlobals.has(String(key));
  }

  function extractEventNameFromArgs(args, idx = 0) {
    const val = args?.[idx];
    if (typeof val === "string" && val) return val;
    if (val && typeof val === "object") {
      return val.event || val.name || val.eventName || val.event_name || null;
    }
    return null;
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

  function syncBodyText(body) {
    if (body == null) return "";
    if (typeof body === "string") return body;
    if (body instanceof URLSearchParams) return body.toString();
    if (body instanceof ArrayBuffer) return new TextDecoder().decode(body);
    return "";
  }

  function needsAsyncBody(body) {
    return body instanceof FormData || (typeof Blob !== "undefined" && body instanceof Blob);
  }

  function extractNamesFromJson(obj, out, depth = 0) {
    if (!obj || typeof obj !== "object" || depth > 8) return out;
    for (const key of ["event", "event_name", "eventName", "type", "name", "e_n", "e_name"]) {
      if (typeof obj[key] === "string" && obj[key]) out.push(obj[key]);
    }
    for (const key of ["actions", "events", "batch", "data", "payload"]) {
      if (Array.isArray(obj[key])) {
        for (const item of obj[key]) extractNamesFromJson(item, out, depth + 1);
      }
    }
    if (depth < 4) {
      for (const val of Object.values(obj)) {
        if (val && typeof val === "object") extractNamesFromJson(val, out, depth + 1);
      }
    }
    return out;
  }

  function extractEventNamesFromText(text) {
    if (!text) return [];
    const names = [];
    try {
      const json = JSON.parse(text);
      if (Array.isArray(json)) {
        for (const item of json) extractNamesFromJson(item, names);
      } else {
        extractNamesFromJson(json, names);
      }
    } catch {
      for (const m of text.matchAll(/"(?:event|event_name|eventName|type|name|e_n)"\s*:\s*"([^"\\]+)"/g)) {
        names.push(m[1]);
      }
      for (const m of text.matchAll(/(?:^|&|;)(?:event|event_name|en|e_n)=([^&;]+)/g)) {
        names.push(decodeURIComponent(m[1].replace(/\+/g, " ")));
      }
    }
    return [...new Set(names.filter(Boolean))];
  }

  function isStaticAsset(url) {
    try {
      const u = new URL(url, location.href);
      if (SKIP_HOSTS_RE.test(u.hostname)) return true;
      return STATIC_ASSET_RE.test(u.pathname);
    } catch {
      return false;
    }
  }

  function looksLikeAnalyticsUrl(url) {
    try {
      const u = new URL(url, location.href);
      const path = u.pathname.toLowerCase();
      const host = u.hostname.toLowerCase();
      if (/\.(ingest|telemetry|metrics|analytics|events)\./.test(host)) return true;
      if (/^(events|metrics|telemetry|analytics|track|collect|beacon|pixel|log)\./.test(host)) return true;
      return /\/(track|collect|events|pixel|beacon|log|analytics|event|batch)(\/|$|\?)/.test(path);
    } catch {
      return false;
    }
  }

  function tryOtherBucket(url, text) {
    if (!looksLikeAnalyticsUrl(url)) return;
    const names = extractEventNamesFromText(text);
    if (names.length === 0) {
      try {
        const u = new URL(url, location.href);
        const qEvent = u.searchParams.get("event") || u.searchParams.get("en") || u.searchParams.get("e");
        if (qEvent) names.push(qEvent);
      } catch {
        /* ignore */
      }
    }
    const kind = names[0] || "unknown";
    const snippet = text && text.length > 500 ? `${text.slice(0, 500)}…` : text;
    try {
      const u = new URL(url, location.href);
      emit("Other / network", kind, {
        via: "network",
        url,
        host: u.hostname,
        path: u.pathname,
        bodySnippet: snippet || undefined,
        inferredBy: "heuristic",
        eventName: kind,
      });
    } catch {
      emit("Other / network", kind, { via: "network", url, inferredBy: "heuristic", eventName: kind });
    }
  }

  function runNetworkParsers(url, text, body) {
    let matched = false;
    for (const parser of networkParsers) {
      try {
        if (!parser.test(url)) continue;
        const results = parser.parse(url, text, body) || [];
        for (const r of results) {
          matched = true;
          emit(r.source, r.name, {
            via: "network",
            url,
            eventName: r.name,
            ...(r.payload || {}),
          });
        }
        if (results.length > 0 && parser.stop) return true;
      } catch {
        /* ignore parser errors */
      }
    }
    return matched;
  }

  function emitNetworkHit(rawUrl, body) {
    const url = String(rawUrl || "");
    if (!url || isStaticAsset(url)) return;

    const syncText = syncBodyText(body);
    const matched = runNetworkParsers(url, syncText, body);

    if (needsAsyncBody(body)) {
      bodyToText(body).then((text) => {
        if (!matched) runNetworkParsers(url, text, body);
        if (!matched && !runNetworkParsers(url, text, body)) tryOtherBucket(url, text);
      });
      return;
    }

    if (!matched) tryOtherBucket(url, syncText);
  }

  function wrapObjectMethods(obj, methods, handler) {
    if (!obj || (typeof obj !== "object" && typeof obj !== "function") || obj.__gmiObjWrapped) return obj;
    for (const method of methods) {
      if (typeof obj[method] !== "function" || obj[method].__gmiWrapped) continue;
      const original = obj[method].bind(obj);
      obj[method] = wrapFn(original, (...args) => handler(method, args));
    }
    obj.__gmiObjWrapped = true;
    return obj;
  }

  function wrapQueue(queue, onItem) {
    if (!queue || queue.__gmiQueueWrapped) return;
    const originalPush = queue.push.bind(queue);
    queue.push = function (...items) {
      for (const item of items) onItem(item);
      return originalPush(...items);
    };
    queue.__gmiQueueWrapped = true;
    for (const item of queue) onItem(item);
  }

  window.__GMI_REGISTRY__ = {
    emit,
    cloneSafe,
    wrapFn,
    defineGlobal,
    claimGlobal,
    isClaimed,
    wrapObjectMethods,
    wrapQueue,
    extractEventNameFromArgs,
    extractEventNamesFromText,
    bodyToText,
    registerVendor(spec) {
      vendors.push(spec);
    },
    registerNetworkParser(spec) {
      networkParsers.push(spec);
    },
    registerHeuristic(installer) {
      heuristicInstallers.push(installer);
    },
    init(emit, cs) {
      emitFn = emit;
      cloneSafeFn = cs;
    },
    installAll() {
      for (const v of vendors) {
        try {
          v.install?.(window.__GMI_REGISTRY__);
        } catch {
          /* ignore */
        }
      }
      for (const h of heuristicInstallers) {
        try {
          h.install?.(window.__GMI_REGISTRY__);
        } catch {
          /* ignore */
        }
      }
    },
    rescan() {
      for (const v of vendors) {
        try {
          v.rescan?.(window.__GMI_REGISTRY__);
        } catch {
          /* ignore */
        }
      }
      for (const h of heuristicInstallers) {
        try {
          h.rescan?.(window.__GMI_REGISTRY__);
        } catch {
          /* ignore */
        }
      }
    },
    emitNetworkHit,
  };
})();
