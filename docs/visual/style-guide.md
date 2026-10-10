# Genesis Engine: Visual Style Guide

The look of the Phase 2 client: a painterly 3D view of the software factory, one building per project, laid out as the approved Town v2 ([town-v2-plan.png](town-v2-plan.png)): streets with stop signs, HQ on the bottom-left corner with the parking beside it, and the factory lines in the middle. Where [reference 01](references/01-factory-cutaway.md) and this guide disagree, reference 01 outranks the guide. The behaviour it shows is defined in [model-routing-plan.md](../model-routing-plan.md); the things to draw are listed in [asset-list.md](asset-list.md). Colour names here (`--ge-*`) are the only colours the client may use; the asset list refers to them by name.

## 1. The look

**Painterly, hand-inked and storybook-industrial.** A small town of workshops in a pine forest, each one a **roofless cutaway** you look down into, so the work is visibly happening inside. It is drawn like an illustrated picture book: strong ink outlines, flat-to-soft shading in a few tones, chunky machinery and a little soot. It should feel like a children's book about a busy factory at dusk, not a sci-fi dashboard. The defining picture is the owner's [reference 01: factory cutaway](references/01-factory-cutaway.md); section 4a sets out the cutaway rules.

- **Soft brush-stroke shading.** Light and shadow are a few broad tonal steps (3 bands per surface, softened at the edges), with a brush-stroke direction texture rather than smooth gradients.
- **Visible paper and canvas grain.** A screen-space grain overlay (about 6% strength, fixed to the screen, not the world) sits over the whole scene. Surfaces carry a faint dry-brush texture. Grain must stay visible but never lower text legibility.
- **Warm, limited palette.** Cream, ochre, terracotta, teal-slate and brass, with muted industrial greys, browns and concrete for the buildings. Colour is saturated only where something matters (status, hi-vis vests and hard hats, the finished product), so the eye goes to gauges and Needs-you first.
- **Warm inside, cool outside.** Active rooms glow with warm work light; the world outside sits in cooler blue-green tones. Lighting tells the story: a lit room is busy, a dark room is quiet (section 3).
- **Soft ink outlines.** Dark warm-brown outlines (`--ge-ink`), slightly wobbly, thicker on silhouettes than on interior edges.
- **Chunky shapes.** Rounded corners, exaggerated proportions, thick chimneys, big windows. Nothing photoreal and nothing glossy. Reference 01 is a mood and layout reference, not a polygon budget: a factory must still read at a glance when zoomed out with ten on screen.

**Owner's reference images** are in [references/](references/README.md) and **outrank this guide** where they disagree. Reference 01 ([factory cutaway](references/01-factory-cutaway.md)) sets how a factory looks: a roofless isometric cutaway with visible rooms, warm-lit interiors and a nameplate with a status pill.

**Reference words** (mood only): _gouache, risograph, storybook, Richard Scarry town, enamel tin toys, Ghibli workshop, woodblock print, Mid-century picture book, brass and soot, linocut shadows._

**Avoid:** neon, glassmorphism, pure black or pure white, hard CG specular highlights, lens flare, photoreal textures, cyberpunk, closed box buildings that hide the work, tiny props everywhere, permanent night.

## 2. Palette

All colours are named tokens. Hex values are the source of truth; the client exposes them as CSS custom properties (`--ge-paper`) and as a TypeScript constant of the same names. Status colours are used only for status, never for decoration.

### 2.1 World and surface tokens

| Token               | Hex       | Use                                           |
| ------------------- | --------- | --------------------------------------------- |
| `--ge-paper`        | `#F3E7CF` | Ground base, HUD panel background, grain tint |
| `--ge-paper-shadow` | `#D9C7A3` | Ground shading, panel dividers                |
| `--ge-ink`          | `#3B2A20` | Outlines, HUD text, line work                 |
| `--ge-ink-soft`     | `#6B5444` | Secondary text, interior outlines             |
| `--ge-terracotta`   | `#C4643F` | Brick walls, HQ roof, hi-vis vests            |
| `--ge-ochre`        | `#DDA94B` | Warm interior light, hard hats, lamp pools    |
| `--ge-brass`        | `#B58A32` | Pipes, gauge rims, hardware, buttons          |
| `--ge-teal`         | `#3F7C80` | Roller doors, delivery truck, water, tools    |
| `--ge-slate`        | `#4E5D6C` | Machinery, concrete, nameplate board, road    |
| `--ge-moss`         | `#6F8F5A` | Grass, pine trees, clean-floor tint           |
| `--ge-sky-day`      | `#BFD9D6` | Daytime sky                                   |
| `--ge-sky-dusk`     | `#E8A87C` | Dusk sky                                      |
| `--ge-sky-night`    | `#25324A` | Night sky                                     |
| `--ge-oil`          | `#2B2622` | Oil spots on the floor (clutter)              |
| `--ge-scrap`        | `#EFE3C4` | Paper scraps (clutter)                        |

