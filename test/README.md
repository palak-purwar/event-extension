# Extension test guide

## Quick start

```bash
python3 -m http.server 8765 --directory test
```

1. Reload extension at `chrome://extensions`
2. Open `http://localhost:8765/test-page.html`
3. Extension icon → **Turn on Inspector**

## What to verify

### Active indication
| Check | Expected |
|-------|----------|
| Page border | Blue inset border around entire page |
| Top stripe | Thin gradient bar at very top |
| Pill | `GA & MOE Inspector` pill centered at top with green pulsing dot |

### Hover-only tooltips
| Hover | Expected |
|-------|----------|
| **Add to Cart** | Ring + tooltip on button: GTM `add_to_cart` |
| **Buy Now** | Tooltip: GA4 `buy_now` |
| **Sign Up (dynamic)** | Tooltip: "No tags found — try Probe mode" |
| Move away | Ring + tooltip disappear — nothing left on page |

### Probe
| Action | Expected |
|--------|----------|
| Click **Probe** in pill | Crosshair cursor — **hover or click** a CTA to arm probe |
| Click **Sign Up (dynamic)** | Captured events shown live on the CTA |
| Navigate via probed link | Landing page shows panel: **From “…”**, route, events, **× dismiss** |
| Hover same CTA again | Tooltip shows probed event with ⚡ (persists after page reload / back navigation) |

### Turn off
Click **Off** in pill → border, stripe, and pill all disappear.

## Troubleshooting

| Issue | Fix |
|-------|-----|
| No UI after toggle | Reload the test page |
| Tooltip not showing | Ensure inspector pill is visible (active) |
| Probe captures nothing | Reload page so inject.js hooks attach first |

## CSV Test Suite

Upload a CSV of expected events/params in the extension popup (**Test Suite** tab), interact with the page manually, and see pass/fail results as events are captured.

### CSV columns

| Column | Required | Description |
|--------|----------|-------------|
| `test_id` | yes | Groups related assertions (e.g. `1`, `2`) |
| `step_name` | no | Label shown in UI ("Click Buy Now") |
| `event_name` | yes | Expected event name |
| `source` | no | `GTM`, `GA4`, `MoEngage`, `SEG`, `AMP`, `MP`, `PH`, `META`, `ADOBE`, `RS`, `SP`, `OTHER`, `CUSTOM`, or blank = any |
| `param_key` | no | Param to verify; blank = event existence only |
| `param_value` | no | Expected value; blank = key exists only |
| `required` | no | `yes` or `no` (default `yes`) |

Sample file: [`test-expectations.sample.csv`](test-expectations.sample.csv)

### Manual test on localhost

1. Run the server (see Quick start) and open `http://localhost:8765/test-page.html`
2. Reload the extension
3. Extension icon → **Test Suite** tab → upload `test-expectations.sample.csv`
4. Click **Start test**
5. On the page, perform these actions (enable **Probe** for dynamic buttons):

| test_id | Action on test page |
|---------|---------------------|
| 1 | Click **Buy Now** |
| 2 | Click **Login (track_event)** |
| 3 | Click **Sign up (trackEvent)** |
| 4 | Enable Probe → click **Sign Up (dynamic)** |
| 5 | Click **Subscribe** link |
| 6 | Hover **Add to Cart** (static tag — may need probe click if only hover fires) |

6. Reopen popup to see live results (popup closes when you click the page)
7. **Export report** or **View full report** for details

### Tips

- Events captured **before** Start test are ignored
- First matching capture passes each row
- Inspector overlay is optional; capture works without it
- Use dot notation for nested params (e.g. `ecommerce.item_id`)
- **GA via GTM:** use `GTM` as source (not `GA4`) when events fire through dataLayer — the extension treats `GA4` expectations as matching GTM too, but `GTM` is clearer
- **Convert your sheet:** popup → Test Suite → **Convert your events sheet → test CSV** → Copy conversion prompt

### While a test is running

- **Extension icon badge** shows live progress (e.g. `6/25`) on the toolbar
- **Green pill** on the page (bottom-left, same **GA & MOE** pill) shows `GA & MOE · 6/25` while a test runs — persists after page reload until you stop the test
- Reopen the popup anytime for the full checklist
