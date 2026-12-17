---
name: Murmur
description: A blue-black debugger trace inspector for honest local voice-capture status.
colors:
  canvas: "#0d1117"
  sidebar: "#101720"
  surface: "#121a23"
  surface-raised: "#18232d"
  surface-active: "#202c37"
  line: "#283746"
  line-strong: "#3a4b5b"
  text: "#e2e9f0"
  muted: "#9aa8b6"
  accent: "#59d8a5"
  warning: "#ffb56b"
  danger: "#ff888b"
  info: "#8ab4f8"
typography:
  display:
    fontFamily: "Caveat, cursive"
    fontSize: "58px"
    fontWeight: 600
    lineHeight: 1
  headline:
    fontFamily: "\"Segoe UI Variable\", \"Segoe UI\", sans-serif"
    fontSize: "14px"
    fontWeight: 650
    lineHeight: 1.2
  body:
    fontFamily: "\"Segoe UI Variable\", \"Segoe UI\", sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "\"Cascadia Code\", \"Cascadia Mono\", Consolas, monospace"
    fontSize: "10px"
    fontWeight: 500
    lineHeight: 1.5
    fontFeature: "tabular-nums"
spacing:
  xs: "6px"
  sm: "10px"
  md: "14px"
  lg: "18px"
  xl: "28px"
  2xl: "32px"
components:
  nav-item:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    padding: "0 11px"
    height: "42px"
  nav-item-active:
    backgroundColor: "{colors.surface-active}"
    textColor: "{colors.text}"
  status-chip-ready:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    padding: "9px 11px"
  status-chip-warning:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    padding: "9px 11px"
  record-button-disabled:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.muted}"
    padding: "0 13px"
    height: "40px"
  retry-button:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.text}"
    padding: "0 13px"
    height: "38px"
---

# Design System: Murmur

## Overview

**Creative North Star: "The Debugger Trace Inspector"**

Murmur is a compact, dark inspection console: a labeled navigation rail frames a live trace workspace rather than a marketing or dashboard layout. Surfaces stay dense and quiet, with information organized into bordered regions, definition lists, segmented pipeline rows, and in-place status markers. The interface communicates readiness and failure through small, durable changes; it does not imply captured speech or active AI behavior that the build has not implemented.

The visual character comes from a blue-black IDE-like field, cool steel dividers, a single mint state accent, and tabular mono only where values benefit from stable alignment. The system avoids gradients, glow, hard offset shadows, equal-card grids, and decorative elevation.

**Key Characteristics:**
- Blue-black inspection surfaces with restrained tonal separation.
- 1px steel borders and square, utility-led containers.
- Mint readiness, amber loading/unavailable, red error, and blue informational accents.
- Segmented trace and watch layouts with a 160ms state-feedback transition.
- Honest empty, loading, unavailable, and error states.

## Colors

The palette is deliberately low-chroma and inspection-oriented: neutral blue-black surfaces carry most of the screen, while mint marks ready state and amber/red reserve attention for unresolved or failed conditions.

### Primary
- **Inspection Mint** (`#59d8a5`): Use for ready markers, the active rail icon, selection/focus cues, and selection text. The wordmark stays foreground-colored; mint is the only positive signal and is not used as a large surface fill.

### Secondary
- **Runtime Blue** (`#8ab4f8`): Reserved for informational interaction emphasis, notably the retry hover treatment.

### Tertiary
- **Unavailable Amber** (`#ffb56b`) and **Failure Red** (`#ff888b`): Amber marks loading or unavailable states and warning copy. Red marks error markers and inline error text.

### Neutral
- **Canvas** (`#0d1117`): Root, workspace, and scrollbar track.
- **Sidebar** (`#101720`): Left rail.
- **Surface** (`#121a23`): Panels, chips, and table surfaces.
- **Raised Surface** (`#18232d`): Raised utility controls.
- **Active Surface** (`#202c37`): Active navigation and selected row/loading skeleton treatment.
- **Steel Line** (`#283746`): Default 1px borders and dividers.
- **Strong Steel** (`#3a4b5b`): Emphasized borders, headings, scrollbars, and table dividers.
- **Foreground** (`#e2e9f0`): Primary text and strong values.
- **Muted Steel** (`#9aa8b6`): Secondary text, labels, and neutral markers.