### 2.2 Tier tokens

Tier colours tint the cap trim along the top of the factory's back walls and the nameplate border, so tier can be read at a glance. They are deliberately metallic and never reuse a status colour.

| Token              | Hex       | Use                              |
| ------------------ | --------- | -------------------------------- |
| `--ge-tier-bronze` | `#A8683A` | Bronze trim and nameplate border |
| `--ge-tier-silver` | `#A9B1B8` | Silver trim and nameplate border |
| `--ge-tier-gold`   | `#D9A62E` | Gold trim and nameplate border   |

### 2.3 Status tokens

| Token                 | Hex                    | Meaning                                                                      | Where                                         |
| --------------------- | ---------------------- | ---------------------------------------------------------------------------- | --------------------------------------------- |
| `--ge-gauge-green`    | `#4F9A4B`              | Weekly use below 30%; healthy; factory working                               | HQ fuel gauge, resource bar, status pill      |
| `--ge-gauge-amber`    | `#E0A21B`              | Alert zone (30%, 40%, 45%); also the 5-hour window nearing its guard         | Gauge, bar fill, ringing phone                |
| `--ge-gauge-red`      | `#C23B2E`              | Limit reached; presses dark                                                  | Gauge, bar fill, dark-press indicator         |
| `--ge-needs-you`      | `#E0301E`              | Needs you; pulses between `--ge-needs-you` and `--ge-needs-you-glow` at 1 Hz | Status pill, nameplate halo, Needs-you prompt |
| `--ge-needs-you-glow` | `#FF8A73`              | Pulse peak colour for Needs you                                              | Nameplate halo                                |
| `--ge-dim`            | `#8C8576`              | Dim zone: idle after a clear, closed factory                                 | Dimmed room floor, "Closed" status pill       |
| `--ge-dim-overlay`    | `#3B2A20` at 45% alpha | Multiplied over a dim zone or closed factory                                 | Zones, windows                                |
| `--ge-paused`         | `#6C7FA3`              | Paused, awaiting CEO, or 5-hour pause                                        | "Paused · awaiting CEO" status pill           |
| `--ge-tidy`           | `#7FB5A6`              | Cleaning crew at work                                                        | "Tidying up" status pill                      |
| `--ge-focus`          | `#1F5FBF`              | Keyboard focus ring (HUD only)                                               | All focusable controls                        |

Rules for status colour:

- **Never colour alone.** Every status colour is paired with a text label or icon (for example "Paused · awaiting CEO", a phone icon, a lock icon). Red and green are also distinguishable by shape and label for colour-blind users.
- **Needs you is the only thing that pulses.** Everything else animates by moving, not flashing. The pulse is 1 Hz, with a reduced-motion alternative: a steady `--ge-needs-you` border with a "!" badge.
- **Amber vs. needs-you.** Amber means "heads up, still working"; Needs-you red means "the factory cannot continue without you". The two reds (`--ge-gauge-red` and `--ge-needs-you`) are never shown on the same element.

### 2.4 Contrast

HUD text on HUD backgrounds must meet WCAG AA (4.5:1 for body text, 3:1 for large text and UI borders). The pairs approved for use:

| Text            | On                 | Ratio                                                |
| --------------- | ------------------ | ---------------------------------------------------- |
| `--ge-ink`      | `--ge-paper`       | about 11.2:1                                         |
| `--ge-ink-soft` | `--ge-paper`       | about 5.8:1                                          |
| `--ge-paper`    | `--ge-slate`       | about 5.5:1                                          |
| `--ge-paper`    | `--ge-needs-you`   | about 3.7:1 (large or bold text, 18 px and up, only) |
| `--ge-ink`      | `--ge-gauge-amber` | about 6.1:1                                          |

Any new pair is checked with a contrast tool before it is added here.

## 3. Lighting and time of day

