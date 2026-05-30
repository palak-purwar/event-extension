(function (global) {
  const MOE_METHOD_KINDS = new Set([
    "track_event", "track", "trackEvent", "track_page_view", "trackPageView", "moe_events", "moeEvents",
  ]);

  function normalizeEventName(event) {
    const kind = event.kind || "";
    const p = event.payload || {};

    if (event.source?.startsWith("MoEngage") || MOE_METHOD_KINDS.has(kind)) {
      if (event.source === "MoEngage / user") {
        const value = Array.isArray(p.args) ? p.args.map(String).join(", ") : "";
        return value ? `${kind} → ${value}` : kind;
      }
      if (typeof p.eventName === "string" && p.eventName) return p.eventName;
      if (typeof p.via === "string" && p.via === "network" && kind) return kind;
      if (Array.isArray(p.args) && typeof p.args[0] === "string") return p.args[0];
      if (Array.isArray(p.args) && p.args[0] && typeof p.args[0] === "object") {
        return p.args[0].event_name || p.args[0].eventName || p.args[0].name || kind;
      }
    }

    if (typeof p.eventName === "string" && p.eventName) return p.eventName;
    if (Array.isArray(p.args) && typeof p.args[0] === "string" && p.via === "sdk") return p.args[0];
    if (Array.isArray(p.args) && typeof p.args[1] === "string" && p.via === "sdk") return p.args[1];

    if (typeof p.name === "string" && p.name) return p.name;
    if (typeof p.event === "string" && p.event) return p.event;
    if (typeof p.en === "string" && p.en) return p.en;
    if (Array.isArray(p.args) && p.args[0] && typeof p.args[0] === "string") return p.args[0];
    if (p["1"]) return String(p["1"]);
    if (p[1] && typeof p[1] === "string") return p[1];
    if (kind && kind !== "push") return kind;
    return kind || "unknown";
  }

  function eventMatchesSource(event, shortTag) {
    if (!shortTag) return true;
    const source = event.source || "";
    const tag = String(shortTag).trim().toUpperCase();
    if (tag === "MOE" || tag === "MOENGAGE") return source.startsWith("MoEngage");
    if (tag === "GA4" || tag === "GA") {
      return (
        source.startsWith("GA4") ||
        source.startsWith("GA /") ||
        source.startsWith("GTM")
      );
    }
    if (tag === "GTM") return source.startsWith("GTM");
    if (tag === "SEG") return source.startsWith("Segment");
    if (tag === "AMP") return source.startsWith("Amplitude");
    if (tag === "MP") return source.startsWith("Mixpanel");
    if (tag === "PH") return source.startsWith("PostHog");
    if (tag === "META") return source.startsWith("Meta Pixel");
    if (tag === "ADOBE") return source.startsWith("Adobe Launch");
    if (tag === "RS") return source.startsWith("RudderStack");
    if (tag === "SP") return source.startsWith("Snowplow");
    if (tag === "OTHER") return source === "Other / network";
    if (tag === "CUSTOM") return source.startsWith("Custom /");
    return source.toLowerCase().includes(tag.toLowerCase());
  }

  function flattenPayload(value, prefix = "", out = {}, depth = 0) {
    if (depth > 8) return out;
    if (value == null) return out;

    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        const key = prefix ? `${prefix}.${index}` : String(index);
        if (item != null && typeof item === "object") flattenPayload(item, key, out, depth + 1);
        else out[key] = item;
      });
      return out;
    }

    if (typeof value !== "object") {
      if (prefix) out[prefix] = value;
      return out;
    }

    for (const [key, val] of Object.entries(value)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (val != null && typeof val === "object" && !Array.isArray(val)) {
        flattenPayload(val, path, out, depth + 1);
      } else if (Array.isArray(val)) {
        flattenPayload(val, path, out, depth + 1);
      } else {
        out[path] = val;
      }
    }
    return out;
  }

  function getFlatParams(event) {
    const payload = event.payload || {};
    const flat = flattenPayload(payload);
    const name = normalizeEventName(event);
    if (name && name !== "unknown") flat._eventName = name;
    if (event.kind) flat._kind = event.kind;
    return flat;
  }

  function valuesEqual(expected, actual) {
    if (expected == null || expected === "") return actual != null && actual !== "";
    if (actual == null) return false;

    const exp = String(expected).trim();
    const act = String(actual).trim();

    if (exp === act) return true;

    const expNum = Number(exp);
    const actNum = Number(actual);
    if (!Number.isNaN(expNum) && !Number.isNaN(actNum) && expNum === actNum) return true;

    if (typeof actual === "boolean") {
      if (exp.toLowerCase() === "true") return actual === true;
      if (exp.toLowerCase() === "false") return actual === false;
    }

    return false;
  }

  function lookupParam(flat, key) {
    if (!key) return undefined;
    if (Object.prototype.hasOwnProperty.call(flat, key)) return flat[key];

    const lower = key.toLowerCase();
    for (const [k, v] of Object.entries(flat)) {
      if (k.toLowerCase() === lower) return v;
      if (k.endsWith(`.${key}`) || k.endsWith(`.${lower}`)) return v;
    }
    return undefined;
  }

  function matchExpectation(event, expectation) {
    const expectedName = String(expectation.event_name || "").trim();
    const actualName = normalizeEventName(event);

    if (!expectedName) {
      return { pass: false, reason: "Missing event_name in expectation" };
    }

    if (actualName.toLowerCase() !== expectedName.toLowerCase()) {
      return {
        pass: false,
        reason: `Event name mismatch: expected "${expectedName}", got "${actualName}"`,
        actualValue: actualName,
      };
    }

    if (expectation.source && !eventMatchesSource(event, expectation.source)) {
      return {
        pass: false,
        reason: `Source mismatch: expected ${expectation.source}, got ${event.source}`,
        actualValue: event.source,
      };
    }

    const paramKey = String(expectation.param_key || "").trim();
    if (!paramKey) {
      return { pass: true, reason: "Event captured" };
    }

    const flat = getFlatParams(event);
    const actual = lookupParam(flat, paramKey);
    const expectedVal = expectation.param_value;

    if (expectedVal == null || String(expectedVal).trim() === "") {
      if (actual == null || actual === "") {
        return { pass: false, reason: `Param "${paramKey}" not found`, actualValue: null };
      }
      return { pass: true, reason: `Param "${paramKey}" present`, actualValue: actual };
    }

    if (!valuesEqual(expectedVal, actual)) {
      return {
        pass: false,
        reason: `Param "${paramKey}": expected "${expectedVal}", got "${actual}"`,
        actualValue: actual,
      };
    }

    return { pass: true, reason: `Param "${paramKey}" matched`, actualValue: actual };
  }

  function normalizeExpectation(row, rowIndex) {
    return {
      rowIndex,
      test_id: String(row.test_id ?? "").trim(),
      step_name: String(row.step_name ?? "").trim(),
      event_name: String(row.event_name ?? "").trim(),
      source: String(row.source ?? "").trim(),
      param_key: String(row.param_key ?? "").trim(),
      param_value: row.param_value != null ? String(row.param_value).trim() : "",
      required: String(row.required ?? "yes").trim().toLowerCase() !== "no",
    };
  }

  global.__GMI_MATCH__ = {
    normalizeEventName,
    eventMatchesSource,
    flattenPayload,
    getFlatParams,
    matchExpectation,
    normalizeExpectation,
    valuesEqual,
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
