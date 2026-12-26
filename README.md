Made because controlling dozens of lightbulbs became otherwise impossible: it required infinite scrolling to find the right light or group.

This card allows arbitrary positioning and instant selection and control of dozens of lights on a 2D canvas.

[![Open your Home Assistant instance and open this repository inside the Home Assistant Community Store.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=Mihonarium&repository=hass-spatial-lights-card)

<img width="880" alt="An apartment floor plan with 36 lights: a box is dragged around the living room and its lights are recolored and dimmed together, the kitchen is selected with one tap, two pendants are lassoed, and light spills into the bedroom when its door opens" src="docs/demo.gif" />

[Watch in full quality (MP4)](docs/demo.mp4) · [Tour of the selection tools and scenes](#tour-selection-tools-and-scenes-experimental) · [Guided setup](#guided-setup-and-selection-controls) · [On a phone](#mobile-control-layouts)


# Spatial Lights Card for Home Assistant

The Spatial Lights Card lets you place many Home Assistant lights on a 2D canvas, for example, corresponding to their physical locations, making it easy to control arbitrary groups of entities with very few taps and little attention.

You can drag to draw a rectangle around lights, which you'll immediately be able to control as a group. You can toggle individual lights

Very useful when you have a lot of lights, and searching for the one you need by name and icon is tiresome; you can position the lights in a layout that corresponds to the physical room layout, making it easy to select the light you need. You can add a background image, e.g., with the room layout.


---

## Table of Contents

1. [Features](#features)
2. [Installation](#installation)
3. [Quick Start](#-quick-start)
4. [Usage](#-usage) — Selecting, toggling, color wheel, sliders, presets, moving lights, keyboard shortcuts
5. [Configuration Reference](#-all-configuration-options)
6. [Custom Colors & Backgrounds](#-custom-colors--backgrounds)
7. [Effect Presets](#-effect-presets) — Quick-apply named light effects with filtering
8. [Adaptive Lighting](#-adaptive-lighting) — Hand selected lights back to the Adaptive Lighting integration
9. [Glow Effects](#-glow-effects) — Shapes, walls, custom polar shapes, per-entity overrides
10. [Canvas Elements](#canvas-elements) — Links, sensors, and template elements on the canvas
11. [Custom CSS](#-custom-css) — Global and per-entity style customization
12. [Visual Layout Options](#-visual-options)
13. [Troubleshooting](#troubleshooting)

---

## Features

- Interactive 2D layout to position lights exactly where they are in a room.
- Multi-select and batch control color, brightness, and temperature.
- Support for Scenes, Switches, Binary Sensors, and Input Booleans with customizable display colors.
- Background image support (URL, size, blend modes).
- Optional default entity for whole-room adjustments.
- Toggleable floating/below controls to match your dashboard style.
- Glow effects with multiple shapes (cone, round, oval, beam, spotlight, bar, custom polar) and wall occlusion.
- Canvas elements: place sensor readouts, navigation links, and text labels alongside your lights.
- Icon rotation, mirroring, and per-entity style customization.
- Effect presets: quick-apply named effects (e.g., colorloop, fireplace) with per-preset light restrictions and filtering.
- Custom CSS injection for full visual control.

---

## Tour: selection tools and scenes (experimental)

<img width="720" alt="Ten steps on the same floor plan: drag a box, turn the color wheel, dim with relative brightness, undo and redo, tap a room, hold and lasso, multi-select single lights, save the selection as a scene, recall matching scenes, and a door that opens with its contact sensor" src="docs/demo-tour.gif" />

[Watch in full quality (MP4)](docs/demo-tour.mp4)

Everything in the tour is opt-in and described in the sections below: hold-to-lasso, room taps and multi-select under [Optional selection tools](#optional-selection-tools-experimental) and [Guided setup and selection controls](#guided-setup-and-selection-controls), scenes under [Selection-aware scenes](#selection-aware-scenes-and-lighting-combinations-experimental), the floor plan, doors and lighting under [Floor geometry and shared illumination](#floor-geometry-and-shared-illumination-experimental).

The clips show the card itself, running in Chromium next to simulated Home Assistant entities, scenes and door sensors. `scripts/record-demo.cjs` records them, and the demo home's complete card configuration (plan, 36 lights, glow settings) is in `scripts/demo/apartment.cjs` if you want to start from it.

## Selection-aware scenes and lighting combinations (experimental)

Enable in the visual editor under Presets, or use:

```yaml
show_matching_scenes: true
shuffle_colors: true
group_presets:
  - name: Evening
    states:
      light.ceiling:
        state: "off"
      light.floor_lamp:
        brightness: 90
        color_temp_kelvin: 2700
      light.accent:
        brightness: 120
        rgb_color: [190, 100, 255]
```

- **Scenes with nothing selected (`always_show_scenes: true`, off by default):** the strip also appears when no light is selected, listing every scene that involves this card's lights (by name), including scenes that also change other devices. Selecting lights narrows the list to the scenes for that selection. Pointing at a tile with the mouse highlights on the plan the lights it changes. If the other controls are hidden at that moment (no selection, no `default_entity`, `always_show_controls` off), the strip is shown alone.
- **Matching scenes:** discover native Home Assistant scenes from their reported entity membership, and Hue scenes from their shared room/zone device and grouped light membership. Exact matches come first, followed by scenes wholly contained in the selection, in one compact horizontally scrollable strip of scene tiles. Each tile shows its stored color palette and coverage when available; editable HA scene configs are read lazily with admin permission, without activating them. Unsupported integration scenes use an honest neutral preview; optional `scene_previews` can supply custom hex swatches via Presets → Custom scene previews. Colors and brightness in the previews are illustrative, not calibrated. Scenes with unknown or non-light membership are omitted. If an integration does not expose membership, an advanced `scene_members` mapping can explicitly associate a scene with its affected light entities. This mapping must be accurate; it is not a way to restrict a scene's actual effects.
- **Lighting combinations:** configured combinations appear for the exact selection, with individual power, brightness (1–255), and RGB or kelvin settings. Members must be configured card light entities. Unavailable or incompatible combinations are disabled. HA group entities may affect their underlying members.
- **Shuffle & color palettes (enabled by default; set `shuffle_colors: false` to hide):** Shuffle redistributes current RGB or color-temperature values among compatible selected, powered-on individual fixtures (including verified group members), keeping fixture brightness and power. The current palette is preserved. Palettes opens a gallery of eight coordinated color sets, assigned in balanced random order to lit RGB-capable lights; Shuffle can then rearrange them. Unknown groups, protected indirect members, off lights and active effects are not changed. Both actions participate in undo/redo if enabled.
- Both switches default to off. The new section does not appear unless relevant actions exist. Actions are revalidated immediately before dispatch; service calls are not atomic.

Use Save scene to capture the currently selected light states as a persistent HA scene. Scenes saved this way get a Home Assistant label, **Spatial Lights** (created on first use), so you can filter them in Settings → Scenes and tell them from scenes made elsewhere; in the card their tiles carry a bookmark and read "from this card". Use `scene_label: "Another name"` to change the label, or `scene_label: false` to save without one. A scene whose list of lights includes one that no longer exists is still shown: the missing light is ignored. In Presets, **Lighting combinations** provides a visual editor for card-local combinations, including per-light power, brightness, RGB or temperature and capture of current states. **Custom scene membership** lets you configure explicit scene-to-light mappings. Selection scripts have an advanced JSON arguments field. Integration-specific membership metadata can be incomplete; verify behavior on your installation.


## Easy Floorplan import and linked plans (experimental)

Use [Easy Floorplan](https://github.com/nicosandller/easy-floorplan) to draw a plan, then use this card's spatial selection and light controls.

### Live link (recommended when you keep editing the source plan)

```yaml
type: custom:spatial-light-color-card
easy_floorplan_source:
  dashboard: lovelace-home  # omit for the default dashboard
  view: house
  card_index: 0             # required if the view contains several Easy Floorplan cards
  floor: ground             # optional, defaults to source's default floor
show_matching_scenes: true
shuffle_colors: true
tap_room_to_select: true
```

The dashboard path and view path are Home Assistant identifiers, not URLs. The card loads the original Easy Floorplan configuration via Home Assistant's read-only dashboard API and listens for `lovelace_updated` events. Saved source edits are imported automatically; a Refresh button reloads manually. If an update fails, the last loaded plan remains visible with an error message. Source positions and geometry are authoritative; keep editing them in Easy Floorplan. The receiving card keeps its own controls and presets. No changes are written back to the source. The signed-in user must be able to read the source dashboard.

### Independent copy

Open the visual editor's **Import Easy Floorplan** section, find a dashboard card or paste JSON, choose the floor, and import. Alternatively, nest a source configuration under `easy_floorplan`:

```yaml
type: custom:spatial-light-color-card
easy_floorplan_floor: ground
easy_floorplan:
  type: custom:easy-floorplan-card
  width: 1000
  height: 600
  skin: pastel
  floors:
    - id: ground
      walls:
        - { x1: 50, y1: 100, x2: 950, y2: 100 }
      items:
        - { entity: light.ceiling, x: 300, "y": 250 }
```

Both approaches convert to our native percentage coordinates and geometry. The 2D renderer supports room polygons, walls, openings, furniture (all 37 upstream built-in 2D symbols at commit c57123f, and validated custom symbols), text, basic skins, backgrounds, aspect ratio and fixed 90° rotations. Passages and statically open doors are cut out of shadow geometry. Enable `dynamic_doors` to update bound doors' drawing and shadow geometry from their current contact/cover state. Windows and skylights remain static. Dynamic source animations, detailed 3D models, source actions, unsupported device domains, custom CSS, multi-floor switching and orientation-specific rotation are not reproduced. Each card uses one floor. The linked-plan mode reads saved source changes, not unsaved editor changes. Independent copies do not require the source card afterwards.

The original selection gestures and light controls remain native. This is not a pixel-identical implementation of the Easy Floorplan renderer.

Credit: [nicosandller/easy-floorplan](https://github.com/nicosandller/easy-floorplan) (MIT) for the config model, palette inspiration and furniture symbol data. The symbol license is retained in the source.

## Optional selection tools (experimental)

```yaml
selection_shape: lasso        # rectangle by default
tap_room_to_select: true      # false by default
group_selection_exclusions:
  - light.hallway
selection_zones:               # optional custom polygons, in canvas percentages
  - name: Reading area
    points: [[10, 10], [50, 10], [50, 60], [10, 60]]
```

The lasso draws a freehand polygon using the existing pointer/touch selection arbitration. Set `selection_shape: hold_lasso` (Interaction → Drag selection shape → Rectangle — hold for lasso) to keep rectangles for ordinary drags and temporarily arm a lasso by holding still on empty canvas for 300 ms. A small dotted ring and, where supported, haptic feedback indicate readiness. Continue drawing without lifting; the next ordinary drag is rectangular again. A hold without a drawn polygon leaves selection unchanged. Room taps and vertical page scrolling retain their existing behavior. Imported room polygons and optional custom zones can be tapped on empty canvas to select their contained entities; tapping an already exclusively selected room clears selection. The smallest containing zone takes precedence when zones overlap. Group exclusions affect spatial selection and select-all, but excluded entities remain individually selectable. Interaction includes editors for custom selection-zone polygons and protected lights (including off-canvas lights). All of these are opt-in. Rectangle selection remains unchanged by default.


## Floor geometry and shared illumination (experimental)

The visual editor's **Floor geometry → Open visual geometry editor** opens a large, transactional drawing workspace. Draw wall segments, place doors on walls, draw rectangular or polygonal rooms, add furniture and position lights. Select and drag existing objects, edit their properties, or drag wall endpoints and room vertices. Snap, Delete, Undo/Redo, Cancel and Apply are available. Applying the draft updates native percentage coordinates, aspect ratio, geometry and glow walls; it does not change light states.

Linked Easy Floorplan configurations remain read-only on this card: edit the source plan instead.

### Dynamic doors

```yaml
dynamic_doors: true
```

Use an opening of type `door` with a bound `binary_sensor.*` or `cover.*` entity. A binary contact's `on` state means open; use `invert: true` for reversed contacts. A cover's `current_position` controls its open fraction. Unknown/unavailable states fail closed. Swinging doors cut the opening from the wall and add the swung leaf as a shadow blocker. Sliding/rolling doors use a simplified proportional gap. Room membership never changes when doors open. Windows and skylights remain static.

### Shared light diffusion

```yaml
glow_renderer: shared
glow:
  enabled: true
  shape: round
  width: 160
  intensity: 0.7
  scale_with_brightness: true
```

The shared renderer accumulates the enabled lights' contributions in linear RGB, then tone-maps them into one translucent field. Light paths are clipped by wall geometry, including dynamic doors; visibility masks are cached and re-used across colour/intensity changes. It supports the existing glow shapes and gradient/falloff settings approximately, with a bounded-resolution canvas. Compact, byte-bounded cached masks store only each fixture's illuminated bounding rectangle (up to 32 MiB of mask data per card); the compositor reuses its raster buffers between frames. The CPU compositor updates only affected rows after a light changes, retaining original blending order. Home Assistant state bursts are batched into animation frames without dropping undo/history events. Scene matching and label placement cache their relevant inputs. This is a visual lighting approximation, not a physical illuminance simulation. The original individual glow renderer remains the default (`glow_renderer: individual`).

For shared illumination, the Glow editor exposes:

- `shared_field_resolution` (96–640, default 192): maximum raster dimension. Higher resolution improves shadow edges but costs more computation.
- `shared_field_adaptive: true` (default): temporarily reduces rasters of 192px or greater during live adjustments, then automatically restores full quality. Set false for constant resolution.
- `shared_field_crossfade: true` (default): when a scene, a preset, a door or another device changes the lights, the light field dissolves into its new state over about a quarter of a second instead of snapping. Dragging the wheel or a slider is never faded. Honors the system's reduced-motion setting.
- `shared_field_backend: cpu` (default): deterministic incremental CPU rendering; no extra runtime dependencies.
- `shared_field_backend: auto`: uses a Web Worker for 40+ active lights or a configured resolution of 256px or higher; smaller plans stay on CPU.
- `shared_field_backend: worker`: runs the same mask generation and incremental CPU renderer off the main thread. It keeps at most one in-flight and one pending frame; unsupported workers, CSP restrictions or failures fall back to CPU.
- `shared_field_backend: webgl` (experimental): uses WebGL 2 and float blending for GPU accumulation and tone mapping, with the same cached CPU visibility masks. The texture cache is bounded at 32 MiB in addition to CPU mask storage. Unsupported float textures/blending or context loss fall back automatically to CPU.

A reproducible 50-light warm-cache benchmark is available via `node scripts/benchmark-shared.cjs`. It compares incremental and forced full compositions, checking pixel equality; it does not measure FPS or device/GPU throughput.

These options apply only to shared illumination, not the individual CSS-glow renderer. Worker and WebGL performance depends on the device and browser; GPU output may differ by a small rounding tolerance. No external libraries or network access are required at runtime.

### Draggable floating controls

```yaml
controls_below: false
floating_controls_draggable: true
floating_controls_hide_during_selection: true
```

The floating panel is compact by default (a smaller wheel and scene chips on one line), because it covers part of the plan; `floating_controls_compact: false` restores the larger panel. The floating panel is shown for a selection (or when an explicit always-show/default-entity setting requests it). It is hidden and non-interactive from canvas pointer-down until selection finishes or is cancelled, so a moving marquee/lasso cannot collide with it. Drag its top handle to reposition it; arrow keys move it with keyboard focus, and double-click or Home resets its position. The panel is clamped to the canvas and remembers its location for the current card session. Set `floating_controls_hide_during_selection: false` to restore persistent floating-panel visibility during gestures.

The compact/centered mobile layout, optional power and undo/redo controls from main are retained. Combinations, scenes and shuffling are included in undo history when undo is enabled.

Development regression checks: `node --test tests/*.test.cjs`. Chromium interaction regressions run in CI using mock HA APIs. Physical-device and live Home Assistant integration testing are still required.


## Guided setup and selection controls

<img width="720" alt="Guided setup: a new card opens a three-step wizard (layout, lights, review); Draw a floor plan leads to the plan editor, where five walls are drawn, a door is added and seven lights are placed with one tap each; Finish setup shows the finished card" src="docs/demo-setup.gif" />

[Watch in full quality (MP4)](docs/demo-setup.mp4)

New cards automatically open a guided setup wizard in the visual editor. Existing cards have a prominent **Layout setup wizard** button and direct Place lights / Edit floor plan shortcuts. Setup has distinct layout, light/source selection and review steps (with an area/linked-plan preview), plus a guided drawing/placement step where needed. You can go back without losing selected lights, search by name, and select entire areas. New cards can also enable glows, undo/redo, multi-select and scenes before finishing. Choose Configure manually instead to skip onboarding. The wizard supports: link an existing Easy Floorplan card, choose a floor-plan image, draw a plan, arrange selected lights automatically by Home Assistant area, or start with a freeform canvas. The wizard can replace an existing layout only after confirmation. New setups enable hold-to-lasso, live colours, scene discovery/saving, auto room detection and optional floating-panel placement. The multi-select button is separately optional.

**Guided light placement:** Image setup opens the geometry editor in Place lights mode. Choose a fixture from the dropdown (unplaced lights are marked with ○), optionally request a short native flash, then tap its physical location. The next unplaced light is selected automatically; Next skips a fixture without marking it placed. Use the same tool later to reposition existing lights. The flash action is offered only for available individual lights advertising Home Assistant's FLASH feature; it requests the current on/off state, but exact behavior depends on the integration. The card does not simulate flashes by changing and later restoring brightness. Undo/redo includes placement progress; applying with unplaced fixtures asks for confirmation and retains their approximate grid positions. Draw setup starts with the Wall tool. Image/drawing setup leaves the old layout unchanged until you Apply in the geometry editor; Cancel or Escape discards the replacement. All placement coordinates are saved as ordinary positions, without editor-only queue metadata.

```yaml
selection_shape: hold_lasso
show_multi_select: true           # optional tap-to-add/remove button
tap_room_to_select: true
auto_room_detection: true        # use enclosed spaces in the walls
relative_brightness: true        # optional proportional dimming
show_save_scene: true            # persistent HA scenes for the selection (default; false hides the button)
floating_controls_auto_place: true
script_buttons:
  - script.flash_lights
  - script: script.wind_down
    name: Wind down
```

- **Multi-select:** tap the button to enter/exit additive selection; single taps add/remove individual fixtures. Long-press still opens more-info. The button sits in the corner of the plan where it covers no light (top right first); if every corner is taken it shrinks to its icon.
- **Room detection:** explicitly drawn or imported room polygons take precedence. Otherwise closed wall boundaries identify enclosed spaces. Doors are treated as walls for room membership; a genuine wall gap may prevent a room from being detected. Use the editor's **Check plan** to find small gaps or duplicate walls.
- **Protected fixtures:** `group_selection_exclusions` is also editable in each entity's overrides. Selecting a group containing a protected fixture resolves to safe operands rather than sending a command to the whole group. Direct individual selection remains possible. Known but unverifiable group membership is handled conservatively.
- **Relative brightness:** 100% refers to the brightest selected dimmable light. Other lights preserve their relative levels. The slider and percentage display explain this on hover, and Home Assistant shows a one-time toast if an adjustment to 100% leaves some selected lights below 100%. No permanent explanation occupies the control strip. Turning the slider to zero turns those lights off, and the last observed levels are retained for subsequent relative dimming. Leave disabled for the original equal brightness control.
- **Save scene:** enabled by default for admins; select one or more lights and use + Save scene in the control panel. Disable in Presets if unwanted. It captures the selected physical light entities' current states, including native colour mode, and creates a new persistent Home Assistant scene through the scene configuration API used by HA's own editor. Groups expand into their verified members. Unavailable or unverifiable selections are not saved. The action needs scene configuration permissions and a writable scene configuration; it never silently overwrites an existing scene. Saved scenes appear through normal scene discovery.
- **Selection scripts:** add/remove and label script buttons under Presets. The script receives the selected entity IDs as its `entity_id` argument. A script can perform arbitrary configured actions; its internal effects are not constrained to those IDs or guaranteed undoable.

### Plan editor improvements

Zoom with the plus/minus and Fit buttons (or Ctrl/Cmd-wheel); Pan mode, middle-drag or Ctrl/Cmd-drag moves the view without moving objects. **Check plan** reports duplicates, zero-length walls, small gaps, unattached openings and misplaced lights. Join and Remove repair individual issues and support editor undo. Repairs are never silently applied. 

### Responsive glow and floating panel

```yaml
background_image:
  url: /local/floorplan.png
  auto_aspect: true
  size: contain
glow_renderer: shared
shared_field_resolution: 384  # optional; default 192, range 96–640
glow:
  enabled: true
  shape: round
  width: "24%"
  length: "24%"
controls_below: false
floating_controls_draggable: true
floating_controls_auto_place: true
```

Percentage glow widths and lengths scale with canvas width; numeric values still mean CSS pixels. Automatic image aspect ratio is opt-in for existing configurations; explicit aspect ratios take precedence. The automatic floating-panel placement scores candidate positions to avoid covering lights, prioritizing selected fixtures. Manual placement overrides automatic placement for the current selection. Neither mode should move the panel during an active slider/wheel/drag gesture.

The shared renderer now computes wall occlusion with scanline shadow spans and retains its linear-RGB accumulation and mask cache. The resolution setting trades spatial detail for CPU and memory. A synthetic V8 mask-generation benchmark (12 lights, 30 wall segments, 384-pixel resolution, three cold solves) measured approximately 3.07 s before versus 1.30 s after the optimization. This is **not** a measurement of frame rate or browser performance. Browser and live Home Assistant testing remain necessary.

## Installation

### Via HACS (Recommended)
1. [![Open your Home Assistant instance and open this repository inside the Home Assistant Community Store.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=Mihonarium&repository=hass-spatial-lights-card)
2. Install the card and reload your browser when prompted.

### Manual Installation

```bash
# Copy file
cp hass-spatial-lights-card.js /config/www/

# Add to resources: open Settings → Dashboards → (three dots) → Resources to add via UI. Alternatively, add the following to configuration.yaml:
resources:
  - url: /local/hass-spatial-lights-card.js
    type: module

```

---

## 🎯 Quick Start

1. Install the resource using one of the methods above.
2. Edit a dashboard.
3. Choose **Add card → Spatial Lights Color Card**.

**You're all set!** 🎉

---

## 🎨 Usage

<img width="720" alt="Drag-select, recolor from the wheel, dim, apply a preset, tap-and-hold the wheel for the full-screen picker, double-click to toggle a light, and start a fireplace effect" src="docs/demo-long.gif" />

### Selecting Lights

| Action | Desktop | Mobile |
|--------|---------|--------|
| Select a single light | Click | Tap |
| Add/remove from selection | Shift+Click, Ctrl+Click, or Cmd+Click | — |
| Select area (marquee) | Click and drag on empty canvas | Drag on empty canvas (a near-vertical drag scrolls instead — start at an angle, or hold ~0.3 s first) |
| Add area to selection | Shift/Ctrl/Cmd + drag on empty canvas | — |
| Select all lights | Ctrl+A / Cmd+A | — |
| Deselect all | Click/tap empty canvas, or press Escape | Tap empty canvas |

When lights are selected, the color wheel, brightness slider, and temperature slider control all selected lights as a group.

**Group entities on the canvas.** Group entities are drawn as a rounded diamond with a group icon by default, so they stand apart from single lights (an icon set on the entity still wins; `group_diamond: false` keeps them round). Selecting a light group (a Home Assistant light group or a Zigbee2MQTT group) selects the group itself, and the card shows the group with a double ring and every member that is on the canvas with a dashed ring, so you can see what the group covers. Controls act on the group, so members that are not on the canvas change too. Shift/Ctrl/Cmd+click a member the group covers to exclude it: the selection becomes the group's on-canvas members minus that one. If a marquee selects a group and some of its members, the members covered by the group are not sent a second command. Set `highlight_group_members: false` to show only the group. If you have a **default entity** configured, the controls affect that entity when nothing is selected.

> **Note:** On touch devices the card shares the canvas with page scrolling: a drag on empty canvas that starts **near-vertically** (within ~22° of straight up/down) scrolls the dashboard, while any other drag draws the selection box — and once the box has started, it can travel in any direction without being interrupted. For a deliberately vertical box, hold your finger still for a moment first (a short vibration confirms it), then drag. Pinch-zoom always works. Set `canvas_touch_scroll: false` to reserve every canvas touch for selection instead.

### Toggling Lights On/Off

| Action | Desktop | Mobile |
|--------|---------|--------|
| Toggle a light | Double-click (or single click if `light_single_tap` is on) | Double-tap (or single tap if `light_single_tap` is on) |
| Toggle a switch/scene | Double-click (or single click if `switch_single_tap` is on) | Double-tap (or single tap if `switch_single_tap` is on) |
| Turn the whole selection on/off | Power button under the sliders | Power button beside the color wheel |

> **Note:** If `switch_single_tap` is enabled, switches and scenes activate immediately on a single tap/click instead of being selected. Likewise, `light_single_tap` makes a single tap toggle a light; lights then join the selection only by dragging a box around them (on desktop, Shift/Ctrl/Cmd+click still adds one); from the keyboard, Enter toggles the focused light and Ctrl/Cmd+A selects all.

The **power button** sits at the start of the presets row — under the sliders on desktop, beside the color wheel on mobile — so the sliders keep their full width. It acts on whatever the sliders control: the selected lights, or the default entity when nothing is selected. It is filled when every one of them is on (pressing turns them all off), outlined when only some are on (pressing turns the rest on), and neutral when all are off. Hide it with `show_power_button: false`.

### Undo & Redo

With `undo: true` (or the **Undo & Redo Buttons** switch in the editor), the control strip ends with **↶ Undo** and **↷ Redo** buttons. Every change made from the card (toggle, power button, colour, brightness, temperature, preset, effect) first records the state of every light it can reach, including the members of the default entity, so a stray tap that recoloured the whole room is one tap away from being reverted. **Ctrl+Z / Cmd+Z** and **Ctrl+Y / Cmd+Shift+Z** do the same from the keyboard.

- Undo puts every light the change targeted back to its prior state, whether or not the change has finished propagating, so it is safe to press immediately. Colour is restored in the bulb's own colour mode (hue/saturation, xy, RGBW, colour temperature, white), the way Home Assistant scenes do.
- Groups are restored light by light, so per-light colours survive.
- Each action is its own step; only a continuous wheel drag or repeated slider nudges on the same lights form one step. Up to 20 steps are kept; the history clears after 30 minutes of inactivity.
- Changes made elsewhere (an automation, another dashboard, a wall switch) are recorded as steps too, so they can be undone from here. Gradual drift such as adaptive-lighting ticks is ignored. Set `undo_external: false` to record only the card's own changes.
- Redo replays the change, so the pair doubles as a before/after comparison.
- The buttons are greyed out when there is nothing to undo or redo.

### Mobile control layouts

The default `mobile_controls_layout: compact` restores the space-efficient mobile arrangement: the wheel sits next to the power and undo/redo rail, presets flow from the right, and sliders use the full width below.

Set `mobile_controls_layout: centered` (or choose **Centered** in the visual editor's mobile layout selector) to center the wheel, put presets into separate banks below the sliders, and keep undo and redo side by side. On narrower cards the action buttons move beneath the wheel rather than overlap it.

The layout and visibility settings are independent: `undo: true` enables undo/redo (off by default), `undo_external: false` restricts history to changes made by the card, and `show_power_button: false` hides the power button. Desktop and floating controls retain their existing layouts.

<img width="300" alt="The same floor plan on a phone: tap a room, tap a color on the wheel, hold the wheel for the full-screen picker, recall a scene, hold and lasso two lights, and dim with the slider" src="docs/demo-mobile.gif" />

### Opening Light Details

| Action | Desktop | Mobile |
|--------|---------|--------|
| Open more-info panel | Long-click (~650 ms) or right-click | Long-press (~500 ms) |

The more-info panel is the standard Home Assistant entity dialog where you can see attributes, history, and settings.

### Color Wheel

- **Tap/click** on the mini color wheel to apply that color to selected lights.
- **Drag** on the wheel to try colors: the lights on the plan follow the pointer, and the real lights get one command when you let go.
- **Long-press** the mini color wheel (400 ms on touch, 600 ms on mouse) to open a **full-screen color picker** with a magnifier for precise color selection.
  - Drag around the large wheel to preview colors in the magnifier.
  - Lift your finger / release the mouse to apply the color.
  - Close with the **Done** button, by clicking the backdrop, or by pressing **Escape**.

### Brightness & Temperature Sliders

- **Drag** horizontally along a slider to adjust the value smoothly. The plan shows the value as you drag; the lights get it when you let go.
- **Tap/click** anywhere on the slider track to jump to that value.
- The brightness slider ranges from 0–255 (displayed as a percentage).
- The temperature slider range depends on the light's capabilities (in Kelvin).
- On mobile, if you start scrolling vertically while touching a slider, the slider releases so you can scroll the page.

**One command per gesture.** The color wheel and both sliders never send anything while you drag, with mouse or touch. A stream of commands floods Zigbee and similar networks, and lights then lag or miss the last value. The plan previews the value instead, and keeps showing it after release until Home Assistant reports each light (or for 4 seconds, if a light never reports).

### Color Presets & Live Colors

- **Click/tap** a preset circle to apply that color to all selected lights.
- **Hover** over a preset (desktop) to temporarily highlight which lights on the canvas currently have that color.
- **Long-press** a preset (~300 ms, mobile) to highlight which lights have that color. Release to clear the highlight.
- When all selected lights share the same color as a preset, that preset shows a subtle active ring indicator.
- **Live colors** (when `show_live_colors` is enabled) show the colors currently in use by your lights, automatically deduplicated.
- **Live temperatures** appear as a separate group. A thin vertical separator line divides color presets from temperature presets when they are on the same row.

### Moving Lights on the Canvas

Lights are **locked** by default. To reposition them:

1. Open the card editor (pencil icon on the dashboard).
2. Toggle **Edit Positions** in the card settings.
3. Drag lights to their new positions on the preview — changes flow into the editor automatically; press **Save** to persist them.

| Action | Desktop | Mobile |
|--------|---------|--------|
| Move a light | Drag | Drag |
| Snap to grid | Hold **Alt** while dragging | — |
| Nudge selected lights | Arrow keys (moves 0.5% per press) | — |
| Fine nudge | Alt + Arrow keys (moves 1% per press) | — |
| Undo move | Ctrl+Z / Cmd+Z | — |
| Redo move | Ctrl+Y / Cmd+Shift+Z | — |

Position history stores up to 50 steps.

### Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| Ctrl+A / Cmd+A | Select all lights |
| Escape | Deselect all / close color wheel / close dialogs |
| Ctrl+Z / Cmd+Z | Undo the last light change (or position change while editing positions) |
| Ctrl+Y / Cmd+Shift+Z | Redo the last undone light change (or position change while editing positions) |
| Arrow keys | Nudge selected lights (when positions unlocked) |
| Alt + Arrow keys | Fine-nudge selected lights |

### Desktop vs Mobile Differences

- **Layout:** On screens wider than 768 px, controls use a two-column grid (color wheel + sliders side by side). On mobile (768 px or narrower), controls stack vertically.
- **Preset highlighting:** On desktop, hovering over a preset highlights matching lights. On mobile, you need to long-press (~300 ms) the preset.
- **Light size:** On mobile, light circles are capped at 50 px regardless of the configured `light_size`.
- **Floating controls:** On desktop, floating controls are centered. On mobile, they stretch edge-to-edge with padding.
- **Multi-select modifiers** (Shift/Ctrl/Cmd) are only available on desktop.

### 💡 Tips

1. Click/tap empty space on the canvas to deselect all lights.
2. Add a **Default Entity** containing all of a room's lights to control the whole room when nothing is selected.
3. Add **color presets** to quickly apply favorite colors with a single tap.
4. Enable **live colors** to see and reuse colors already present in the room.
5. Hover over a preset (or long-press on mobile) to see which lights currently have that color.
6. Use **Ctrl+A** to quickly select all lights for batch adjustments.
7. Right-click (or long-press on mobile) any light to open its full detail panel.

---

## 📋 All Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `title` | string | `""` | Card title. When empty, the header is hidden entirely. |
| `entities` | list | **required** | Entities (lights, switches, input_booleans, scenes) to display. |
| `positions` | map | `{}` | Per-entity x/y positions from 0–100 (percentage). |
| `canvas_height` | number | `450` | Canvas height in pixels. Ignored when `aspect_ratio` is set. |
| `aspect_ratio` | string | `null` | Optional `"W:H"` (e.g. `"16:9"`, `"1200x800"`). The canvas derives its height from its width so positions stay glued to a floor-plan background at any card width. |
| `grid_size` | number | `25` | Grid spacing in pixels when snapping. |
| `label_mode` | string | `"smart"` | Light label style: `smart` (compact abbreviation), `full` (alias `friendly_name`), `initials`, `entity_id`, `none`. |
| `canvas_touch_scroll` | boolean | `true` | Vertical touch swipes on the canvas scroll the page (marquee needs a sideways drag). Set `false` to reserve all canvas touches for selection. |
| `theme_mode` | string | `"auto"` | `auto` follows your HA theme (including glass themes), `dark` keeps the card's original dark palette, `light` is a fixed light palette. |
| `theme` | map | `{}` | Fine-grained appearance overrides — see [Theming](#-theming). |
| `label_overrides` | map | `{}` | Map entity_id → custom label. |
| `color_overrides` | map | `{}` | Map entity_id → color string OR object (`state_on`, `state_off`). |
| `switch_on_color` | string | `"#ffa500"` | Default color for active switches. |
| `switch_off_color` | string | `"#3a3a3a"` | Default color for inactive switches. |
| `scene_color` | string | `"#6366f1"` | Default color for scenes. |
| `always_show_controls` | boolean | `false` | Always show color controls even when nothing selected. Use if you prefer persistent sliders that are always there even if nothing is selected and there's no default_entity. |
| `show_power_button` | boolean | `true` | Round on/off button at the start of the presets row (under the sliders on desktop, beside the color wheel on mobile) that toggles the selected lights (or the default entity) as a group. Filled = all on (press turns off); outlined = some on (press turns the rest on). |
| `minimal_ui` | boolean | `false` | Hides light circles; shows only icons. Automatically enables `icon_only_mode`. |
| `controls_below` | boolean | `true` | Render controls below (`true`) or floating over (`false`). |
| `mobile_controls_layout` | string | `compact` | Below-plan mobile controls: `compact` (wheel beside presets) or `centered` (wheel centered, separate preset banks). Undo/redo stay horizontal in both. |
| `default_entity` | string | `null` | Entity to control when nothing is selected. |
| `switch_single_tap` | boolean | `false` | Toggle switches/scenes with a single tap instead of selecting them. |
| `undo` | boolean | `false` | Show Undo/Redo buttons in the control strip (see [Undo & Redo](#undo--redo)). |
| `undo_external` | boolean | `true` | Also record changes made outside the card (automations, other users) as undoable steps. |
| `highlight_group_members` | boolean | `true` | When a group entity on the canvas is selected, show its on-canvas members as selected (dashed ring) and let a modifier-click exclude one. |
| `group_diamond` | boolean | `true` | Draw light groups (HA light groups, Zigbee2MQTT groups) as a rounded diamond instead of a circle. |
| `light_single_tap` | boolean | `false` | Toggle lights with a single tap instead of selecting them; select lights by dragging a box (or modifier-click on desktop). |
| `show_entity_icons` | boolean | `true` | Show MDI icons inside the light circles. |
| `icon_style` | string | `"mdi"` | Icon style (`mdi` or `emoji`). |
| `light_size` | number | `56` | Size of light circles in pixels. On mobile (≤768 px viewport), the rendered size is capped at 50 px regardless of this value. |
| `icon_only_mode` | boolean | `false` | Display lights as icons only (no filled circles). |
| `icon_rotation` | number | `0` | Global icon rotation in degrees (0–360). |
| `icon_rotation_overrides` | map | `{}` | Per-entity icon rotation overrides (e.g., `light.lamp: 90`). |
| `icon_mirror` | string | `"none"` | Global icon mirroring: `none`, `horizontal`, `vertical`, or `both`. |
| `icon_mirror_overrides` | map | `{}` | Per-entity icon mirror overrides (e.g., `light.lamp: "horizontal"`). |
| `size_overrides` | map | `{}` | Per-entity size overrides (e.g., `light.lamp: 40`). |
| `icon_only_overrides` | map | `{}` | Per-entity icon-only mode overrides (e.g., `light.lamp: true`). |
| `background_image` | string/map | `null` | URL string or object `{url, size, position, repeat, blend_mode, opacity}`. `opacity` accepts 0–1. `repeat` accepts any CSS `background-repeat` value (e.g. `no-repeat`, `repeat`). |
| `color_presets` | list | `[]` | Hex color strings to show as quick-select circles (e.g., `["#ff0000", "#00ff00"]`). |
| `show_live_colors` | boolean | `false` | Show the current colors of your lights as additional preset circles. |
| `effect_presets` | list | `[]` | Named effect presets with icons and optional light restrictions (see [Effect Presets](#-effect-presets)). |
| `effect_filter_default` | string | `"any"` | Effect visibility when nothing selected: `any` (show if any light supports it) or `all` (only if all lights support it). |
| `effect_filter_selected` | string | `"all"` | Effect visibility when lights are selected: `any` or `all`. |
| `adaptive_lighting` | boolean/map | `false` | Adaptive-lighting toggle button among the effect presets; needs the [Adaptive Lighting](https://github.com/basnijholt/adaptive-lighting) integration. `true` enables it (switch auto-detected); a map with `enabled: true` pins the switch and tunes the call (see [Adaptive Lighting](#-adaptive-lighting)). |
| `binary_sensor_on_color` | string | `"#4caf50"` | Default color for binary sensors in the `on` state. |
| `binary_sensor_off_color` | string | `"#2a2a2a"` | Default color for binary sensors in the `off` state. |
| `temperature_min` | number | `null` | Override minimum Kelvin for temperature slider. |
| `temperature_max` | number | `null` | Override maximum Kelvin for temperature slider. |
| `temperature_range` | list/map | `null` | Alternate spelling for the two above. Accepts either `[min, max]` (e.g. `[2200, 6500]`) or `{min: 2200, max: 6500}`. If both forms are provided, the explicit `temperature_min`/`temperature_max` win. |
| `glow` | map | `{}` | Glow effect configuration (see [Glow Effects](#-glow-effects) section). |
| `glow_overrides` | map | `{}` | Per-entity glow overrides (e.g., `light.lamp: {direction: 180}`). |
| `glow_walls` | list | `[]` | Line segments or boxes that block glow expansion (see [Glow Walls](#glow-walls)). |
| `canvas_elements` | list | `[]` | Non-entity elements on the canvas (links, sensors, templates). See [Canvas Elements](#canvas-elements). |
| `custom_css` | string | `""` | Custom CSS injected into the card's shadow DOM. |
| `style_overrides` | map | `{}` | Per-entity inline CSS style overrides (e.g., `light.lamp: "filter: blur(2px);"`). |

> ℹ️ **Label modes:** `smart` uses friendly names when available, falling back to entity IDs. Override individual entities with `label_overrides`.

---

## 🖌 Custom Colors & Backgrounds

### Global Colors
Customize the default appearance of non-light entities by setting the Switch On Color, Switch Off Color, and Scene Color.
<!--```yaml
switch_on_color: "#00ff00"
switch_off_color: "#ff0000"
scene_color: "#55aaff"
```-->


### Color Presets

Add quick-select color circles next to the color wheel so you can apply frequently used colors with a single tap.
<!--```yaml
color_presets:
  - "#ff0000"
  - "#00ff00"
  - "#0000ff"
  - "#ff8800"
  - "#e040fb"
```-->
<img height="171" alt="image" src="https://github.com/user-attachments/assets/e045c141-7206-4d0d-a8ad-af676cd2b2aa" />

<br/><br/>

Enable **Show Live Colors** to also display the current colors of your lights as preset circles. When hovering a preset (or long-pressing on mobile), the lights that currently have that color are highlighted on the canvas. If all controlled lights share the same color, the matching preset shows a subtle ring indicator.

<!--```yaml
color_presets:
  - "#ff0000"
  - "#00ff00"
show_live_colors: true
```-->

### Individual Overrides

Have a switch or some other entity that you want to have a specific color when it's on/off?

<img width="41" height="40" alt="image" src="https://github.com/user-attachments/assets/19080d4d-49a9-4f0a-9ead-47c25f61027b" />

Use Color Overrides. You can provide a single color (applied when "on") or specific colors for both states. (Above is the override with #02fae9 for state_on.)

<!--```yaml
color_overrides:
  # Simple string = On color
  scene.movie_night: "#a855f7"
  switch.kitchen_fan: "#00ff00"

  # Object = Specific state colors
  switch.hallway:
    state_on: "#ffffff"
    state_off: "#444444"
```-->

### Background Image
Add a floorplan or texture behind your lights.
```yaml
background_image:
  url: "/local/floorplan.png"
  size: "cover"      # or "contain", "100% 100%"
  position: "center"
  blend_mode: "overlay" # Optional CSS blend mode
```

> **Tip:** for floor plans, also set `aspect_ratio` to your image's ratio (e.g. `aspect_ratio: "4:3"`) and `size: "100% 100%"`. Without it, `cover` crops the image differently at each card width, so a light positioned over the sofa on desktop can drift over a wall on the phone.

### Light Size
Customize the size of light circles globally or per-entity.

<!--```yaml
# Global size (default is 56px)
light_size: 40

# Per-entity sizes
size_overrides:
  light.ceiling: 70    # Make ceiling light larger
  light.accent: 30     # Make accent light smaller
```-->

### Icon-Only Mode

Display lights as icons without the filled circle background. Icons show the light's color when on and remain visible (dimmed) when off.

Also experiment with Minimal UI.

<!--```yaml
# Enable for all lights
icon_only_mode: true

# Or per-entity
icon_only_overrides:
  light.ceiling: true      # Icon-only for ceiling
  switch.fan: true         # Icon-only for fan switch
  light.floor_lamp: false  # Keep filled circle for floor lamp
```-->

When icon-only mode is enabled:
- Icons are colored based on the light's state
- A subtle border ring shows the light's color when on
- Off lights remain visible with a dimmed appearance
- Great for cleaner layouts or when using background images

---

## ✨ Effect Presets

Add quick-apply buttons for named light effects (e.g., colorloop, fireplace, candle). Each preset shows as a labeled icon button alongside color presets.

### Basic Usage

```yaml
effect_presets:
  - effect: colorloop
    icon: mdi:palette
  - effect: fireplace
    icon: mdi:fireplace
```

### Preset Properties

| Property | Type | Default | Description |
|----------|------|---------|-------------|
| `effect` | string | **required** | The effect name (must match the light's `effect_list`). |
| `icon` | string | `"mdi:auto-fix"` | MDI icon displayed on the button. |
| `lights` | list | `[]` (all) | Restrict this effect to specific entities. When empty, the effect applies to all canvas entities that support it. |
| `filter_default` | string | `""` (use global) | Per-preset override for visibility when nothing is selected: `any`, `all`, or empty to use the global `effect_filter_default`. |
| `filter_selected` | string | `""` (use global) | Per-preset override for visibility when lights are selected: `any`, `all`, or empty to use the global `effect_filter_selected`. |

### Filtering Logic

Effect presets are only shown when relevant. Two global settings control visibility:

- **`effect_filter_default`** (default: `any`): When nothing is selected, show the effect if **any** canvas entity supports it.
- **`effect_filter_selected`** (default: `all`): When lights are selected, show the effect only if **all** selected lights support it.

Each preset can override the global mode with its own `filter_default` / `filter_selected`.

### Light Restrictions

Use `lights` to restrict which entities an effect applies to. This is useful when an effect is only available on certain lights:

```yaml
effect_presets:
  - effect: colorloop
    icon: mdi:palette
    lights:
      - light.led_strip_1
      - light.led_strip_2
    filter_default: any
  - effect: fireplace
    icon: mdi:fireplace
    lights:
      - light.table_lamp
    filter_default: all
    filter_selected: all
```

- **Visibility**: A preset with a `lights` restriction is only shown when at least one restricted light is in the current pool (all entities when nothing selected, or the selected lights).
- **Applying**: When clicked, the effect is applied to the intersection of the selected lights and the restriction. With no selection, it applies to all restricted lights.

### Active Indicator

When all controlled lights share the same active effect, the matching preset button shows a ring indicator — the same behavior as color presets.

Effect presets can be configured in the visual editor's **Effect Presets** section.

---

## 🌗 Adaptive Lighting

If you run the [Adaptive Lighting](https://github.com/basnijholt/adaptive-lighting) custom integration (HACS), the card can show an extra effect-style **toggle button** that hands the selected lights to adaptive control — brightness and color temperature follow the sun — or pauses it again.

**Requires the integration**: the card itself doesn't compute sun-based brightness; it drives the integration's services. Enable the button with `adaptive_lighting: true` (or the switch in the visual editor's **Presets** section, which also tells you which Adaptive Lighting switches it found). The `switch.adaptive_lighting_*` main switch is auto-detected, so that one line is all you need when you have a single Adaptive Lighting configuration.

**What a press does** (to the selected lights, or all card lights when nothing is selected):

- **Not adapted → enable.** Calls `adaptive_lighting.set_manual_control` with `manual_control: false` for the pressed lights that the switch manages — Adaptive Lighting marks a light "manually controlled" and stops adapting it the moment you touch its brightness or color (e.g. with this card's sliders); this un-marks them so continuous adaptation resumes. Then calls `adaptive_lighting.apply` so the current adaptive brightness/color land immediately — including on lights the switch doesn't manage, which get a one-shot adaptation.
- **Adapted (button lit) → pause.** Calls `adaptive_lighting.set_manual_control` with `manual_control: true`, so the lights hold their current values and Adaptive Lighting leaves them alone — the same thing it does by itself when you adjust a light by hand. Press again to resume; turning a light off and on also hands it back to Adaptive Lighting.

**Lit state**: the button shows the ring indicator when every targeted light is currently under adaptive control (switch on, light managed, not marked manually controlled) — that is also when a press pauses instead of enables. Hovering (or long-pressing on touch) highlights the card lights being adapted right now.

### Configuration

```yaml
adaptive_lighting: true   # that's it for the common case
```

All options:

```yaml
adaptive_lighting:
  enabled: true              # required to show the button
  switch: switch.adaptive_lighting_living_room  # pin a switch; auto-detected when omitted
  name: Adaptive             # button label/tooltip
  icon: mdi:theme-light-dark # button icon
  turn_on_lights: false      # apply also turns on lights that are off
  transition: 2              # seconds, passed to adaptive_lighting.apply
  adapt_brightness: true     # let apply adjust brightness
  adapt_color: true          # let apply adjust color temperature
  prefer_rgb_color: false    # prefer RGB over color temp when applying
  clear_manual_control: true # false = enabling is a one-shot apply that doesn't un-pause the lights
```

**Multiple Adaptive Lighting configurations**: with several main switches and no `switch:` configured, the card picks the switch managing the most of the card's lights (read from the switch's `configuration` attribute). If none of them overlaps, the button is hidden — set `switch:` explicitly.

The visual editor exposes the essentials under **Presets → Adaptive Lighting button** (on/off, switch, turn-on-lights); the remaining options are YAML-only.

---

## 💡 Glow Effects

Add beautiful, customizable glow effects behind your light entities. Glows respond to entity state — they light up when the entity is on and dim when off. Glow works with lights, switches, binary sensors, and input booleans.

### Basic Usage

Enable glow in the visual editor's **Glow** section, or in YAML:

```yaml
glow:
  enabled: true
```

### Glow Shapes

| Shape | Description |
|-------|-------------|
| `cone` | Directional cone emanating from the entity (default). |
| `semicone` | Cone that starts with a configurable width instead of a point. Use `start_width` to control. |
| `round` | Circular radial glow centered on the entity. |
| `oval` | Elliptical glow, rotatable with `direction`. |
| `beam` | Narrow directional beam (minimal spread). |
| `spotlight` | Wide directional cone with inherent edge softness. |
| `bar` | Rectangular linear gradient. |
| `custom` | Arbitrary shape defined by polar coordinates (see [Custom Shapes](#custom-shapes)). |

### Glow Parameters

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `enabled` | boolean | `false` | Enable glow for all entities. |
| `shape` | string | `"cone"` | Glow shape (see table above). |
| `direction` | number | `0` | Direction in degrees. 0 = down, 90 = right, 180 = up, 270 = left. |
| `length` | number | `80` | Glow length/diameter in pixels. |
| `width` | number | `60` | Glow width in pixels. |
| `intensity` | number | `0.7` | Maximum opacity (0–1). |
| `blur` | number | `12` | Blur radius in pixels for soft edges. |
| `offset_x` | number | `0` | Horizontal offset from entity center (px). |
| `offset_y` | number | `0` | Vertical offset from entity center (px). |
| `spread` | number | `1.5` | Far-end width multiplier (1 = no spread). |
| `start_width` | number | `0` | Origin width fraction (0–1). 0 = pointed, 1 = full width. Used by cone and semicone. |
| `edge_softness` | number | `0` | Edge feathering (0–1). Higher values produce softer, more organic edges. |
| `falloff` | string | `"smooth"` | Gradient curve: `smooth`, `linear`, `exponential`, `sharp`, or `uniform`. |
| `scale_with_brightness` | boolean | `true` | Scale glow opacity with entity brightness. |
| `color` | string | `null` | Override glow color. `null` = use entity's current color. |
| `gradient_stops` | list | `null` | Custom gradient: `[[position%, opacity], ...]` (min 2 stops). |
| `custom_shape` | list | `null` | Polar coordinates for `custom` shape (see below). |

### Example Configurations

**Soft round glow:**
```yaml
glow:
  enabled: true
  shape: round
  intensity: 0.5
  blur: 20
  edge_softness: 0.8
  falloff: smooth
```

**Directional cone pointing right:**
```yaml
glow:
  enabled: true
  shape: cone
  direction: 90
  length: 120
  width: 80
  spread: 2.0
```

**Semicone (starts wide, expands further):**
```yaml
glow:
  enabled: true
  shape: semicone
  start_width: 0.4
  direction: 0
  length: 100
```

### Custom Shapes

Define arbitrary glow shapes using polar coordinates. Each point is `[angle_degrees, radius]` where:
- **Angle**: 0° = down, 90° = right, 180° = up, 270° = left (clockwise)
- **Radius**: 0 = center, 1 = full extent (can go up to 2)

Points are cosine-interpolated for smooth curves. Minimum 3 points required.

```yaml
glow:
  enabled: true
  shape: custom
  edge_softness: 0.6
  custom_shape:
    - [0, 1.0]     # Full extent downward
    - [90, 0.5]    # Half extent to the right
    - [180, 0.3]   # Short upward
    - [270, 0.5]   # Half extent to the left
```

### Falloff Modes

| Mode | Description |
|------|-------------|
| `smooth` | Smooth hermite curve (default). Natural-looking falloff. |
| `linear` | Linear gradient from full opacity to zero. |
| `exponential` | Rapid falloff near the edges, concentrated near the center. |
| `sharp` | Hard center with abrupt edge transition. |
| `uniform` | Solid color fill with no gradient (use `edge_softness` for soft edges). |

### Per-Entity Glow Overrides

Override glow settings per entity using `glow_overrides`. Any parameter from the glow config can be overridden:

```yaml
glow:
  enabled: true
  shape: cone
  direction: 0

glow_overrides:
  light.ceiling:
    shape: round
    intensity: 0.9
  light.wall_sconce:
    direction: 90      # Points right
    length: 150
  light.floor_lamp:
    enabled: false      # Disable glow for this entity
```

Per-entity glow overrides for shape, direction, and intensity can also be configured in the visual editor by expanding each entity's settings.

### Glow Walls

Glow walls are invisible line segments or boxes that block glow from expanding in certain directions — like physical walls in a room. They use 2D ray-casting to create realistic shadow masks.

**Line segment** (x1, y1 → x2, y2 in canvas percentage coordinates):
```yaml
glow_walls:
  - [10, 50, 90, 50]       # Horizontal line across the middle
  - {x1: 50, y1: 10, x2: 50, y2: 90}  # Vertical line (object form)
```

**Box** (expands to 4 line segments):
```yaml
glow_walls:
  - {x: 20, y: 20, width: 60, height: 60}  # Rectangular wall
```

Coordinates use the same 0–100% coordinate system as entity positions. You can mix line segments and boxes:
```yaml
glow_walls:
  - [0, 50, 40, 50]                       # Left wall segment
  - [60, 50, 100, 50]                     # Right wall segment
  - {x: 30, y: 70, width: 40, height: 30} # Bottom room box
```

Glow walls can also be configured in the visual editor's **Glow Walls** section.

---

## Canvas Elements

Place non-entity elements on the canvas alongside your lights. Useful for navigation links, sensor readouts, or custom labels.

Three element types are supported:

| Type | Description |
|------|-------------|
| `link` | An icon button with configurable tap/hold/double-tap actions. |
| `sensor` | Displays an entity's state value (with optional prefix/suffix) and icon. |
| `template` | Displays static text content with an optional icon. |

### Element Properties

All element types share these properties:

| Property | Type | Default | Description |
|----------|------|---------|-------------|
| `type` | string | **required** | `link`, `sensor`, or `template`. |
| `position` | map | `{x: 50, y: 50}` | Position on canvas in percentage coordinates. |
| `label` | string | `null` | Text label displayed on the element. |
| `show_background` | boolean | `true` | Show a background behind the element. |
| `tap_action` | map | `null` | Action on tap (see below). |
| `hold_action` | map | `null` | Action on long-press. |
| `double_tap_action` | map | `null` | Action on double-tap. |
| `style` | map | `{}` | Styling: `color`, `font_size`, `font_weight`, `opacity`, `background`, `border_radius`, `letter_spacing`, `text_shadow`. |

**Link** elements also accept `icon` (default `"mdi:link"`) and `size` (default `40`).

**Sensor** elements also accept `entity` (required), `prefix`, `suffix` (default: entity's `unit_of_measurement`), `show_icon` (default `true`), and `icon` (default: entity's icon).

**Template** elements also accept `content` (static text) and `icon`.

### Actions

Actions follow the standard Home Assistant format:

| Action | Description |
|--------|-------------|
| `more-info` | Open the entity's more-info dialog. |
| `toggle` | Toggle the entity. |
| `navigate` | Navigate to a path (`navigation_path`). |
| `url` | Open a URL (`url_path`). |
| `call-service` | Call a service (`service`, `service_data`/`data`). |
| `none` | Do nothing. |

### Example

```yaml
canvas_elements:
  - type: sensor
    entity: sensor.living_room_temperature
    position: {x: 80, y: 10}
    suffix: "°C"
  - type: link
    icon: mdi:floor-plan
    label: "Kitchen"
    position: {x: 95, y: 50}
    tap_action:
      action: navigate
      navigation_path: /lovelace/kitchen
  - type: template
    content: "Living Room"
    position: {x: 50, y: 5}
    style:
      font_size: 16
      opacity: 0.6
```

Canvas elements can be configured in the visual editor's **Canvas Elements** section.

---

## 🔧 Custom CSS

### Global Custom CSS

Inject arbitrary CSS into the card's shadow DOM for full control over the card's appearance:

```yaml
custom_css: |
  .light-glow {
    mix-blend-mode: screen;
  }
  .canvas {
    border-radius: 16px;
  }
```

### Per-Entity Style Overrides

Apply inline CSS to individual entity containers:

```yaml
style_overrides:
  light.accent: "filter: drop-shadow(0 0 8px gold);"
  light.ceiling: "opacity: 0.8; transform: scale(1.2);"
```

Both can be configured in the visual editor — global CSS in the **Custom CSS** section, and per-entity styles in each entity's expanded settings panel.

---

## 🎨 Visual Options

### Controls Below the Canvas (Default)
<!--```yaml
controls_below: true
always_show_controls: true
```-->
- Controls remain visible below the layout for quick access.
- Ideal when you never want controls to cover the floor plan.

### Floating Controls
<!--```yaml
controls_below: false
```-->
- Controls appear over the canvas when lights are selected.
- Minimal overlay that hides automatically when nothing is selected.

---

## 🎭 Theming

By default (`theme_mode: auto`) the card follows your dashboard's Home Assistant theme: card background, text and accent colors, dividers, and corner radius all come from the theme — including translucent "glass" themes, where the canvas stays transparent so the blurred card background shows through. Use `theme_mode: dark` to keep the card's original fixed dark look regardless of theme, or `theme_mode: light` for a fixed light palette.

Everything can be fine-tuned under `theme:` (also available in the visual editor's **Appearance** section):

```yaml
theme_mode: auto
theme:
  accent_color: "#22c1a3"        # selection rings, focus outlines, slider fill
  card_background: "#101418"     # ha-card + default canvas background
  canvas_background: "transparent"
  controls_background: "rgba(30,34,40,0.8)"
  slider_track: "#2a2e34"
  text_color: "#f5f7fa"
  secondary_text_color: "rgba(245,247,250,0.7)"
  border_color: "rgba(255,255,255,0.14)"
  grid_color: "rgba(255,255,255,0.05)"
  label_background: "rgba(20,22,26,0.75)"
  label_text: "#ffffff"
  border_radius: 20              # px
  glass: true                    # frosted, blurred control panels + header
  glass_blur: 18                 # px, default 16
```

All color values accept any CSS color. Every key is optional — leave one out to inherit it from the active theme. For a "Liquid Glass" look on a glass-themed dashboard, `theme_mode: auto` plus `theme: { glass: true }` is usually all you need.

---

## Troubleshooting

### Controls not showing?
- Select at least one light.
- Or enable Always Show Controls.
- Or configure the Default Entity to control something when nothing is selected.

### Lights not visible on load?
- Reload the dashboard after updating the card.

### Other issues?
- [Submit the issue on GitHub](https://github.com/Mihonarium/hass-spatial-lights-card/issues/new).

---

## About the design
The design was somewhat inspired by the Philips Hue light controls, and thinking hard about how to improve over it. I liked about the Philips Hue app the ability to easily grab many lights and make them arbitrary colors, including multiple lights at the same time; and make many lights the same color. However, picking the specific light was still fairly difficult if you have a lot of lights.

This card solves all of the problems: identifying lights by their position in the physical space is much easier than identifying them by their position on the color wheel or finding them by name.

This allows very fast and easy setting of arbitrary groups of lights to specific color/temperature/brightness; there’s a mode that shows existing colors and presets to easily sync arbitrary lights to the same color.

Its current state is an enormous improvement over the default ways to have smart home dashboards, which usually have 1D lists with individual controls for each light (and each pre-defined light group) which either take space or need to be opened and are also hard to find if you have a lot of lights.

The card allows placing lights and other entities on a 2D canvas to easily control arbitrary lights/groups of lights (that's always a nightmare once you have dozens of devices).

Lights can be placed corresponding to their physical location and can be selected in arbitrary groups by dragging a selection box over them.

The card also supports switches (they can be toggled by a double or a single tap, depending on a setting) and binary sensors (it can display on/off states with arbitrary colors).

It also has color presets (for quickly setting lights to a specific color) and a live color mode (for quickly setting lights to a color that some lights in the card already have).

This card made turning dozens of lights to nice colors in arbitrary ways much easier.

## ToDo
- [ ] Think about adding arbitrary templates/HTML
- [x] Color effects (not just colors) among presets (with icons?)
- [x] Add a setting for toggling lights with a single tap
- [x] Toggling selected lights in a (double-?) tap (somewhere? on a button?)
- [x] Think about a way to toggle groups of lights?
- [ ] Possibly remove the global wall occlusion and do local walls for specific lights instead
- [ ] A mode to avoid accidental clicks on all lights? (e.g., requiring confirmation or long tap to open the wheel to set anything)



### Browser regression tests (development)

Run `node --test tests/*.test.cjs` for isolated logic tests. For real Chromium interaction tests, install the optional Playwright dependency (`npm install --no-save --no-package-lock playwright@1.56.1`), install Chromium (`npx playwright install chromium`, or set `CHROMIUM_PATH` to an installed Chromium binary), then run `node --test tests/browser-regression.cjs`. These tests use a mock Home Assistant state/service API, not actual HA or physical fixtures. They cover touchscreen multi-selection and scene capture, transactional guided placement, setup cancellation and modal undo/redo, and responsive floating controls on a 50-light plan.

The visual editor also exposes advanced Adaptive Lighting fields, global and per-fixture gradient stops, per-fixture glow dimensions in px or %, and explicit inherit/on/off choices for glow and icon-only overrides. Arbitrary script arguments are entered as a validated JSON object.

Use the visual editor’s settings search to find controls by label. The geometry editor includes transactional plan style, rotation, bounds, image controls and text labels. Canvas-element positions, typography and service-call data can also be edited without switching to the full YAML editor.

### Demo recordings (development)

`node scripts/record-demo.cjs hero demo-out` (also `tour`, `mobile`, `setup`) plays a scripted story on the real card in headless Chromium and writes `demo-out/<story>-master.mp4`; `scripts/encode-demo.sh demo-out` turns the masters into the GIF and MP4 files under `docs/` (needs ffmpeg and [gifski](https://gif.ski)). The page runs on a virtual clock and is captured frame by frame, so a slow machine produces the same video as a fast one. Each story checks what it did (which lights ended up selected, that the saved scene is listed) and fails instead of recording a broken take. `DEMO_DRY=1` plays a story without recording and saves a still at each step.

Scenes and lighting combinations share compact, scrollable palette tiles. Applying a scene shows a short confirmation mark rather than implying the scene remains active. Save scene opens a named, visual snapshot dialog; the preview is captured when the dialog opens. Use `scene_previews: {scene.movie_night: ['#aa77ff', '#ff88aa']}` or the visual editor to add a decorative preview for a scene with no exposed palette.
