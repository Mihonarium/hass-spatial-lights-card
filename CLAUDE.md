> Work in Progress! The following might change at any moment.

## Project Structure Overview

**Single-file architecture.** The whole card lives in `/home/user/hass-spatial-lights-card/hass-spatial-lights-card.js`. It's a Web Component that extends `HTMLElement` (`class SpatialLightColorCard`), plus a sibling editor (`class SpatialLightColorCardEditor`).

> ℹ️ Anchors below are **function/identifier names** rather than line numbers — line numbers drift constantly. Use `grep -n` to jump to a name (e.g. `grep -n '_renderAll' hass-spatial-lights-card.js`).

**Key concepts:**
- `setConfig(config)` — Lovelace contract; normalizes config and re-renders if `hass` is set.
- `set hass(hass)` — Lovelace contract; diffs `prev.states` vs `next.states` against the config's entity set (`_isRelevantHassChange`) and runs `updateLights()` only when something relevant changed. First call goes through `_renderAll()`.
- `_renderAll()` — destructive: writes the whole `shadowRoot.innerHTML`, caches element refs, calls `_attachEventListeners()`. Calls `_cancelActiveInteractions()` first so an in-flight gesture commits its pending value before the DOM is wiped.
- `updateLights()` — non-destructive: walks each `.light` and toggles classes / sets styles based on current state (color, on/off, selected, unavailable). Drives `_updateControlValues`, `_refreshColorPresets`, `_updateAllGlows`, `_repositionLabels`.

---

## 1. Slider Controls Rendering

**Renderers:** `_renderControlsFloating(visible, controlContext)` and `_renderControlsBelow(controlContext)`. Both emit the same children: a 256×256 mini color wheel canvas, two `<input type="range">` sliders (brightness 0-255, temperature in `tempRange.min..max`), and a `.presets-row` = power toggle (`_renderPowerToggle`, gated by `show_power_button`) + `.power-separator` + `.presets-area`. The row carries `.has-presets` (set at render and kept in sync by `_refreshColorPresets`); without it the separator and the empty presets area are `display: none`, leaving just the toggle.

**Power toggle:** `<button class="power-toggle" id="powerToggle">` at the start of `.presets-row` — the slot beside the wheel on mobile / under the sliders on desktop, whose height the 128 px wheel already sets — so it costs neither slider width nor card height. `_getPowerState(controlled)` classifies the available light/switch/input_boolean subset as `on` / `off` / `mixed` / `none` (→ disabled); `_updatePowerToggle` syncs class, `aria-pressed` (`mixed` for partial) and the label from `_updateControlValues`. Click calls `_toggleSelection(_getControlledEntities())` — the same any-off → all-on rule as the Space key.

**Layout modes:**
- Desktop (`@media (min-width: 769px)`): CSS Grid 2×2. Color wheel `grid-column: 1; grid-row: 1/3`; sliders top-right; `.presets-row` bottom-right (presets wrap inside it).
- Mobile (`@media (max-width: 768px)`): flex-wrap row. Wheel order 1, `.presets-row` order 2 with `max-width: calc(100% - 140px)`, sliders order 3 at full width.
- Floating vs below: `controls_below: true` (default) renders the controls block after the canvas; otherwise they're absolutely positioned over the canvas with mobile-aware insets.

**Slider gesture (`_bindSliderGesture`):** Pointer-down captures and immediately calls `_applyPointerValue(el, clientX)`. Pointermove follows the finger, with a 6 px / `dy > dx` heuristic that releases capture and reverts the value when the user is actually trying to scroll the page. Pointerup commits via `_handleBrightnessChange()` or `_handleTemperatureChange()`. The active gesture is recorded in `this._activeSliderGesture` so `_updateControlValues` skips clobbering the value while the user's finger is down. Keyboard-driven `change` events commit through `_scheduleSliderCommit` (150 ms trailing debounce).

