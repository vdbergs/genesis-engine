# Genesis Engine: Visual Style Guide

The look of the Phase 2 client: a painterly 3D view of the software factory, one building per project, HQ in the middle. The behaviour it shows is defined in [model-routing-plan.md](../model-routing-plan.md); the things to draw are listed in [asset-list.md](asset-list.md). Colour names here (`--ge-*`) are the only colours the client may use; the asset list refers to them by name.

## 1. The look

**Painterly and storybook-industrial.** A small toy-town of workshops seen as if painted in gouache on heavy paper: chunky, friendly machinery, soft edges, a little soot. It should feel like a children's book about a clockwork factory, not a sci-fi dashboard.

- **Soft brush-stroke shading.** Light and shadow are a few broad tonal steps (3 bands per surface, softened at the edges), with a brush-stroke direction texture rather than smooth gradients.
- **Visible paper and canvas grain.** A screen-space grain overlay (about 6% strength, fixed to the screen, not the world) sits over the whole scene. Surfaces carry a faint dry-brush texture. Grain must stay visible but never lower text legibility.
- **Warm, limited palette.** Cream, ochre, terracotta, teal-slate and brass. Colour is saturated only for status, so the eye goes to gauges and Needs-you first.
- **Soft ink outlines.** Dark warm-brown outlines (`--ge-ink`), slightly wobbly, thicker on silhouettes than on interior edges.
- **Chunky shapes.** Rounded corners, exaggerated proportions, thick chimneys, big windows. Nothing photoreal and nothing glossy.

**Owner's reference images** are in [references/](references/README.md) and **outrank this guide** where they disagree. Reference 01 ([factory cutaway](references/01-factory-cutaway.md)) sets how a factory looks: a roofless isometric cutaway with visible rooms, warm-lit interiors and a nameplate with a status pill.

**Reference words** (mood only): _gouache, risograph, storybook, Richard Scarry town, enamel tin toys, Ghibli workshop, woodblock print, Mid-century picture book, brass and soot, linocut shadows._

**Avoid:** neon, glassmorphism, pure black or pure white, hard CG specular highlights, lens flare, photoreal textures, cyberpunk.

## 2. Palette

All colours are named tokens. Hex values are the source of truth; the client exposes them as CSS custom properties (`--ge-paper`) and as a TypeScript constant of the same names. Status colours are used only for status, never for decoration.

### 2.1 World and surface tokens

| Token               | Hex       | Use                                           |
| ------------------- | --------- | --------------------------------------------- |
| `--ge-paper`        | `#F3E7CF` | Ground base, HUD panel background, grain tint |
| `--ge-paper-shadow` | `#D9C7A3` | Ground shading, panel dividers                |
| `--ge-ink`          | `#3B2A20` | Outlines, HUD text, line work                 |
| `--ge-ink-soft`     | `#6B5444` | Secondary text, interior outlines             |
| `--ge-terracotta`   | `#C4643F` | Roofs, brick, HQ accents                      |
| `--ge-ochre`        | `#DDA94B` | Walls, warm light, signage                    |
| `--ge-brass`        | `#B58A32` | Pipes, gauge rims, hardware, buttons          |
| `--ge-teal`         | `#3F7C80` | Factory roofs (Silver), water, tools          |
| `--ge-slate`        | `#4E5D6C` | Machinery, shadows, night ground              |
| `--ge-moss`         | `#6F8F5A` | Grass, trees, clean-floor tint                |
| `--ge-sky-day`      | `#BFD9D6` | Daytime sky                                   |
| `--ge-sky-dusk`     | `#E8A87C` | Dusk sky                                      |
| `--ge-sky-night`    | `#25324A` | Night sky                                     |
| `--ge-oil`          | `#2B2622` | Oil spots on the floor (clutter)              |
| `--ge-scrap`        | `#EFE3C4` | Paper scraps (clutter)                        |

### 2.2 Tier tokens

Tier colours tint the factory roof trim and the nameplate border, so tier can be read at a glance. They are deliberately metallic and never reuse a status colour.

| Token              | Hex       | Use                              |
| ------------------ | --------- | -------------------------------- |
| `--ge-tier-bronze` | `#A8683A` | Bronze trim and nameplate border |
| `--ge-tier-silver` | `#A9B1B8` | Silver trim and nameplate border |
| `--ge-tier-gold`   | `#D9A62E` | Gold trim and nameplate border   |

### 2.3 Status tokens