- **One key light** (a warm directional light from the upper left, about 35 degrees above the horizon), one cool hemisphere fill, and no real-time shadow maps beyond one soft blob shadow per building and figure. Shading is toon-banded (3 steps) with a brush-stroke texture modulating the band edges.
- **Warm interiors, cool exterior.** Outside the factory walls the hemisphere fill and the colour grade lean cool (blue-green, toward `--ge-teal` and `--ge-slate`). Inside, each **active room** adds a warm work-light term (`--ge-ochre`) to its floor and inner wall faces, plus a soft radial light pool under its work lights. A **quiet room** (dim zone, closed factory, a room nobody is using) gets no warm term and takes `--ge-dim-overlay`, so it reads darker and cooler. This is the main way state is read from a distance, so it applies at every time of day: strongest at dusk and night, subtler (lower strength, never off) by day.
- **No point lights.** Room glow, lit windows, street-lamp pools and welding sparks are emissive materials and additive decals, not dynamic lights (budget in section 8).
- **Time of day follows the owner's local clock**, in four keyframes blended smoothly:

| Time                   | Sky                                                       | Key light                      | Notes                                                                             |
| ---------------------- | --------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------- |
| Dawn (05:30 to 08:00)  | `--ge-sky-dusk` to `--ge-sky-day`                         | Low, warm                      | Long soft shadows                                                                 |
| Day (08:00 to 17:30)   | `--ge-sky-day`                                            | High, neutral-warm             | Room glow at low strength; street lamps off                                       |
| Dusk (17:30 to 20:00)  | `--ge-sky-dusk` at the horizon, `--ge-sky-night` overhead | Low, orange; cool fill         | **Reference keyframe** (reference 01); window glow and street lamps switch on     |
| Night (20:00 to 05:30) | `--ge-sky-night`                                          | Cool moon light, low intensity | Lit rooms and windows in active factories only; closed or dim factories stay dark |

- **Windows are state lights.** An active zone has warm window glow (`--ge-ochre`); a dim or closed one does not. At night this makes the factory state readable from far away.
- **Time of day must never hide status.** Status colours, nameplates and the HUD are unaffected by the day/night tint. A debug override (`?time=day`, `?time=dusk`, `?time=night`) pins the time for tests and screenshots.
- **Default time of day** (open question 4 of reference 01): the live view **follows the owner's local clock**, as before; the owner's reference is the dusk keyframe of that cycle, not a permanent setting. Screenshots for visual PRs are taken at **`?time=dusk`** (the reference look), plus `?time=day` when the change affects daytime readability.

## 4. Camera framing

- **Default view:** high isometric three-quarter perspective looking down into the cutaway buildings, camera yaw 45 degrees, pitch 40 degrees, field of view 35 degrees (narrow, to keep the orthographic feel). The camera orbits a point on the ground. Reference 01 is drawn at about 40 to 50 degrees, which this matches.
- **Controls:** drag to pan, wheel or pinch to zoom, optional Q/E to rotate in 90 degree steps. Arrow keys pan, `+`/`-` zoom, `Home` re-frames the whole town.
- **Zoom limits:** from a minimum where one factory fills about 60% of the viewport height, to a maximum where the whole town (HQ, the parking and the factory lines) fits at 1280x720. Pitch is locked between 30 and 55 degrees; yaw is free in 90 degree steps only, so the diorama never looks wrong from behind.
- **Framing on load:** the whole town is framed, HQ in the bottom-left corner and the factories in the middle. Selecting a factory (click, or Tab and Enter) eases the camera to it in 400 ms; `Esc` returns to the previous framing.
- **Reduced motion:** camera moves cut instead of easing.

## 4a. The factory cutaway