**One command per gesture (never send while dragging):** the wheel (mini and large, mouse and touch) and both sliders send nothing until release — streams of commands flood Zigbee. The plan previews instead: `_previewGesture(kind, value)` (`'color'` / `'temperature'` / `'brightness'`, honouring `relative_brightness`) builds preview state objects for the controlled lights and their group members in `_gesturePreview.states`; drawing code reads `_visualState(id)` (preview, else `hass.states`) in `updateLights`, `_drawSharedLightField` and `_updateAllGlows`, while service calls, undo and the controls keep reading `hass.states`. Per-frame repaint is `updateLights(true, ids)` (only those lights + glow) via `_schedulePreviewPaint`. On release the handler calls the apply function and then `_commitGesturePreview()`: the preview stays until `_settleGesturePreview(prev, next)` (from `set hass`) sees each light's state object change, or `PREVIEW_HOLD_MS` (4 s) passes. Aborts (`pointercancel`, scroll, `_cancelActiveInteractions`) call `_clearGesturePreview()`; a committed preview survives `_cancelActiveInteractions` because it waits for HA, not for the pointer. A touch only starts previewing once it has moved (it may be a page scroll).

**Theming:** `_themeTokens()` emits the `:host` CSS custom properties per `theme_mode` (`auto` maps HA theme variables with the original dark palette as fallbacks and derives elevation surfaces via `color-mix`; `dark`/`light` are fixed palettes), then appends user `theme.*` overrides. In auto mode without a `card_background` override, the `ha-card` background is NOT overridden so native theme styling (incl. glass backdrop-filter) applies. All components consume tokens only — never hardcoded colors.

**Visual updates:**
- `_updateSliderVisual(el)` — sets `--slider-percent` / `--slider-ratio` from `value`/`min`/`max`.
- `_updateControlValues(controlContext)` — full sync to averaged state, plus capability gating via `_getControlCapabilities()` (toggles `disabled` attribute on sliders, `.disabled` on color wheel, `.no-rgb-support`/`.no-temp-support`/`.no-brightness-support` on the controls container). The temperature slider's warm-to-cool gradient is a static CSS background — it's a visual affordance, not a precise color readout.

---

## 2. Color Presets & Live Colors

**Flow:** `_renderPresetsContent()` → `_renderColorPresets()` + (separator) + `_renderTemperaturePresets()` + `_renderEffectPresets()`.

**Color presets (`_renderColorPresets`):**
1. `_getLiveColors()` walks `state === 'on'` entities, filters by `color_mode` ∈ `RGB_COLOR_MODES`, deduplicates with `_rgbDistance() < COLOR_TOLERANCE` (constants on the class).
2. Filters live colors against config presets so config wins on collision.
3. Each preset is a focusable `<div role="button" tabindex="0">` carrying `data-preset-color`, optionally `data-preset-rgb`, and `data-preset-entities`.

**Active state:** `_getActivePresetColor()` returns the unique RGB shared by all controlled lights (within tolerance), or null. The preset whose RGB matches gets `.active`.

**Temperature presets (`_renderTemperaturePresets`):** Only emitted if `show_live_colors: true`. `_getLiveTemperatures()` groups lights with `color_mode === 'color_temp'` by ±`TEMP_TOLERANCE` Kelvin. The swatch is `_kelvinToRgb(kelvin)` (Tanner Helland, clamped to 1000-40000 K).

**Separator:** A 1×20 px div between RGB and temp presets. `_updateSeparatorVisibility()` checks via `getBoundingClientRect()` whether the previous color preset and the next temp preset are on the same row, and hides the separator otherwise.

**Preset interaction:** `_bindPresetHighlight(el)` and `_bindPresetHandlers()`. Mouse hover highlights matching lights via `pointerenter`/`pointerleave`; touch uses a 300 ms long-press to highlight, then clears on `pointerup`. Click applies via `_applyColorWheelSelection(rgb)` / `_applyTemperaturePreset(kelvin)` / `_applyEffectPreset(effect)` / `_applyAdaptiveLighting()`. Keyboard Enter/Space activates from `_handleKeyDown` → `composedPath()` lookup.

**Adaptive Lighting toggle:** opt-in (`adaptive_lighting: true` / `{enabled: true}`). `_renderAdaptivePreset()` emits one extra `.effect-preset.adaptive-preset` button in the effect block when `_getAdaptiveLightingContext()` resolves a main switch of the basnijholt/adaptive-lighting integration (config `adaptive_lighting.switch`, else auto-detect via `findAdaptiveSwitches` — cached in `_alSwitchCache`, invalidated in `setConfig`). Active (`_isAdaptiveActive`) = switch on + every target in the switch's `configuration.lights` attribute and absent from its `manual_control` attribute. `_applyAdaptiveLighting()` toggles: inactive → `adaptive_lighting.set_manual_control` (`manual_control: false`, managed lights only) then `adaptive_lighting.apply` on the selected-or-all `light.*` targets; active → `set_manual_control` with `manual_control: true` (pause). `_isRelevantHassChange` also watches the resolved switch (`_alSwitchId`).

