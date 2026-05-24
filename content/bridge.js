(function () {
  if (!globalThis.__GMI__?.guardScript("bridge")) return;

  const EVENT_NAME = "__ga_moe_inspector__";
  const RELAY_NAME = "__ga_moe_inspector_relay__";
  const GTM_RULES_NAME = "__ga_moe_gtm_rules__";
  const GTM_RULES_RELAY = "__ga_moe_gtm_rules_relay__";
  const DEDUPE_MS = 450;

  const send = (msg) => globalThis.__GMI__.sendMessage(msg);
  const recentEvents = new Map();

  function dedupeKey(detail) {
    const payload = detail.payload || {};
    const arg0 = payload.args?.[0];
    const argHint =
      typeof arg0 === "string"
        ? arg0
        : arg0 && typeof arg0 === "object"
          ? arg0.event_name || arg0.eventName || arg0.name || ""
          : "";
    return `${detail.source}|${detail.kind}|${detail.url}|${argHint}`;
  }

  function shouldEmit(detail) {
    const key = dedupeKey(detail);
    const now = Date.now();
    const last = recentEvents.get(key);
    if (last != null && now - last < DEDUPE_MS) return false;
    recentEvents.set(key, now);

    if (recentEvents.size > 300) {
      for (const [k, ts] of recentEvents) {
        if (now - ts > DEDUPE_MS * 3) recentEvents.delete(k);
      }
    }
    return true;
  }

  function onTrackedEvent(event) {
    const detail = event.detail;
    if (!detail || !shouldEmit(detail)) return;

    const payload = {
      id: crypto.randomUUID(),
      source: detail.source,
      kind: detail.kind,
      payload: detail.payload,
      timestamp: detail.timestamp,
      url: detail.url,
      frameUrl: location.href,
    };

    document.dispatchEvent(new CustomEvent(RELAY_NAME, { detail: payload }));
    send({ type: "tracked-event", event: payload });
  }

  function onGtmRules(event) {
    if (!event.detail) return;
    document.dispatchEvent(new CustomEvent(GTM_RULES_RELAY, { detail: event.detail }));
  }

  document.addEventListener(EVENT_NAME, onTrackedEvent, true);
  document.addEventListener(GTM_RULES_NAME, onGtmRules, true);
})();