Every factory follows [reference 01](references/01-factory-cutaway.md). The rooms, what they show and what drives them are listed in the [asset list](asset-list.md#3-the-cutaway-factory-and-its-rooms).

- **Roofless, always.** No roof at any zoom. The two outer walls nearest the camera are cut at about waist height (1 m at figure scale, where a figure is 1.8 m); the two far walls stand a full storey (about 3 m) and carry windows, pipes, ducts and the tier-coloured cap trim. Every wall shows its thickness: a clear cut edge with a darker top face (`--ge-ink-soft`). When the camera yaw turns in 90 degree steps, the cut follows the camera, so the near walls are always the low ones.
- **One footprint, five fixed rooms**, separated by interior walls with doorways, each with its own floor colour. In the default yaw: the **assembly line** (the work zone) is the big main hall across the middle; the **print room** sits at the back left, with the **manager's glass office** raised one storey above it on the back corner; the **QA crash-test bay** is front left; the **yard and dock** is front right, opening through a metal roller door onto the road where the delivery truck parks. The **chimney** rises from the back right corner.
- **Materials:** brick (`--ge-terracotta`, muted) and concrete (`--ge-slate`, `--ge-paper-shadow`) outer walls, metal roller doors (`--ge-teal`), pipes and ducts (`--ge-brass`), a chain-link fence round the yard.
- **Surroundings:** each factory stands on a small grass plot (`--ge-moss`) with a few dark pine trees, beside the town's streets (stop signs at the junctions) and its own driveway. Lamp posts along the streets throw warm pools of light (`--ge-ochre`) after dusk.
- **Answers to reference 01's open questions** (decided 2026-10-04; the owner can overrule any of them):
  1. **Roof toggle: no roof at any zoom.** The suggested "roof fades in when zoomed out" was considered and rejected: from far away the warm-versus-dark glow of the rooms is the clearest state signal in the town, and a roof would hide it. At Far zoom the interior is simplified instead (section 7). Tier stays readable from the cap trim and the nameplate border.
  2. **Room count: a fixed set of five rooms in a fixed layout** for every factory. The eye learns where to look once and every factory reads the same. A room whose role is not in use goes dim and cool (`--ge-dim-overlay`) rather than disappearing, which also shows at a glance what a factory is not doing.
  3. **Cars as issues: a generic product, not a car.** Each issue in progress is a chunky "product" on the line (a rounded chassis block on four small wheels) that gains parts station by station: bare frame (planned), panels on (coding), painted (tests passing), stamped and tagged (in review). It keeps the reference's "vehicle on a line" read and still drives into the crash-test bay and onto the truck, without making every project look like a car plant. Project-specific product skins are a later, optional asset swap.
  4. **Night by default? No: follow the local clock**, with dusk as the reference keyframe and the screenshot setting for visual PRs (section 3).

## 5. Typography

Fonts are bundled with the client (no remote font requests). Both are open-licence faces.

| Role                                        | Face                                         | Size and weight            | Notes                                                                         |
| ------------------------------------------- | -------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------- |
| Nameplate (factory name)                    | Rounded slab serif, for example _Zilla Slab_ | 16 px at default zoom, 600 | `--ge-paper` on a `--ge-slate` board; scales with distance within 12 to 20 px |
| Status pill                                 | Humanist sans, for example _Nunito Sans_     | 12 px, 700                 | One short state (see the nameplate layout below)                              |
| Name tags (for example "Manager: Sarah")    | _Nunito Sans_                                | 12 px, 700                 | Near zoom only; `--ge-paper` on `--ge-slate`                                  |
| HUD text                                    | _Nunito Sans_                                | 14 px body, 12 px minimum  | Never below 12 px                                                             |
| HUD numbers (gauge percentages, countdowns) | _Nunito Sans_ with tabular figures           | 16 px, 700                 | Tabular so the bar does not jitter as values change                           |
| Event feed                                  | _Nunito Sans_                                | 13 px, 400                 | Timestamp in `--ge-ink-soft`                                                  |
| Manager's console                           | System monospace                             | 13 px                      | For commands and log text only                                                |

Rules: sentence case, no all-caps beyond three letters, no text in the 3D scene other than nameplates, status pills and name tags (everything else is a DOM overlay), and every label sits on an opaque board or pill for contrast. Reference 01's all-caps sign is taken for its layout only.

**Nameplate and status pill layout** (from reference 01). The nameplate floats above the back wall of the factory, camera-facing:

- **Board:** a `--ge-slate` board with a 2 px tier-coloured border (`--ge-tier-*`), text `--ge-paper` (about 5.5:1). It reads `Factory 07 · invoice-api`: the factory number (two digits, from its layout slot) and the project name.
- **Status pill:** a separate rounded pill centred just under the board, never merged into it. The pill is `--ge-paper` with a 2 px border in the status colour, a filled status-colour cap on its left holding the state icon, and the label in `--ge-ink` (about 11.2:1). The label never sits directly on a status colour, because none of them reaches 4.5:1 with paper or ink at 12 px.

| Pill label              | Status colour      | Icon         | Shown when                                                   |
| ----------------------- | ------------------ | ------------ | ------------------------------------------------------------ |
| `Writing code`          | `--ge-gauge-green` | spanner      | A worker is changing code on the active issue                |
| `Reviewing`             | `--ge-gauge-green` | magnifier    | A reviewer is reading the PR                                 |
| `Testing`               | `--ge-gauge-green` | traffic cone | A critic QA round is running (crash-test bay)                |
| `Tidying up`            | `--ge-tidy`        | broom        | The cleaning crew is compacting or clearing                  |
| `Paused · awaiting CEO` | `--ge-paused`      | phone        | Paused at the limit or waiting for the owner                 |
| `Needs you`             | `--ge-needs-you`   | `!`          | The factory cannot continue; the pill and halo pulse at 1 Hz |
| `Closed`                | `--ge-dim`         | lock         | The factory is closed                                        |

If several apply, the pill shows the first match from the bottom of the table up (Closed, then Needs you, then Paused, and so on). At Far zoom the pill shrinks to its icon cap alone (section 7). The pill is the only animated part of the nameplate, and only for Needs you.

## 6. Line weight

| Element                            | Weight (at default zoom, 1280x720)                           |
| ---------------------------------- | ------------------------------------------------------------ |
| Building and HQ silhouette outline | 3 px, `--ge-ink`                                             |
| Figures (people) silhouette        | 2 px, `--ge-ink`                                             |
| Interior edges, props              | 1.5 px, `--ge-ink-soft`                                      |
| Clutter                            | 1 px, no outline below the medium zoom                       |
| HUD panel border                   | 2 px, `--ge-ink`, with a 1 px inner `--ge-paper-shadow` line |
| Focus ring                         | 3 px, `--ge-focus`, 2 px offset                              |

Outlines are drawn as a screen-space post-process or an inverted-hull shell, scaled by distance so they stay within 1.5 to 4 px as the camera zooms; they never go thinner than 1 px.

## 7. Level of detail per zoom level

| Zoom                      | What fills the view          | What is drawn                                                                                                                                                                                                                                                                                           |
| ------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Far** (whole town)      | Everything                   | Cutaway walls and cap trim (tier), room floors as flat colour with warm glow or dim only, chimney, nameplate with name and pill icon cap only, HQ fuel gauge, Needs-you halo. No figures except rescues in transit (drawn as simple coloured pawns). No clutter, no props inside rooms, no whiteboards. |
| **Mid** (a few factories) | A handful of factories       | Full cutaway with room furniture (line, stations, crash-test barriers, print machine, office desk), products on the line, dock crates, delivery truck, nameplate with name and full status pill, clutter blobs, figures as low-detail models, walking animations.                                       |
| **Near** (one factory)    | One factory and surroundings | Full figures with props (hard hats, brooms, clipboard, phone), name tags, robot arms and welding sparks, forklift, whiteboards with text-like squiggles, oil spots and paper scraps individually, steam and smoke, light pools, press animations.                                                       |

Switching between levels cross-fades over 200 ms; there is no popping. Text readable by a screen reader is in the DOM at every zoom level, whatever is drawn.

## 8. Performance budget

Target: **60 fps on a mid-range laptop** (integrated graphics or an entry discrete GPU of roughly 2020, 16 GB RAM, 1920x1080 display) **with HQ and 10 factories on screen**, in the Mid zoom with all of them animating. The floor is 30 fps on the same machine with the HUD and event feed open.

| Budget                                                                                                     | Limit                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Draw calls, whole scene                                                                                    | at most **150** (instance repeated props such as clutter, pawns, crates, cones and fence posts; merge each factory's static cutaway shell and room furniture into one mesh per material) |
| Triangles, whole scene                                                                                     | at most **250,000** visible                                                                                                                                                              |
| Triangles per factory building (cutaway shell, all five rooms and their fixed furniture, dock and presses) | at most **12,000** at Mid, **2,000** at Far                                                                                                                                              |
| Triangles, HQ (with fuel gauge, baler, CEO)                                                                | at most **15,000**                                                                                                                                                                       |
| Triangles per figure                                                                                       | at most **800** (LOD to 200 at Far)                                                                                                                                                      |
| Triangles per prop (broom, cart, clipboard)                                                                | at most **300**                                                                                                                                                                          |
| Textures per building or figure                                                                            | one 512x512 material atlas (shared palette), at most 1 optional 512x512 detail map                                                                                                       |
| Texture memory, whole scene                                                                                | at most **64 MB** GPU memory; textures are compressed (KTX2)                                                                                                                             |
| Shared textures                                                                                            | one tiling brush-stroke map and one paper-grain map for the whole scene                                                                                                                  |
| Lights                                                                                                     | 1 directional + 1 hemisphere; no dynamic point lights (window glow is emissive)                                                                                                          |
| Shadows                                                                                                    | blob shadows only; no shadow maps                                                                                                                                                        |
| Post-processing                                                                                            | at most 2 full-screen passes (outline and grain/colour grade)                                                                                                                            |
| Animation                                                                                                  | GPU-skinned bones at most 20 per figure; animate only what is on screen; off-screen factories update state only                                                                          |
| JavaScript frame cost                                                                                      | at most 4 ms per frame outside rendering (store updates and HUD diffing included)                                                                                                        |
| Initial download                                                                                           | at most 8 MB of assets before the first playable frame                                                                                                                                   |

The renderer exposes draw calls, triangles and frame time in a debug overlay (`?debug=perf`) so QA can check these numbers. Exceeding a budget needs a note in the PR that explains why.

## 9. HUD overlay style

The HUD is a DOM overlay in the same visual language: cream paper panels (`--ge-paper`), `--ge-ink` borders, small brass corner rivets, soft shadow beneath. Buttons are brass (`--ge-brass`) with `--ge-ink` text; hover lifts them 1 px; the pressed state darkens them. Panels never cover HQ's gauge at 1280x720.

Accessibility is part of the style, not an add-on:

- Everything is keyboard reachable in a logical order, with a visible 3 px `--ge-focus` ring.
- All controls have text labels or `aria-label`s, and state changes (limit reached, Needs you) are announced in a polite live region.
- Layout works at 1280x720 and up; text scales with browser zoom to 200%.
- `prefers-reduced-motion` turns off the pulse, camera easing and idle animation loops.

## 10. Placeholder art rule

Until final art exists, every asset is a **procedural or low-poly placeholder** built from the palette above (see the placeholder column in the asset list). Placeholders must already follow this guide's colours, outlines and budgets, so replacing them with painted models later changes nothing in the code. No binary client assets are committed with this guide (the owner's reference images in `references/` are direction, not assets).

## Viewing the painterly pipeline

- Test scene: `/?scene=test` (primitive shapes in the palette).
- `?fx=off` disables every post effect; `?outlines=off`, `?grain=off`, `?grade=off` toggle one.
- `?quality=high|low` pins the quality. Low drops outlines and grain. Unpinned, quality drops to low once the 500 ms-averaged `window.__genesis.fps` stays under 45 for 3 s, and it does not switch back up on its own. `window.__genesis.setQuality()` changes it by hand.
- Screenshots: `docs/visual/screenshots/71-painterly-high.png` and `71-painterly-low.png`, produced by `client/e2e/painterly.spec.ts` at 1920x1080 on the real GPU (it launches Chromium with hardware WebGL; headless otherwise falls back to SwiftShader). The spec fails on any console error or warning, unfiltered.
- The same spec asserts 60 fps at 1080p on the test scene (median of six 500 ms readings at least 58, none under 50), and skips that one assertion with a note when only software GL is available. Measured on an RTX 5070 (D3D11): 60 fps at high and low, vsync-capped; uncapped (`--disable-gpu-vsync --disable-frame-rate-limit`) about 1,800 to 2,500 fps, roughly 0.5 ms a frame, which leaves a wide margin for a mid-range GPU.
- The auto-switch is covered end to end: unpinned, with 40 ms of main-thread work burned per frame (about 20 fps), quality drops to low about 3 s after the first reading; on the GPU, unpinned quality stays high.

## Town v2 layout

The town is locked to [town-v2-plan.png](town-v2-plan.png); nothing moves. Positions are px in that picture (1360x980, origin top-left).

- **Streets:** three vertical (x300, x680, x1060, 28 wide, y60 to y880) and two horizontal (y280 and y600), with 14 stop signs at the junctions.
- **HQ** is on the bottom-left corner (76,680, 196x172) with the **parking** beside it (356,672, 296x184).
- **Factory lines** fill the middle: lines 1 to 4 on the upper row, lines 5 to 8 on the lower row.
- The art room, archive, QA lab and recycling yard stand in the west column; the warehouse, apron and runway on the east side.
