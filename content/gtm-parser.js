(() => {
  if (window.__GMI_GTM_PARSER__) return;
  window.__GMI_GTM_PARSER__ = true;

  const RULES_EVENT = "__ga_moe_gtm_rules__";

  function findGtmContainerIds() {
    const ids = new Set();

    for (const script of document.querySelectorAll('script[src*="googletagmanager.com/gtm.js"]')) {
      const m = script.src.match(/[?&]id=(GTM-[A-Z0-9]+)/i);
      if (m) ids.add(m[1]);
    }

    if (Array.isArray(window.dataLayer)) {
      for (const entry of window.dataLayer) {
        if (entry && typeof entry === "object" && typeof entry["gtm.start"] !== "undefined") {
          const key = Object.keys(entry).find((k) => k.startsWith("gtm.start"));
          if (key) {
            const parts = key.split(".");
            if (parts[2]?.startsWith("GTM-")) ids.add(parts[2]);
          }
        }
      }
    }

    if (window.google_tag_manager) {
      for (const key of Object.keys(window.google_tag_manager)) {
        if (key.startsWith("GTM-")) ids.add(key);
      }
    }

    return [...ids];
  }

  function extractBalancedJson(text, key) {
    const token = `"${key}":`;
    const idx = text.indexOf(token);
    if (idx === -1) return null;
    const start = text.indexOf("{", idx + token.length);
    if (start === -1) return null;

    let depth = 0;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (ch === "{") depth++;
      if (ch === "}") depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  function extractResource(text) {
    return (
      extractBalancedJson(text, "resource") ||
      extractBalancedJson(text, "container") ||
      null
    );
  }

  function isClickTrigger(trigger) {
    const fn = trigger?.function || trigger?.type || "";
    return fn === "__cl" || fn === "__lcl" || fn === 11 || fn === 12 || String(fn).includes("click");
  }

  function isGa4EventTag(tag) {
    const fn = tag?.function || "";
    return fn === "__gaawe" || fn === "__gaae" || fn === "__gaaw" || fn === "__ua";
  }

  function collectFilterValues(filters, out) {
    if (!filters) return;
    const list = Array.isArray(filters[0]) ? filters.flat() : filters;
    for (const f of list) {
      if (!f || typeof f !== "object") continue;
      const val = f.arg1 ?? f.vtp_value;
      if (typeof val === "string" && val.length > 0 && val.length < 120) {
        out.push(val);
      }
    }
  }

  function buildClickTriggerMap(resource) {
    const map = new Map();
    const triggers = resource?.triggers || resource?.predicates || [];

    for (const trigger of triggers) {
      if (!isClickTrigger(trigger)) continue;
      const id = String(trigger.triggerId ?? trigger.tag_id ?? trigger.id ?? "");
      if (!id) continue;

      const criteria = { clickId: null, clickClasses: null, clickText: null, clickUrl: null, selector: null };
      const values = [];
      collectFilterValues(trigger.filters || trigger.filter, values);

      for (const v of values) {
        if (v.startsWith("#") || v.match(/^[a-z][\w-]*$/i)) {
          if (!criteria.clickId && !v.includes(" ")) criteria.clickId = v.replace(/^#/, "");
        }
        if (v.includes(".") && !v.includes(" ")) criteria.selector = v;
        if (v.includes(" ") || v.length > 2) {
          if (!criteria.clickText && v.split(" ").length <= 6) criteria.clickText = v;
        }
        if (!criteria.clickClasses && /^[\w-]+$/.test(v) && v.includes("-")) criteria.clickClasses = v;
        if (v.startsWith("http") || v.startsWith("/")) criteria.clickUrl = v;
      }

      map.set(id, criteria);
    }
    return map;
  }

  function parseGtmJs(text, containerId) {
    const resource = extractResource(text);
    if (!resource) return parseGtmJsHeuristic(text, containerId);

    const clickTriggers = buildClickTriggerMap(resource);
    const rules = [];
    const tags = resource.tags || [];

    for (const tag of tags) {
      if (!isGa4EventTag(tag)) continue;
      const eventName =
        tag.vtp_eventName || tag.eventName || tag.parameter?.eventName || tag.vtp_name;
      if (!eventName || typeof eventName !== "string") continue;

      const triggerIds = tag.firingTriggerId || tag.vtp_triggers || tag.triggers || [];
      const ids = Array.isArray(triggerIds) ? triggerIds : [triggerIds];

      for (const tid of ids) {
        const criteria = clickTriggers.get(String(tid));
        if (!criteria) {
          rules.push({ containerId, eventName, type: "gtm-tag", loose: true });
          continue;
        }
        if (!criteria.clickId && !criteria.clickClasses && !criteria.clickText && !criteria.selector && !criteria.clickUrl) {
          continue;
        }
        rules.push({ containerId, eventName, type: "gtm-click", ...criteria });
      }
    }

    return dedupeRules(rules);
  }

  function parseGtmJsHeuristic(text, containerId) {
    const rules = [];
    const eventNames = [...text.matchAll(/"vtp_eventName"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
    const clickIds = [...text.matchAll(/"vtp_elementId"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);

    for (const eventName of [...new Set(eventNames)]) {
      rules.push({ containerId, eventName, type: "gtm-heuristic", loose: true });
    }
    for (const clickId of [...new Set(clickIds)]) {
      for (const eventName of eventNames.slice(0, 5)) {
        rules.push({ containerId, eventName, type: "gtm-heuristic", clickId });
      }
    }
    return dedupeRules(rules);
  }

  function dedupeRules(rules) {
    const seen = new Set();
    return rules.filter((r) => {
      const key = `${r.eventName}|${r.clickId}|${r.clickClasses}|${r.clickText}|${r.selector}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function matchElement(el, rules) {
    const text = (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ");
    const href = el.getAttribute("href") || "";
    const matches = [];

    for (const rule of rules) {
      if (rule.loose) continue;

      let hit = false;
      if (rule.clickId && el.id === rule.clickId) hit = true;
      if (rule.clickClasses && [...el.classList].some((c) => c.includes(rule.clickClasses) || rule.clickClasses.includes(c))) hit = true;
      if (rule.clickText && text && text.toLowerCase().includes(rule.clickText.toLowerCase())) hit = true;
      if (rule.clickUrl && href && href.includes(rule.clickUrl)) hit = true;
      if (rule.selector) {
        try {
          if (el.matches(rule.selector)) hit = true;
        } catch {
          /* invalid selector */
        }
      }

      if (hit) {
        matches.push({
          source: "GTM / predicted",
          kind: rule.eventName,
          type: "predicted",
          detail: { containerId: rule.containerId, rule: rule.type },
        });
      }
    }

    return matches;
  }

  async function loadRules() {
    const ids = findGtmContainerIds();
    const allRules = [];

    for (const id of ids) {
      try {
        const res = await fetch(`https://www.googletagmanager.com/gtm.js?id=${id}`, { credentials: "omit" });
        const text = await res.text();
        allRules.push(...parseGtmJs(text, id));
      } catch {
        /* ignore fetch errors */
      }
    }

    window.__GMI_GTM_RULES__ = allRules;
    document.dispatchEvent(new CustomEvent(RULES_EVENT, { detail: { rules: allRules } }));
    return allRules;
  }

  window.__GMI_matchGtmElement = (el) => matchElement(el, window.__GMI_GTM_RULES__ || []);

  loadRules();
  setTimeout(loadRules, 3000);
  setTimeout(loadRules, 8000);
})();