---

## 3. Light Rendering

**`_renderLightsHTML()`** maps over `_config.entities`, renders each as:

```html
<div class="light {state} {selected} {iconOnly} {unavailable}"
     style="left:Px%; top:Px%; ..."
     data-entity="..." tabindex="0" role="button"
     aria-label="..." aria-pressed="..." aria-disabled="...">
  <div class="light-glow"></div>?            <!-- if glow enabled -->
  <ha-icon ...>?                              <!-- if icons -->
  <div class="light-label">...</div>
  <div class="light-status-badge">?</div>?    <!-- if unavailable -->
</div>
```

**`updateLights()`** does in-place sync without rebuilding the DOM: state class, color, selection, and the `unavailable` class + badge are added/removed lazily.

**Color resolution:** `_resolveEntityColor(id, isOn, attributes)` consults `color_overrides`, then domain-specific defaults (`switch_on_color`/`switch_off_color`, `binary_sensor_*_color`, `scene_color`), then `attributes.rgb_color`, with `'#ffa500'` fallback for unknown.

---

## 4. Selection & Interaction State Machine

**Pointer events (`_attachEventListeners`):** All canvas pointer events flow into `_onPointerDown` / `_onPointerMove` / `_onPointerUp` / `_onPointerCancel`. `_handleCanvasContextMenu` opens more-info on right-click and clears any pending long-press.

**Modes:**
- Locked (default `_lockPositions = true`): tap → select / toggle (per `switch_single_tap` / `light_single_tap`, via `_togglesOnSingleTap`; modifier-click on a light still selects); 500 ms long-press → more-info. The canvas gets `touch-action: pan-y pinch-zoom` (class `touch-scroll`, gated by `canvas_touch_scroll`) so vertical swipes scroll the page.
- Edit positions (`_editPositionsMode`): tap → select; drag → reposition; arrow keys nudge. This is **editor-session state, never config**: the editor broadcasts `spatial-card-edit-mode` window events (and answers `spatial-card-preview-hello` from recreated preview cards); only a card inside `hui-card-preview` (`_isInsideEditorPreview`) honors them. Legacy `_edit_positions`/`_editor_id` keys in saved configs are ignored by the card and stripped by the editor.
- Rubber-band: a pointerdown on empty canvas arms `_selectionStart`/`_selectionPointerId`; the `.selection-box` materializes only after 5 px of movement, hit-testing is rAF-coalesced and diffed, and a completed tap (not pointerdown) is what deselects. Touch ownership is decided in JS, not by touch-action: the canvas is `touch-action: auto` (class `touch-scroll`) and `_handleCanvasTouchMove` (non-passive) rules on the first cancelable touchmove — movement within ~22° of vertical is declined to the browser (native scroll → pointercancel, selection kept, box never created thanks to a touch gate on box creation), anything else claims `_selectionTouchClaim = 'select'` and preventDefaults every subsequent touchmove so the marquee can then travel in any direction. A ~300 ms still hold (`_selectionHoldTimer`) claims 'select' outright for deliberately vertical box drags; `_handleCanvasContextMenu` swallows Android's ~500 ms long-press contextmenu while claimed.
- Group entities render as a rotated rounded square (`.light.is-group`, `group_diamond`, default on): the body moves from the `.light` background to `::before`/`::after` via `--light-bg`, so rings and glow follow the shape and the icon stays upright; default icon `mdi:lightbulb-group`.
- Group entities (`highlight_group_members`, default on): the selected group stays the operand; `_displaySelection()` adds its on-canvas members (via `_expandGroupMembers` → HA `entity_id` attribute or `_zigbeeGroups`) as `.selected.via-group` and marks the group `.group-selected` in `updateLights()`; `_selectionAfterTap(entity, additive)` is the single tap/Enter rule (a modifier-tap on a member covered by a selected group replaces the group by its on-canvas members minus that one); `_getControlledEntities()` drops explicitly selected members covered by a selected group and is used by the wheel/preset/slider write paths.
- Preset hold-to-preview sets `_suppressPresetClick` so the synthesized click on release never applies the preset.

**Cancellation:** `_cancelActiveInteractions()` is the single sink for "abort everything." It releases capture, clears `_dragState`, all timers, magnifier state, color-wheel gesture, and commits any pending slider value. It's called from `_onPointerCancel`, `disconnectedCallback`-equivalent (via `_cancelActiveInteractions`), `visibilitychange` (when `document.hidden`), `window.blur`, and at the top of `_renderAll`.