| Token                 | Hex                    | Meaning                                                                      | Where                                       |
| --------------------- | ---------------------- | ---------------------------------------------------------------------------- | ------------------------------------------- |
| `--ge-gauge-green`    | `#4F9A4B`              | Weekly use below 30%; healthy                                                | HQ fuel gauge, resource bar fill            |
| `--ge-gauge-amber`    | `#E0A21B`              | Alert zone (30%, 40%, 45%); also the 5-hour window nearing its guard         | Gauge, bar fill, ringing phone              |
| `--ge-gauge-red`      | `#C23B2E`              | Limit reached; presses dark                                                  | Gauge, bar fill, dark-press indicator       |
| `--ge-needs-you`      | `#E0301E`              | Needs you; pulses between `--ge-needs-you` and `--ge-needs-you-glow` at 1 Hz | Nameplate border and halo, Needs-you prompt |
| `--ge-needs-you-glow` | `#FF8A73`              | Pulse peak colour for Needs you                                              | Nameplate halo                              |
| `--ge-dim`            | `#8C8576`              | Dim zone: idle after a clear, closed factory                                 | Dimmed zone floor, closed nameplate text    |
| `--ge-dim-overlay`    | `#3B2A20` at 45% alpha | Multiplied over a dim zone or closed factory                                 | Zones, windows                              |
| `--ge-paused`         | `#6C7FA3`              | Paused, awaiting CEO, or 5-hour pause                                        | "Paused · awaiting CEO" nameplate state     |
| `--ge-tidy`           | `#7FB5A6`              | Cleaning crew at work                                                        | "Tidying up" tag                            |
| `--ge-focus`          | `#1F5FBF`              | Keyboard focus ring (HUD only)                                               | All focusable controls                      |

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
- **Time of day follows the owner's local clock**, in four keyframes blended smoothly:

| Time                   | Sky                               | Key light                      | Notes                                                                   |
| ---------------------- | --------------------------------- | ------------------------------ | ----------------------------------------------------------------------- |
| Dawn (05:30 to 08:00)  | `--ge-sky-dusk` to `--ge-sky-day` | Low, warm                      | Long soft shadows                                                       |
| Day (08:00 to 17:30)   | `--ge-sky-day`                    | High, neutral-warm             | Default look; screenshots for PRs use this                              |
| Dusk (17:30 to 20:00)  | `--ge-sky-dusk`                   | Low, orange                    | Window glow switches on                                                 |
| Night (20:00 to 05:30) | `--ge-sky-night`                  | Cool moon light, low intensity | Lit windows in active factories only; closed or dim factories stay dark |

- **Windows are state lights.** An active zone has warm window glow (`--ge-ochre`); a dim or closed one does not. At night this makes the factory state readable from far away.
- **Time of day must never hide status.** Status colours, nameplates and the HUD are unaffected by the day/night tint. A debug override (`?time=day`) pins the time for tests and screenshots.

## 4. Camera framing

- **Default view:** isometric-ish three-quarter perspective, camera yaw 45 degrees, pitch 40 degrees, field of view 35 degrees (narrow, to keep the orthographic feel). The camera orbits a point on the ground.
- **Controls:** drag to pan, wheel or pinch to zoom, optional Q/E to rotate in 90 degree steps. Arrow keys pan, `+`/`-` zoom, `Home` re-centres on HQ.
- **Zoom limits:** from a minimum where one factory fills about 60% of the viewport height, to a maximum where the whole town (HQ and up to 10 factories) fits at 1280x720. Pitch is locked between 30 and 55 degrees; yaw is free in 90 degree steps only, so the diorama never looks wrong from behind.
- **Framing on load:** HQ centred, all factories visible. Selecting a factory (click, or Tab and Enter) eases the camera to it in 400 ms; `Esc` returns to the previous framing.
- **Reduced motion:** camera moves cut instead of easing.

## 5. Typography

Fonts are bundled with the client (no remote font requests). Both are open-licence faces.

| Role                                        | Face                                         | Size and weight            | Notes                                                                                    |
| ------------------------------------------- | -------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------- |
| Nameplate (factory name)                    | Rounded slab serif, for example _Zilla Slab_ | 16 px at default zoom, 600 | Painted on a wooden or brass plaque; scales with distance within 12 to 20 px             |
| Nameplate state line                        | Humanist sans, for example _Nunito Sans_     | 12 px, 700                 | One short state: `Working`, `Paused · awaiting CEO`, `Tidying up`, `Closed`, `Needs you` |
| HUD text                                    | _Nunito Sans_                                | 14 px body, 12 px minimum  | Never below 12 px                                                                        |
| HUD numbers (gauge percentages, countdowns) | _Nunito Sans_ with tabular figures           | 16 px, 700                 | Tabular so the bar does not jitter as values change                                      |
| Event feed                                  | _Nunito Sans_                                | 13 px, 400                 | Timestamp in `--ge-ink-soft`                                                             |
| Manager's console                           | System monospace                             | 13 px                      | For commands and log text only                                                           |