### Named Rules
**The State Color Rule.** State dots and state text must come from real load or runtime state. Mint means ready, amber means loading or unavailable, red means error, and muted means no usable status.

**The One Accent Rule.** Mint marks active navigation and ready states; keep it sparse and out of large surfaces. The Caveat wordmark stays foreground-colored. `::selection` is mint's only background fill, and panels remain neutral.

## Typography

**Display Font:** Caveat, cursive (Google Fonts, bundled locally)
**Body Font:** Segoe UI Variable, Segoe UI, sans-serif
**Label/Mono Font:** Cascadia Code, Cascadia Mono, Consolas, monospace

The sidebar wordmark uses Caveat; page and control copy keeps the Windows UI sans. Cascadia-family mono remains reserved for watch keys, runtime labels, numeric metadata, setting values, and counts.

### Hierarchy
- **Display** (`600`, `58px`, `1`): Text-only Murmur wordmark across the desktop sidebar.
- **Page title** (`650`, `25px`/`22px`, `1.2`, `-0.025em`): Page heading in the Windows UI sans.
- **Headline** (`650`, `14px`/`16px`, `1.2`): Panel, section, and state-panel headings.
- **Title** (`600`, `12px`/`13px`, `1.45`): Compact labels, transcript headings, and control text.
- **Body** (`400`, `13px`, `1.45`/`1.55`): Descriptions and state-panel copy.
- **Label** (`500`, `10px`/`11px`, `1.3`/`1.5`, tabular): Watch keys, status chips, table headings, runtime labels, and settings values.

### Named Rules
**The Wordmark Rule.** Reserve Caveat for the sidebar wordmark; page titles and interface copy stay in the Windows UI sans.

**The Compact Text Rule.** Secondary copy stays in 12px or 13px text with 1.45 or 1.55 line-height and 60ch or less when used as a state-panel/transcript measure.

## Layout

The desktop shell is a 216px navigation rail plus a flexible workspace. The workspace is 32px horizontally and 28px top with 36px bottom padding; at 1080px and below it reduces to 22px horizontal and 20px vertical. The Home workspace uses a 1.65:0.85 two-column split with an 18px gutter, while runtime panels remain two-column within the inspector area.

The page body is centered at a maximum 1440px. Rows and panels use 14px, 18px, and 28px internal rhythms. A 1080px breakpoint stacks Home and Settings into single-column layouts and places runtime inspectors in two columns. At 680px the rail collapses to 62px and the workspace becomes a narrow mobile-like layout: the pipeline becomes a vertical stack, the status chip fills width, settings rows stack, and the sessions table becomes labeled cards. At 380px spacing tightens for the smallest supported viewport.

## Elevation & Depth

The system is flat. No elevation or box-shadow vocabulary is implemented. Depth comes from tonal surface progression (`canvas` -> `sidebar`/`surface` -> `raised`/`active`) and 1px border contrast. Active and hover states use border/surface shifts rather than movement or glow.

### Named Rules
**The Border Not Shadow Rule.** Separate panels and controls with 1px steel borders or tonal fills. Do not add shadows to create hierarchy.

**The 160ms Feedback Rule.** Navigation and retry state changes use 160ms ease transitions. Hover, focus, and state changes must remain immediate enough for a status inspector. `prefers-reduced-motion: reduce` disables substantive motion by setting transition and animation durations to `0.01ms`.

## Shapes

Containers are square or essentially square: trace, inspector, settings, status, and navigation surfaces use no decorative radius. 1px borders define their silhouette. State indicators are circular dots (7px or 8px), and the trace gutter is a vertical 1px line with a 7px square dot. Buttons and controls have no rounded corners. This is a utility form language rather than a card or bubbly SaaS language.

## Components

### Navigation
- **Style:** 216px sidebar by default, 62px icon rail at 680px; the desktop wordmark is text-only, centered, and hidden in the compact rail.
- **Wordmark:** Caveat at 58px uses most of the available sidebar width; it is text-only and cannot be selected or copied.
- **Items:** 42px desktop height, 44px mobile height, 20px icon column, 11px horizontal padding, 11px icon-to-label gap.
- **Icons:** Lucide outline icons use a consistent 1.7px stroke, at 19px in navigation and 20px for recording.
- **Default:** Transparent surface, muted text.
- **Hover:** Steel border, surface fill, foreground text.
- **Active:** Stronger steel border, active surface fill, foreground text, mint icon.
- **Footer:** Runtime indicator is pinned bottom with a 1px top divider and a small state dot.

