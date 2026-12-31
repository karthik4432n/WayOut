# WayOut

**Two safe changes. One trapped machine.**

Live demo: https://karthik4432n.github.io/WayOut/ · Repo: https://github.com/karthik4432n/WayOut

> Ever renovate a hallway one "totally harmless" tweak at a time, only to realize you just built a brick coffin for a 2.25-meter machine?

![WayOut catching the combined A + B corridor trap](docs/02-trapped-ab.png)

*KAIROS 2027 · Phase 1 — Offline browser prototype. Zero backend. Zero login. Zero fake numbers.*

---

## The Story (in 10 Seconds)

Rooms change slowly.

Team A trims one corridor arm a little. **Passes review.**
Team B trims the other arm a little. **Passes review.**
Nobody checks what happens when both edits show up on the same blueprint.

One day the machine has to leave, the corner says no, walls get broken, and budgets burn. **WayOut** catches the combined trap *before* drywall goes up and tells you the smallest width repair that sets the machine free.

---

## The Demo Numbers

**Test rig:** rigid `2.25 × 0.40 m` machine inside a flat L-corridor (`4.00 m` outer walls, open exit on Arm B).

| Revision | Arm A (entry) | Arm B (exit) | Verdict | Min path gap | Theoretical corner gap |
| --- | :---: | :---: | --- | :---: | :---: |
| **Original** | `1.30 m` | `1.30 m` | **Can exit** | `9.15 cm` | `+31.35 cm` at `45.0°` |
| **Edit A** | `1.00 m` | `1.30 m` | **Can exit** | `1.63 cm` | `+9.35 cm` at `49.2°` |
| **Edit B** | `1.30 m` | `1.00 m` | **Can exit** | `1.46 cm` | `+9.35 cm` at `40.8°` |
| **A + B** | `1.00 m` | `1.00 m` | **Trapped** | — | **`−11.08 cm` at `45.0°`** |

### Smallest Repair (widening Arm B from `1.00 m`; Arm A is symmetric)

| Added width | Arm B total | What WayOut says | Theoretical corner gap |
| :---: | :---: | --- | :---: |
| **`+15 cm`** | `1.15 m` | **Impossible** (math proof) | `−0.66 cm` |
| **`+16 cm`** | `1.16 m` | **Theoretical corner gap opens** (unresolved at search grid) | `+0.02 cm` |
| **`+19 cm`** | `1.19 m` | **First A\* solver-verified exit route** | `+2.05 cm` |

> At `+16 cm` through `+18 cm`, geometry leaves a paper-thin theoretical opening, so WayOut honestly reports unresolved instead of guessing. `+19 cm` (`1.19 m`) is the first width where the real pathfinder proves a collision-free route out.

*(UI rounds clearances to one decimal place, e.g. `9.1 cm` and `−11.1 cm`; the `+19 cm` route grazes `< 0.1 cm` at its tightest point, so real crews should add handling margin.)*

---

## Screenshots

All four screenshots are scrollbar-free captures from the current WayOut build.

| Original (`1.30 / 1.30 m`) — Can exit | A + B (`1.00 / 1.00 m`) — Trapped (`−11.08 cm`) |
| :---: | :---: |
| ![WayOut Original revision can exit](docs/01-original.png) | ![WayOut A plus B trapped at corner](docs/02-trapped-ab.png) |

| Repaired (`+19 cm` on Arm B) — Mid-turn replay | Mobile view (`374 × 844`, cropped from `390 × 844` viewport) |
| :---: | :---: |
| ![WayOut repaired plus 19 cm mid-turn](docs/03-repaired-turn.png) | ![WayOut mobile layout](docs/04-mobile.png) |

---

## How It Checks

**Real path search, not a pre-baked animation.**

1. **Position + rotation search (A\*):** Searches over `(x, y, θ)` poses from start bay to doorway using fine search steps, then a tighter second pass near the corner (`5.0 cm / 3.0°` pass, refining to `1.5 cm / 1.2°` on tight turns).
2. **Full-shape collision checks:** Every corner and every edge of the rotated rectangle is checked against every wall segment, along with swept chords between poses so nothing tunnels through a wall.
3. **Math proof for the trap:** When no route is found, WayOut evaluates the exact L-corner gap:
   $$f(\theta) = a\sin\theta + b\cos\theta - L\sin\theta\cos\theta - W$$
   With both arms at `1.00 m` and `θ = 45°`, that reduces to:
   $$\sqrt{2} - \frac{L}{2} - W = 1.4142 - 1.125 - 0.40 = -0.1108\text{ m } (-11.08\text{ cm})$$
   If the machine cannot turn inside either arm and the minimum gap is negative, it proves **Trapped**.
4. **Smallest-repair scan:** Widens Arm A or Arm B in `1 cm` steps to find where geometry opens and where A\* verifies the first real exit route.

---

## Run & Test Locally

### Open the app (offline)
- **Fastest:** Double-click [`index.html`](index.html) in any modern browser.
- **Or serve locally:**
  ```bash
  py -m http.server 8000
  ```
  Then open `http://localhost:8000`.

### Run the automated test suite
```bash
node tests/run-tests.js
```

Latest verified result:
- **`21 / 21`** unit & integration tests passing
- **`24`** varied room & machine scenarios checked
- **`13`** agree-pass · **`9`** agree-fail · **`2`** honest-unresolved
- **`0`** false-pass · **`0`** false-trapped

---

## Honest Limits (Phase 1 Scope)

- **2D top view only:** No ceiling beams, pipes, door headers, or 3D tilts.
- **Flat floor:** No ramps, curbs, thresholds, or slopes.
- **Rigid rectangle:** No disassembly, offset casters, forklifts, or rigging.
- **Single L-corridor:** No multi-room floor plans, columns, or CAD/IFC import yet.
- **Zero-margin geometry:** Verified routes are mathematical clearances; real crews still need handling margin.

---

## What Comes Next

From one L-corner to real buildings:
- **IFC files** — load real BIM building exports directly
- **3D geometry** — full-volume turns and tilts
- **Height bands** — catch low door headers, beams, and pipes
- **Real floor plans** — multi-room paths, columns, and obstacles

---

## Project Files

- [`index.html`](index.html) — Offline single-page app shell
- [`styles.css`](styles.css) — Dark charcoal theme, desktop & mobile responsive layout
- [`src/engine.js`](src/engine.js) — Collision checks, corner proof, two-stage A\* search, repair scan
- [`src/app.js`](src/app.js) — Blueprint canvas, live clearance readout, replay & slider controls
- [`tests/run-tests.js`](tests/run-tests.js) — 21-test suite & 24-scenario matrix
- [`docs/`](docs/) — Verified scrollbar-free screenshots
- [`WayOut-KAIROS-Phase1.pptx`](WayOut-KAIROS-Phase1.pptx) — 8-slide Phase 1 pitch deck

---

## Team — KAIROS 2027 · Phase 1

- **Nallakula Teja Sri Karthik**
- **Patnala Asritha Satya**
- **Vadagana Sai Sushanth**
- **Kondepudi Jyotshna**
- **Yelisetti Pragnya**

*WayOut catches it before you build it.*