Rules: sentence case, no all-caps beyond three letters, no text in the 3D scene other than nameplates (everything else is a DOM overlay), and nameplate text always has a `--ge-paper` plaque behind it for contrast.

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

| Zoom                      | What fills the view          | What is drawn                                                                                                                                                                                                    |
| ------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Far** (whole town)      | Everything                   | Building massing, roof colour (tier), nameplate with name and state icon only, HQ fuel gauge, Needs-you halo. No figures except rescues in transit (drawn as simple coloured pawns). No clutter. No whiteboards. |
| **Mid** (a few factories) | A handful of factories       | Full building models, nameplate with name and state line, docks, presses, zone floors with clutter blobs, figures as low-detail models, walking animations.                                                      |
| **Near** (one factory)    | One factory and surroundings | Full figures with props (brooms, clipboard, phone), whiteboards with text-like squiggles, oil spots and paper scraps individually, steam and smoke, window glow, press animations.                               |

Switching between levels cross-fades over 200 ms; there is no popping. Text readable by a screen reader is in the DOM at every zoom level, whatever is drawn.

## 8. Performance budget

Target: **60 fps on a mid-range laptop** (integrated graphics or an entry discrete GPU of roughly 2020, 16 GB RAM, 1920x1080 display) **with HQ and 10 factories on screen**, in the Mid zoom with all of them animating. The floor is 30 fps on the same machine with the HUD and event feed open.

| Budget                                                  | Limit                                                                                                           |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Draw calls, whole scene                                 | at most **150** (instance repeated props such as clutter, pawns and fence posts)                                |
| Triangles, whole scene                                  | at most **250,000** visible                                                                                     |
| Triangles per factory building (with docks and presses) | at most **8,000**                                                                                               |
| Triangles, HQ (with fuel gauge, baler, CEO)             | at most **15,000**                                                                                              |
| Triangles per figure                                    | at most **800** (LOD to 200 at Far)                                                                             |
| Triangles per prop (broom, cart, clipboard)             | at most **300**                                                                                                 |
| Textures per building or figure                         | one 512x512 material atlas (shared palette), at most 1 optional 512x512 detail map                              |
| Texture memory, whole scene                             | at most **64 MB** GPU memory; textures are compressed (KTX2)                                                    |
| Shared textures                                         | one tiling brush-stroke map and one paper-grain map for the whole scene                                         |
| Lights                                                  | 1 directional + 1 hemisphere; no dynamic point lights (window glow is emissive)                                 |
| Shadows                                                 | blob shadows only; no shadow maps                                                                               |
| Post-processing                                         | at most 2 full-screen passes (outline and grain/colour grade)                                                   |
| Animation                                               | GPU-skinned bones at most 20 per figure; animate only what is on screen; off-screen factories update state only |
| JavaScript frame cost                                   | at most 4 ms per frame outside rendering (store updates and HUD diffing included)                               |
| Initial download                                        | at most 8 MB of assets before the first playable frame                                                          |

The renderer exposes draw calls, triangles and frame time in a debug overlay (`?debug=perf`) so QA can check these numbers. Exceeding a budget needs a note in the PR that explains why.

## 9. HUD overlay style

The HUD is a DOM overlay in the same visual language: cream paper panels (`--ge-paper`), `--ge-ink` borders, small brass corner rivets, soft shadow beneath. Buttons are brass (`--ge-brass`) with `--ge-ink` text; hover lifts them 1 px; the pressed state darkens them. Panels never cover HQ's gauge at 1280x720.

Accessibility is part of the style, not an add-on:

- Everything is keyboard reachable in a logical order, with a visible 3 px `--ge-focus` ring.
- All controls have text labels or `aria-label`s, and state changes (limit reached, Needs you) are announced in a polite live region.
- Layout works at 1280x720 and up; text scales with browser zoom to 200%.
- `prefers-reduced-motion` turns off the pulse, camera easing and idle animation loops.

## 10. Placeholder art rule

Until final art exists, every asset is a **procedural or low-poly placeholder** built from the palette above (see the placeholder column in the asset list). Placeholders must already follow this guide's colours, outlines and budgets, so replacing them with painted models later changes nothing in the code. No binary assets are committed with this guide.