### Application and Tray Icons
- **App icon:** Lowercase Caveat 600 `m` in canvas color (`#0d1117`) on the mint selection color (`#59d8a5`), framed by a Samsung-style squircle.
- **Tray icon:** The same lowercase `m` and colors on a square background for legibility at tray sizes.

### Status Chips
- **Style:** 190px minimum width, 1px line border, surface background, 9px 11px padding, square corners.
- **Content:** 9px dot column plus strong label and 12px detail copy.
- **States:** Ready uses a filled mint dot; loading/warning uses an amber ring; error uses a filled red dot; muted uses a neutral ring.

### Buttons
- **Disabled Recording Button:** 160px minimum width, 40px height, raised surface, 1px strong-line border, muted text, amber icon, not-allowed cursor.
- **Retry Button:** 38px height, raised surface, strong-line border, foreground text, 160ms surface/border transition, blue border/surface emphasis on hover.
- **No enabled recording behavior is documented here:** the shipped control is disabled and its unavailable state is the only implemented behavior.

### Chips and Counts
- **Style:** 25px minimum height, strong-line 1px border, 3px 8px padding, muted text, mono 10px, tabular numerals.
- **Use:** Page session counts and trace-session/runtime labels.

### Cards / Containers
- **Corner Style:** 0px radius; square.
- **Background:** Surface or state panel surface.
- **Border:** 1px line or strong-line for emphasized headings.
- **Internal Padding:** 18px for trace headers and inspectors, 28px for state panels, 15px for watch lists.

### Watch and Settings Rows
- **Watch Row:** Two columns with the label at 10px mono and value at 12px foreground copy, separated by an 8px state dot.
- **Settings Row:** Label-to-value 130px:1fr at desktop, stacked below 680px.
- **Dividers:** 1px line between rows; the last row has no divider.

### Trace Inspector
- **Structure:** 580px minimum height at wide widths, with header, three-column pipeline, transcript region, and recording footer.
- **Pipeline:** Three equal cells with vertical separators and an 8px state marker.
- **Transcript:** Segmented gutter, empty 13px heading and 12px 1.5 line-height copy, and a 58ch measure.
- **Do not invent transcript content:** only real future captured segments may populate this region.

### Sessions Table
- **Desktop:** Four columns, 42px header height, uppercase 10px table labels, 52px row area, 1px line dividers.
- **Mobile:** Transformed below 680px into labeled two-column session records.
- **Loading:** Neutral skeleton bars inside a state panel.
- **Empty/Error:** State panel with a status marker, direct title, explanatory copy, and retry only for error.

## Do's and Don'ts

### Do:
- **Do** use the blue-black canvas and tonal surface hierarchy for inspection layouts.
- **Do** use 1px steel borders, mono labels, tabular numerals, and in-place state markers.
- **Do** keep Caveat to the wordmark and use Lucide outline icons consistently.
- **Do** preserve a 216px rail at desktop widths and collapse it to 62px at 680px.
- **Do** keep transcript and state explanations honest, with exact implementation limits where the build does not yet provide a capability.
- **Do** use 160ms transitions for state feedback and honor reduced motion.
- **Do** use mint only for ready-state signals, amber for loading/unavailable, red for errors, and muted for unknown status.

### Don't:
- **Don't** add gradients, glowing edges, hard offset shadows, or elevated-card treatments.
- **Don't** turn status information into an equal-card grid or decorative dashboard.
- **Don't** reintroduce a separate sidebar logo glyph; the brand is the text wordmark.
- **Don't** add sample transcripts, sample sessions, or fictional runtime values.
- **Don't** document recording, ASR, AI processing, or audio capture as implemented behavior.
- **Don't** round panels or controls: square containers are the established form language.
- **Don't** canonicalize the 58ch transcript copy width or one-off paddings as layout tokens; only repeated rhythm earns token status.
