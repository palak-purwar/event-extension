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
| Click **Probe** in pill | Crosshair cursor, hint text changes |
| Click **Sign Up (dynamic)** | Toast "Captured: dynamic_signup_click" |
| Hover **Sign Up** again | Tooltip shows probed event with ⚡ |

### Turn off
Click **Off** in pill → border, stripe, and pill all disappear.

## Troubleshooting

| Issue | Fix |
|-------|-----|
| No UI after toggle | Reload the test page |
| Tooltip not showing | Ensure inspector pill is visible (active) |
| Probe captures nothing | Reload page so inject.js hooks attach first |
