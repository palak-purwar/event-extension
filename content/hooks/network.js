(() => {
  const R = window.__GMI_REGISTRY__;
  if (!R) return;

  function moeExtractFromJson(obj, out, depth = 0) {
    if (!obj || typeof obj !== "object" || depth > 8) return out;
    if (typeof obj.event_name === "string") out.push(obj.event_name);
    if (typeof obj.eventName === "string") out.push(obj.eventName);
    if (typeof obj.e_n === "string") out.push(obj.e_n);
    if (typeof obj.name === "string" && (obj.attributes || obj.properties || obj.event_attrs || obj.type === "event")) {
      out.push(obj.name);
    }
    for (const key of ["actions", "events", "ViewsInfo", "viewsInfo", "data", "payload", "batch"]) {
      if (Array.isArray(obj[key])) {
        for (const item of obj[key]) moeExtractFromJson(item, out, depth + 1);
      }
    }
    if (depth < 4) {
      for (const val of Object.values(obj)) {
        if (val && typeof val === "object") moeExtractFromJson(val, out, depth + 1);
      }
    }
    return out;
  }

  function parseMoeText(text) {
    if (!text) return [];
    const names = [];
    try {
      const json = JSON.parse(text);
      if (Array.isArray(json)) {
        for (const item of json) moeExtractFromJson(item, names);
      } else {
        moeExtractFromJson(json, names);
      }
    } catch {
      for (const m of text.matchAll(/"event_name"\s*:\s*"([^"\\]+)"/g)) names.push(m[1]);
      for (const m of text.matchAll(/"eventName"\s*:\s*"([^"\\]+)"/g)) names.push(m[1]);
      for (const m of text.matchAll(/"e_n"\s*:\s*"([^"\\]+)"/g)) names.push(m[1]);
      for (const m of text.matchAll(/event_name=([^&]+)/g)) names.push(decodeURIComponent(m[1]));
    }
    return [...new Set(names.filter(Boolean))];
  }

  function namesToResults(source, names) {
    return names.map((name) => ({ source, name }));
  }

  R.registerNetworkParser({
    id: "moengage",
    test: (url) => /moengage\.com|webengage\.com/i.test(url),
    stop: true,
    parse(_url, text) {
      return namesToResults("MoEngage", parseMoeText(text));
    },
  });

  R.registerNetworkParser({
    id: "ga4-collect",
    test: (url) => {
      try {
        const host = new URL(url, location.href).hostname;
        return /google-analytics\.com|analytics\.google\.com|googletagmanager\.com|doubleclick\.net/.test(host);
      } catch {
        return false;
      }
    },
    parse(url, text) {
      const results = [];
      try {
        const u = new URL(url, location.href);
        const en = u.searchParams.get("en") || u.searchParams.get("event");
        if (en) results.push({ source: "GA4 / network", name: en, payload: { url: u.pathname + u.search } });
      } catch {
        /* ignore */
      }
      const enMatch = text.match(/(?:^|&|;)en=([^&;]+)/);
      if (enMatch) {
        results.push({
          source: "GA4 / network",
          name: decodeURIComponent(enMatch[1].replace(/\+/g, " ")),
          payload: { via: "body" },
        });
      }
      return results;
    },
  });

  const NAMED_HOSTS = [
    { test: /api\.segment\.io|cdn\.segment\.com/i, source: "Segment / network" },
    { test: /api\.amplitude\.com|api2\.amplitude\.com/i, source: "Amplitude / network" },
    { test: /api\.mixpanel\.com|api-js\.mixpanel\.com/i, source: "Mixpanel / network" },
    { test: /posthog\.com/i, source: "PostHog / network" },
    { test: /graph\.facebook\.com/i, source: "Meta Pixel / network" },
    { test: /analytics\.tiktok\.com/i, source: "TikTok Pixel / network" },
    { test: /ct\.pinterest\.com/i, source: "Pinterest / network" },
    { test: /px\.ads\.linkedin\.com|snap\.licdn\.com/i, source: "LinkedIn Insight / network" },
    { test: /rudderstack\.com|rudderlabs\.com|cdn\.rudderlabs\.com/i, source: "RudderStack / network" },
    { test: /heap-api\.com|heapanalytics\.com/i, source: "Heap / network" },
    { test: /hotjar\.com|insights\.hotjar\.com/i, source: "Hotjar / network" },
    { test: /snowplow\.io|collector\./i, source: "Snowplow / network" },
    { test: /demdex\.net|omtrdc\.net|2o7\.net|adobe\.com.*\/b\/ss\//i, source: "Adobe Launch / network" },
  ];

  for (const { test, source } of NAMED_HOSTS) {
    R.registerNetworkParser({
      id: source,
      test: (url) => test.test(url),
      parse(_url, text) {
        const names = R.extractEventNamesFromText(text);
        if (names.length === 0) {
          try {
            const u = new URL(_url, location.href);
            const ev = u.searchParams.get("ev") || u.searchParams.get("event");
            if (ev) names.push(ev);
          } catch {
            /* ignore */
          }
        }
        return namesToResults(source, names.length ? names : ["unknown"]);
      },
    });
  }
})();