---

## 5. Service Calls

**Undo/redo:** one history of two step kinds. Card steps: every write first calls `_captureUndo(kind, targets, {live})`, which snapshots `_expandUndoTargets(targets)` (targets + group members via the `entity_id` attribute or `_zigbeeGroups`; null → all card entities + `default_entity`) as `before` and marks them in `_expectedChanges` (`{until: +15 s, want}`; `_svc`/restores also record the asked-for end state per target so a late report that matches it is still ours, see `_isOwnChange`/`_matchesWant`); writes go through `this._svc(...)` so calls are recorded for redo. Discrete actions are always new steps; only repeated brightness/temperature commits on the same `targetsKey` within 1 s extend the open step (the `live` flag is kept for callers that stream, but the card's own gestures now send once, on release). External steps (`undo_external`): `_trackExternalChanges(prev, next)` runs from `set hass`, records changes of leaf pool entities (never groups or the `default_entity`, see `_isDerivedEntity`) that are not expected and exceed the loose thresholds of `_sameEntityState(…, true)` (drift such as adaptive lighting is ignored), grouping arrivals within 2 s; external steps do not clear redo. `_undoLightState` restores `before` unconditionally via `_restoreCalls` → `_restorePayload` (native colour attribute of the recorded `color_mode`, HA-scene style; groups through members; identical payloads batched and then covered with Z2M groups via `_planGroupedDispatch` so a same-payload set is one groupcast; entities already equal are skipped only once the step is >10 s old). `_redoLightState` replays a card step's calls (last per target set) or re-applies an external step's `after`. Failed calls move the step back. Buttons: `#undoBtn`/`#redoBtn` in `.history-group` at the right end of `.presets-row` (44 px hit area, disabled = 38 % opacity, one pulse per session, one-time hint via localStorage `UNDO_HINT_KEY`; on phones (≤768 px) `mobile_controls_layout: compact` (default) restores the mirrored right-aligned flex rail beside the wheel, with full-width sliders below. `mobile_controls_layout: centered` is opt-in for below-plan controls: a centered wheel, power on the left, horizontal history pair on the right, full-width sliders, then separate saved/live/effect preset banks. Narrow-card container queries move the centered action rail below the wheel; no-history/no-power combinations remain valid. `_renderPresetsContent(true)` is used for centered below-plan controls only; desktop and floating controls keep the existing appearance); `_updateHistoryButtons` syncs them; Ctrl/Cmd+Z and Ctrl+Y/Cmd+Shift+Z prefer light undo/redo outside edit mode. Config: `undo` (default false — opt-in), `undo_external` (default true, only matters with `undo`).

All `light.turn_on` calls are routed through `_getServiceTargets(controlled, capability)`, which:
- filters to `light.*` entities (no `light.turn_on` on switches/scenes),
- skips unavailable entities,
- intersects with `supported_color_modes` for `'rgb'` / `'color_temp'` / `'brightness'`.

The result is sent in a single batched call (`entity_id: [array]`) so platforms (Hue, Z2M, deCONZ) can sync the bulbs together. Promise rejections are logged via `console.warn` rather than swallowed silently.

`_toggleEntity(entity)` handles tap-toggle: domain-aware (`scene.turn_on` for scenes, `switch.turn_on/off` for switches, etc.), and skips unavailable entities.

---

**Scene strip (`.group-preset-area`):** `_sceneMembershipCatalog()` lists scenes with `members` (strict: only known lights, used to match a selection; null otherwise) and `lights` (every light the scene is known to change; members that no longer exist are ignored via `_existingSceneMembers`). `_getMatchingScenes()` returns selection matches, or — with `always_show_scenes` and nothing selected — every scene with a light in `_cardLights()` (card entities, `default_entity` and their group members), sorted by name. `_scenesOnly()` is true when that list is all the controls block has to show (no selection, no `default_entity`, `always_show_controls` off): the container gets `.scenes-only` and hides everything but the strip; `_refreshGroupPresets` keeps this in step when scenes appear or go without any card entity changing. Scenes saved from the card are labelled: `_saveSelectionScene` records the config id in `_pendingSceneLabels`, `_labelSavedScenes()` (also run from `set hass`) waits for the scene entity with that `attributes.id`, finds or creates the HA label named `scene_label` (`config/label_registry/list|create`) and adds it with `config/entity_registry/update`; `_isCardSavedScene(id)` reads `hass.entities[id].labels` to mark the tile. Mouse hover on a tile highlights its lights on the plan (`_sceneTileEntities` → `_highlightEntities`, delegated on `.scene-rail`). Label failures are logged and never fail the save.

**Floating panel size:** `.controls-floating.compact` (config `floating_controls_compact`, default true) shrinks the wheel to 96 px on wide layouts and lays scene tiles out as one-line chips. **Multi-select button:** `_placeMultiSelectToggle()` (after render and on canvas resize) uses `chooseToggleCorner` to pick the first corner whose button rectangle covers no `.light` / `.canvas-element`, else `.icon-only` in the least covered corner. **Light-field cross-fade:** `_crossfadeSharedField(surface)` runs just before a CPU/worker frame is painted (not for a fresh surface, a gesture in progress, reduced motion, or `shared_field_crossfade: false`): it copies what is visible to a `.shared-light-ghost` canvas and fades ghost out / field in over 240 ms with the Web Animations API, restarting from the visible mix if another frame arrives mid-fade.

## 6. Capability Helpers

- `_isEntityAvailable(id)` — `state` is not `unavailable`/`unknown`/null.
- `_getControlCapabilities(controlled)` — union of `supported_color_modes` across the controlled lights; returns `{rgb, color_temp, brightness, anyLight}`. Drives the disabled/dimmed state of the wheel and sliders.
- `_getServiceTargets(controlled, capability)` — filters for service calls.

---

## 7. Color Wheel

`drawColorWheel()` (mini, 256×256) and `_drawLargeColorWheel()` (overlay, 512×512) render an HSV-ish wheel pixel-by-pixel using `lightness = 0.45 + (1 - sat) * 0.35`. Both are cached by size key on the canvas; the mini wheel auto-redraws via `ResizeObserver`.

**Hit testing:** `_getColorWheelColorAtEvent(e)` and `_getLargeWheelColorAtEvent(e)` use `getImageData(1×1)` with bounds clamped to `[0, canvas.width-1]` × `[0, canvas.height-1]` (Firefox throws `IndexSizeError` at the right/bottom edge otherwise).

**Long-press → large wheel:** A long-press on the mini wheel opens the overlay (`_openLargeColorWheel`). The synthetic click that fires when the user releases the long-press is suppressed via `_largeColorWheelSuppressClick`, which is cleared on the next document `pointerup` (in the next frame, so the synthetic click sees the flag).

---

## 8. Glow / Walls

`_updateAllGlows()` iterates lights and applies a `light-glow` div with shape, length, color, and optional wall-shadow mask. Wall masks are cached per `(entityId, wallConfigVersion, glow shape/size)`. `_normalizeGlowWalls()` accepts both line segments (`[x1, y1, x2, y2]` / `{x1,y1,x2,y2}`) and boxes (`{x, y, width, height}`).

---

## 9. Key Rendering Flow

```
setConfig(config)
  └─ if hass already set: _renderAll()

set hass(hass)
  ├─ first time: _renderAll()
  └─ otherwise + relevant change: updateLights()

_renderAll()
  ├─ _cancelActiveInteractions()
  ├─ _getControlContext()
  ├─ shadowRoot.innerHTML = template
  ├─ Cache _els.*
  ├─ Populate yamlOutput.textContent
  ├─ ResizeObserver on color wheel
  ├─ _attachEventListeners()
  ├─ _updateControlValues() (initial)
  ├─ updateLights()
  ├─ _refreshEntityIcons()
  ├─ _updateSeparatorVisibility() (rAF)
  └─ _subscribeTemplates() (with generation guard)

updateLights()
  ├─ Per .light: color, on/off, selected, unavailable + badge
  ├─ _getControlContext() + _updateControlValues()
  ├─ _refreshColorPresets()
  ├─ _refreshEntityIcons()
  ├─ _updateCanvasElements()
  ├─ _updateAllGlows()
  └─ _repositionLabels()
```

---

## 10. Class-level constants

- `SpatialLightColorCard.RGB_COLOR_MODES` — `Set` of color modes that mean "user picked an RGB color" (`hs`, `rgb`, `xy`, `rgbw`, `rgbww`).
- `SpatialLightColorCard.COLOR_TOLERANCE = 30` — sRGB Euclidean distance for live-color dedup and active-preset matching.
- `SpatialLightColorCard.TEMP_TOLERANCE = 100` — Kelvin tolerance for temperature dedup and matching.
