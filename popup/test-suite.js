(function () {
  const REQUIRED_COLUMNS = ["test_id", "event_name"];

  function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;

    for (let i = 0; i < text.length; i += 1) {
      const char = text[i];
      const next = text[i + 1];

      if (inQuotes) {
        if (char === '"' && next === '"') {
          field += '"';
          i += 1;
        } else if (char === '"') {
          inQuotes = false;
        } else {
          field += char;
        }
        continue;
      }

      if (char === '"') {
        inQuotes = true;
      } else if (char === ",") {
        row.push(field);
        field = "";
      } else if (char === "\n" || (char === "\r" && next === "\n")) {
        row.push(field);
        field = "";
        if (row.some((cell) => cell.trim() !== "")) rows.push(row);
        row = [];
        if (char === "\r") i += 1;
      } else if (char !== "\r") {
        field += char;
      }
    }

    if (field.length > 0 || row.length > 0) {
      row.push(field);
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
    }

    if (rows.length === 0) return { headers: [], records: [], error: "CSV is empty" };

    const headers = rows[0].map((h) => h.trim().toLowerCase());
    const records = [];

    for (let r = 1; r < rows.length; r += 1) {
      const cells = rows[r];
      const record = {};
      headers.forEach((header, index) => {
        record[header] = (cells[index] ?? "").trim();
      });
      records.push(record);
    }

    return { headers, records, error: null };
  }

  function validateCsv(records, headers) {
    const missing = REQUIRED_COLUMNS.filter((col) => !headers.includes(col));
    if (missing.length > 0) {
      return { ok: false, error: `Missing columns: ${missing.join(", ")}` };
    }

    const errors = [];
    records.forEach((row, index) => {
      if (!row.test_id) errors.push(`Row ${index + 2}: test_id is required`);
      if (!row.event_name) errors.push(`Row ${index + 2}: event_name is required`);
    });

    if (errors.length > 0) {
      return { ok: false, error: errors.slice(0, 5).join("\n") };
    }

    return { ok: true, error: null };
  }

  function parseExpectationsCsv(text) {
    const parsed = parseCsv(text);
    if (parsed.error) return { ok: false, error: parsed.error, expectations: [] };

    const validation = validateCsv(parsed.records, parsed.headers);
    if (!validation.ok) return { ok: false, error: validation.error, expectations: [] };

    return { ok: true, error: null, expectations: parsed.records };
  }

  function exportResultsCsv(session) {
    if (!session?.results) return "";

    const headers = [
      "test_id",
      "step_name",
      "event_name",
      "source",
      "param_key",
      "param_value",
      "status",
      "reason",
      "actual_value",
      "matched_event_id",
      "matched_at",
    ];

    const escape = (value) => {
      const str = value == null ? "" : String(value);
      if (/[",\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
      return str;
    };

    const lines = [headers.join(",")];
    for (const row of session.results) {
      lines.push(
        [
          row.test_id,
          row.step_name,
          row.event_name,
          row.source,
          row.param_key,
          row.param_value,
          row.status,
          row.reason,
          row.actualValue,
          row.matchedEventId,
          row.matchedAt,
        ]
          .map(escape)
          .join(",")
      );
    }
    return lines.join("\n");
  }

  function getCsvConversionPrompt() {
    return `Convert my events master sheet into a CSV for the GA & MOE Event Inspector Test Suite.

## Target header (exact order — do not rename columns):

test_id,step_name,event_name,source,param_key,param_value,required

## Critical source rules

The extension tags events by HOW they fire on the page:

- Use GTM (not GA4) when events are pushed via GTM/dataLayer — most production GA setups
  → Extension captures these as "GTM / dataLayer"
- Use GA4 only for direct gtag() calls (no dataLayer push)
  → Extension captures these as "GA4 / gtag"
- Use MoEngage for MoEngage SDK events
  → Extension captures these as "MoEngage"
- Leave source blank to match any source

When my sheet lists "GA" or "GA, MOE" under APP/WEB columns:
- Create GTM rows for the GA/dataLayer event (NOT GA4)
- Create separate MoEngage rows for the MOE event
- Use the same test_id for params that belong to one action + source
- Use a new test_id for the MOE duplicate when the event name is the same

Example — batch page visit fires both GTM and MOE:

test_id,step_name,event_name,source,param_key,param_value,required
1,Visit batch page,batch_page_visit,GTM,batch_id,,yes
1,Visit batch page,batch_page_visit,GTM,batch_name,,yes
2,Visit batch page (MOE),batch_page_visit,MoEngage,batch_id,,yes
2,Visit batch page (MOE),batch_page_visit,MoEngage,batch_name,,yes

## Other rules

1. One row = one assertion (event existence or one param check).
2. step_name from Triggering point / Description / Trigger columns.
3. event_name = exact event name from sheet (snake_case).
4. param_key from "Event params" column.
5. param_value from "Expected value"; leave blank to only verify param exists.
6. required = yes (default); no for optional params.
7. Rows with blank Event name inherit the event name from the block above.
8. RFC4180 CSV output only — no extra columns, no markdown fences.

## Output

Return ONLY the converted CSV (header + data rows). List unmappable rows separately at the end.

[PASTE OR ATTACH MY EVENTS MASTER SHEET BELOW]

Tip: paste this prompt into ChatGPT, Claude, or Cursor.`;
  }

  globalThis.__GMI_TEST_SUITE__ = {
    parseExpectationsCsv,
    exportResultsCsv,
    getCsvConversionPrompt,
  };
})();
